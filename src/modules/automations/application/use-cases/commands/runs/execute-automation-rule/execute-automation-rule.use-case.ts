import type { AutomationAction } from '../../../../../domain/value-objects/rules/automation-action.value-object.js';
import type { AutomationRunClaim } from '../../../../models/runs/automation-run-claim.model.js';
import type { AutomationRunsQuotaStatus } from '../../../../models/runs/automation-runs-quota-status.model.js';
import type { AutomationRun } from '../../../../models/runs/automation-run.model.js';
import type { AutomationActionExecutor } from '../../../../ports/outbound/actions/runs/automation-action-executor.port.js';
import type { AutomationOrganizationActivity } from '../../../../ports/outbound/deletion/runs/automation-organization-activity.port.js';
import type { AutomationRunsQuota } from '../../../../ports/outbound/quotas/runs/automation-runs-quota.port.js';
import type { AutomationRunSkips } from '../../../../ports/outbound/telemetry/runs/automation-run-skips.port.js';
import type { AutomationRunsTransaction } from '../../../../ports/outbound/transactions/runs/automation-runs-transaction.port.js';
import type { AutomationRunsUnitOfWork } from '../../../../ports/outbound/transactions/runs/automation-runs-unit-of-work.port.js';
import type { ExecuteAutomationRuleInput } from './execute-automation-rule.input.js';
import type { ExecuteAutomationRuleOutput } from './execute-automation-rule.output.js';

// Task retains an idempotency receipt for at least 24 hours; leave time for an in-flight call.
const retryWindowMs = 23 * 60 * 60 * 1_000;
const allowedClockSkewMs = 60 * 1_000;

/** Monthly allowance enforcement: the Billing status reader and the skip telemetry. */
interface QuotaEnforcement {
  // #region Properties
  /** Status of the organization's monthly automation run allowance. */
  readonly quota: AutomationRunsQuota;

  /** Logs and counts each committed skip. */
  readonly skips: AutomationRunSkips;
  // #endregion
}

/** Result of the claim transaction. */
type ClaimResult =
  | Readonly<{ kind: 'ignored' }>
  | Readonly<{ kind: 'held' }>
  | Readonly<{ kind: 'recorded'; run: AutomationRun }>
  | Readonly<{ kind: 'claimed'; claim: AutomationRunClaim }>;

/** Thrown so that the trigger is redelivered later instead of acknowledged. */
function claimedElsewhere(): Error {
  return new Error('Another delivery holds the automation execution claim.');
}

/**
 * Makes one decision per execution key (organization, rule and triggering event) and carries it
 * out once.
 *
 * A delivery first claims the key with a lease, before any quota read or action. A recorded
 * outcome (applied, no-op or skipped) always wins: the delivery ends without reading the quota and
 * without acting. A live claim held by another delivery makes this one fail for redelivery. Only
 * the claimant decides and commits, and it commits nothing once its lease was taken over. The
 * outcome is committed before the caller acknowledges the trigger.
 *
 * While the runs of the organization are stopped by its deletion, a delivery claims nothing and acts
 * on nothing: the claim transaction reads the runs state first and the delivery ends `ignored`. A
 * claimant reads it once more right before the action and, when the runs stopped meanwhile, gives
 * its lease up and ends `ignored` without acting.
 */
export class ExecuteAutomationRule {
  // #region Constructor
  /**
   * Binds the tenant transaction, the downstream action owner and rollout, and, when the monthly
   * allowance is enforced, the quota reader. `null` executes every claimed action. `activity`,
   * the runs state of the organizations, is `null` only where no deletion state exists.
   */
  public constructor(
    private readonly work: AutomationRunsUnitOfWork,
    private readonly actions: AutomationActionExecutor,
    private readonly availableActions: readonly AutomationAction['type'][],
    private readonly now: () => Date = () => new Date(),
    private readonly enforcement: QuotaEnforcement | null = null,
    private readonly activity: AutomationOrganizationActivity | null = null,
  ) {}
  // #endregion

  // #region Methods
  /** Resumes or records a durable decision, or makes one under a lock on the current rule. */
  public async execute(
    input: ExecuteAutomationRuleInput,
    signal?: AbortSignal,
  ): Promise<ExecuteAutomationRuleOutput> {
    signal?.throwIfAborted();
    if (input.organizationId.toLowerCase() !== input.fact.organizationId.toLowerCase()) {
      throw new Error('Automation source organization does not match the transaction.');
    }
    const result = await this.work.run(input.organizationId, (transaction) =>
      this.claim(transaction, input),
    );
    if (result.kind === 'ignored') return { status: 'ignored' };
    if (result.kind === 'held') throw claimedElsewhere();
    const run = result.kind === 'recorded' ? result.run : result.claim.run;
    if (run.taskKey !== input.taskKey) throw new Error('Automation source event has changed task.');
    if (result.kind === 'recorded') {
      if (run.status === 'pending') throw new Error('A pending automation run has no outcome.');
      return { status: run.status, runId: run.id };
    }
    const { claim } = result;
    try {
      return await this.decideAndCarryOut(input.organizationId, claim, signal);
    } catch (error) {
      await this.release(input.organizationId, claim);
      throw error;
    }
  }

