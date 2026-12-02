import type { AutomationRule } from '../../../../../domain/aggregates/rules/automation-rule.aggregate.js';
import type { AutomationRunClaim } from '../../../../models/runs/automation-run-claim.model.js';
import type { AutomationRunSkipReason } from '../../../../models/runs/automation-run-skip-reason.model.js';
import type { AutomationRunSkipResult } from '../../../../models/runs/automation-run-skip-result.model.js';
import type { AutomationRun } from '../../../../models/runs/automation-run.model.js';
import type { AutomationRunReservation } from '../../../../models/runs/automation-run-reservation.model.js';

/**
 * Reads and writes one tenant's execution decisions in a single transaction.
 *
 * The organization, rule and triggering event identify one execution. A delivery claims that key
 * with a lease before deciding; every later write is fenced by the claim's lease token and returns
 * `false` when another delivery has taken the lease over or the outcome is already recorded.
 */
export interface AutomationRunsTransaction {
  // #region Properties
  /** Reads a prior claim or outcome without depending on the current rule state. */
  readonly findBySource: (ruleId: string, sourceEventId: string) => Promise<AutomationRun | null>;

  /** Locks a current rule against disablement and deletion before a new decision. */
  readonly lockRule: (ruleId: string) => Promise<AutomationRule | null>;

  /**
   * Creates the execution and leases it to this delivery. Returns `null` when another delivery
   * created it first, whatever its state.
   */
  readonly reserve: (input: AutomationRunReservation) => Promise<AutomationRunClaim | null>;

  /**
   * Leases a pending execution whose lease is absent or expired. Returns `null` while another
   * delivery holds a live lease or once an outcome is recorded.
   */
  readonly claim: (runId: string) => Promise<AutomationRunClaim | null>;

  /** Records the choice to execute and renews the lease before the action leaves the service. */
  readonly decideExecution: (claim: AutomationRunClaim) => Promise<boolean>;

  /**
   * Gives up the lease after a failed attempt, keeping the execution identity and any recorded
   * decision, so that the next delivery can claim it at once.
   */
  readonly release: (claim: AutomationRunClaim) => Promise<boolean>;

  /**
   * Records the final skip outcome with its reason and releases the lease, only while the database
   * clock is before `notAfter`, the end of the month the quota status described.
   */
  readonly skip: (
    claim: AutomationRunClaim,
    reason: AutomationRunSkipReason,
    notAfter: Date,
  ) => Promise<AutomationRunSkipResult>;

  /** Records the final action outcome and releases the lease. */
  readonly settle: (
    claim: AutomationRunClaim,
    disposition: 'applied' | 'no_op',
  ) => Promise<boolean>;

  /** Appends the published execution fact through this same transaction's outbox. */
  readonly appendExecuted: (run: AutomationRun) => Promise<void>;
  // #endregion
}