  /** Makes or resumes the claimant's decision and commits the outcome under the claim. */
  private async decideAndCarryOut(
    organizationId: string,
    claim: AutomationRunClaim,
    signal?: AbortSignal,
  ): Promise<ExecuteAutomationRuleOutput> {
    const { run } = claim;
    const ageMs = this.now().getTime() - run.createdAt.getTime();
    if (!Number.isFinite(ageMs) || ageMs < -allowedClockSkewMs || ageMs >= retryWindowMs) {
      throw new Error('Automation action is outside its downstream retry window.');
    }
    if (!run.executionDecided) {
      const skipped = await this.skipWhileExceeded(organizationId, claim, signal);
      if (skipped !== null) return skipped;
      const decided = await this.work.run(organizationId, (transaction) =>
        transaction.decideExecution(claim),
      );
      if (!decided) throw claimedElsewhere();
    }
    signal?.throwIfAborted();
    if (await this.runsStopped(organizationId)) {
      await this.release(organizationId, claim);
      return { status: 'ignored' };
    }
    const disposition = await this.actions.execute(run, signal);
    return this.finish(organizationId, claim, disposition);
  }

  /**
   * Gives up the lease after any failure following the claim (decision, skip, action or
   * settlement) so that the retry claims it at once and resends the same execution identity. The
   * update is fenced by the lease token. A failed release leaves the lease to expire.
   */
  private async release(organizationId: string, claim: AutomationRunClaim): Promise<void> {
    try {
      await this.work.run(organizationId, (transaction) => transaction.release(claim));
    } catch {
      // The original failure is the one the delivery reports.
    }
  }

  /** Whether the deletion of the organization stopped its runs. */
  private async runsStopped(organizationId: string): Promise<boolean> {
    return this.activity !== null && (await this.activity.areRunsStopped(organizationId));
  }

  /** Claims the key or reports why this delivery must not decide. */
  private async claim(
    transaction: AutomationRunsTransaction,
    input: ExecuteAutomationRuleInput,
  ): Promise<ClaimResult> {
    if (await this.runsStopped(input.organizationId)) return { kind: 'ignored' };
    const existing = await transaction.findBySource(input.ruleId, input.sourceEventId);
    if (existing !== null) return this.claimExisting(transaction, existing);
    if (!input.allowNewReservation) return { kind: 'ignored' };
    const rule = await transaction.lockRule(input.ruleId);
    const concurrent = await transaction.findBySource(input.ruleId, input.sourceEventId);
    if (concurrent !== null) return this.claimExisting(transaction, concurrent);
    if (rule?.matches(input.fact) !== true) return { kind: 'ignored' };
    const state = rule.snapshot();
    if (!this.availableActions.includes(state.action.type)) return { kind: 'ignored' };
    const claim = await transaction.reserve({
      ruleId: state.ruleId,
      sourceEventId: input.sourceEventId,
      taskKey: input.taskKey,
      action: state.action,
      ruleAuthorUserId: state.ruleAuthorUserId,
      executionDecided: this.enforcement === null,
    });
    return claim === null ? { kind: 'held' } : { kind: 'claimed', claim };
  }

  /** A recorded outcome wins; a pending execution is leased only when no live claim holds it. */
  private async claimExisting(
    transaction: AutomationRunsTransaction,
    run: AutomationRun,
  ): Promise<ClaimResult> {
    if (run.status !== 'pending') return { kind: 'recorded', run };
    const claim = await transaction.claim(run.id);
    if (claim !== null) return { kind: 'claimed', claim };
    const current = await transaction.findBySource(run.ruleId, run.sourceEventId);
    return current !== null && current.status !== 'pending'
      ? { kind: 'recorded', run: current }
      : { kind: 'held' };
  }

  /**
   * Skips while Billing reports the allowance as used up for a month that has not ended by the
   * database clock. When the month ends between the read and the skip, the status is read once
   * more from Billing; a second answer that cannot decide either lets the execution run.
   */
  private async skipWhileExceeded(
    organizationId: string,
    claim: AutomationRunClaim,
    signal?: AbortSignal,
  ): Promise<ExecuteAutomationRuleOutput | null> {
    const enforcement = this.enforcement;
    if (enforcement === null) return null;
    const reason = 'quota.automation-runs-exceeded';
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const status = await this.quotaStatus(enforcement, organizationId, signal, attempt > 1);
      if (status.kind !== 'exceeded') return null;
      const result = await this.work.run(organizationId, (transaction) =>
        transaction.skip(claim, reason, status.periodEnd),
      );
      if (result === 'not-held') throw claimedElsewhere();
      if (result === 'skipped') {
        enforcement.skips.recorded(claim.run, reason);
        return { status: 'skipped', runId: claim.run.id };
      }
    }
    return null;
  }

  /** Reads the allowance and fails open for any failure but cancellation. */
  private async quotaStatus(
    enforcement: QuotaEnforcement,
    organizationId: string,
    signal: AbortSignal | undefined,
    fresh: boolean,
  ): Promise<AutomationRunsQuotaStatus> {
    try {
      return await enforcement.quota.status(organizationId, signal, fresh);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Error && error.name === 'AbortError') throw error;
      return { kind: 'unavailable' };
    }
  }

  /** Commits an applied outcome and its outbox event atomically after the remote call. */
  private async finish(
    organizationId: string,
    claim: AutomationRunClaim,
    disposition: 'applied' | 'no_op',
  ): Promise<ExecuteAutomationRuleOutput> {
    const settled = await this.work.run(organizationId, async (transaction) => {
      const changed = await transaction.settle(claim, disposition);
      if (changed && disposition === 'applied') await transaction.appendExecuted(claim.run);
      return changed;
    });
    // The delivery that took the lease over resumes the action with the same idempotency key.
    if (!settled) throw claimedElsewhere();
    return { status: disposition, runId: claim.run.id };
  }
  // #endregion
}
