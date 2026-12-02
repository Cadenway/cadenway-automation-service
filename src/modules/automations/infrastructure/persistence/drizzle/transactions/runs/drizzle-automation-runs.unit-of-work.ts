import type {
  DatabaseSchema,
  TenantTransactionRunner,
  TransactionScope,
} from '@cadenway/nest-common/database';
import { and, eq, isNull, lte, or, sql, type SQL } from 'drizzle-orm';

import type { AutomationRunClaim } from '../../../../../application/models/runs/automation-run-claim.model.js';
import type { AutomationRun } from '../../../../../application/models/runs/automation-run.model.js';
import type { AutomationRunsTransaction } from '../../../../../application/ports/outbound/transactions/runs/automation-runs-transaction.port.js';
import type { AutomationRunsUnitOfWork } from '../../../../../application/ports/outbound/transactions/runs/automation-runs-unit-of-work.port.js';
import type { AutomationTaskVocabulary } from '../../../../../domain/value-objects/rules/automation-task-vocabulary.value-object.js';
import { mapAutomationRule } from '../../mappers/rules/automation-rule.mapper.js';
import { automationRules } from '../../schemas/rules/automation-rules.schema.js';
import { automationRuns } from '../../schemas/runs/automation-runs.schema.js';

/**
 * Default lease of a claim, in seconds. It outlasts one job attempt, which the queue aborts after
 * 30 seconds, and stays well inside the queue's retry schedule so a later attempt can take over
 * the claim of a crashed claimant.
 */
const defaultLeaseSeconds = 60;

type AutomationRunRow = typeof automationRuns.$inferSelect;

function toClaim(row: AutomationRunRow | undefined): AutomationRunClaim | null {
  if (row === undefined) return null;
  if (row.leaseToken === null) throw new Error('A claimed automation run has no lease.');
  return { run: row, leaseToken: row.leaseToken };
}

/** Owns execution claims, outcomes and the outbox append in a single tenant transaction. */
export class DrizzleAutomationRunsUnitOfWork implements AutomationRunsUnitOfWork {
  // #region Constructor
  /**
   * Uses the shared tenant runner, Task vocabulary and transaction-bound event writer. Lease times
   * come from the database clock so replicas agree on expiry.
   */
  public constructor(
    private readonly runner: TenantTransactionRunner<DatabaseSchema>,
    private readonly vocabulary: AutomationTaskVocabulary,
    private readonly appendExecuted: (
      scope: TransactionScope<DatabaseSchema>,
      run: AutomationRun,
    ) => Promise<void>,
    private readonly leaseSeconds: number = defaultLeaseSeconds,
  ) {
    if (!Number.isInteger(leaseSeconds) || leaseSeconds < 1) {
      throw new RangeError('The automation claim lease must be a positive number of seconds.');
    }
  }
  // #endregion

  // #region Methods
  /** Joins the current verified tenant and commits all callback operations together. */
  public run<T>(
    organizationId: string,
    work: (transaction: AutomationRunsTransaction) => Promise<T>,
  ): Promise<T> {
    return this.runner.run(async (scope) => {
      if (scope.kind !== 'tenant' || scope.organizationId !== organizationId) {
        throw new Error('Run write organization does not match the tenant transaction.');
      }
      const leaseExpiry = sql`statement_timestamp() + make_interval(secs => ${this.leaseSeconds})`;
      const findBySource = async (ruleId: string, sourceEventId: string) => {
        const rows = await scope.db
          .select()
          .from(automationRuns)
          .where(
            and(
              eq(automationRuns.organizationId, organizationId),
              eq(automationRuns.ruleId, ruleId),
              eq(automationRuns.sourceEventId, sourceEventId),
            ),
          )
          .limit(1);
        return rows[0] ?? null;
      };
      // Every write of a claimant is fenced by its token on a still pending execution.
      const heldBy = (claim: AutomationRunClaim): SQL | undefined =>
        and(
          eq(automationRuns.organizationId, organizationId),
          eq(automationRuns.id, claim.run.id),
          eq(automationRuns.status, 'pending'),
          eq(automationRuns.leaseToken, claim.leaseToken),
        );
      const transaction: AutomationRunsTransaction = {
        findBySource,
        lockRule: async (ruleId) => {
          const rows = await scope.db
            .select()
            .from(automationRules)
            .where(
              and(
                eq(automationRules.organizationId, organizationId),
                eq(automationRules.id, ruleId),
              ),
            )
            .limit(1)
            .for('update');
          return rows[0] === undefined ? null : mapAutomationRule(rows[0], this.vocabulary);
        },
        reserve: async (input) => {
          const inserted = await scope.db
            .insert(automationRuns)
            .values({
              organizationId,
              ...input,
              leaseToken: sql`gen_random_uuid()`,
              leaseExpiresAt: leaseExpiry,
            })
            .onConflictDoNothing({
              target: [
                automationRuns.organizationId,
                automationRuns.ruleId,
                automationRuns.sourceEventId,
              ],
            })
            .returning();
          return toClaim(inserted[0]);
        },
        claim: async (runId) => {
          const rows = await scope.db
            .update(automationRuns)
            .set({
              leaseToken: sql`gen_random_uuid()`,
              leaseExpiresAt: leaseExpiry,
              updatedAt: sql`now()`,
            })
            .where(
              and(
                eq(automationRuns.organizationId, organizationId),
                eq(automationRuns.id, runId),
                eq(automationRuns.status, 'pending'),
                or(
                  isNull(automationRuns.leaseExpiresAt),
                  lte(automationRuns.leaseExpiresAt, sql`statement_timestamp()`),
                ),
              ),
            )
            .returning();
          return toClaim(rows[0]);
        },
        decideExecution: async (claim) => {
          const rows = await scope.db
            .update(automationRuns)
            .set({ executionDecided: true, leaseExpiresAt: leaseExpiry, updatedAt: sql`now()` })
            .where(heldBy(claim))
            .returning({ id: automationRuns.id });
          return rows.length === 1;
        },
        release: async (claim) => {
          const rows = await scope.db
            .update(automationRuns)
            .set({ leaseToken: null, leaseExpiresAt: null, updatedAt: sql`now()` })
            .where(heldBy(claim))
            .returning({ id: automationRuns.id });
          return rows.length === 1;
        },
        skip: async (claim, reason, notAfter) => {
          const undecided = and(heldBy(claim), eq(automationRuns.executionDecided, false));
          const rows = await scope.db
            .update(automationRuns)
            .set({
              status: 'skipped',
              skipReason: reason,
              leaseToken: null,
              leaseExpiresAt: null,
              updatedAt: sql`now()`,
            })
            .where(
              and(undecided, sql`statement_timestamp() < ${notAfter.toISOString()}::timestamptz`),
            )
            .returning({ id: automationRuns.id });
          if (rows.length === 1) return 'skipped';
          const held = await scope.db
            .select({ id: automationRuns.id })
            .from(automationRuns)
            .where(undecided)
            .limit(1);
          return held.length === 1 ? 'period-ended' : 'not-held';
        },
        settle: async (claim, disposition) => {
          const rows = await scope.db
            .update(automationRuns)
            .set({
              status: disposition,
              executedAt: disposition === 'applied' ? sql`date_trunc('milliseconds', now())` : null,
              leaseToken: null,
              leaseExpiresAt: null,
              updatedAt: sql`now()`,
            })
            .where(heldBy(claim))
            .returning({ id: automationRuns.id });
          return rows.length === 1;
        },
        appendExecuted: async (run) => {
          const rows = await scope.db
            .select()
            .from(automationRuns)
            .where(
              and(
                eq(automationRuns.organizationId, organizationId),
                eq(automationRuns.id, run.id),
                eq(automationRuns.status, 'applied'),
              ),
            )
            .limit(1);
          const applied = rows[0];
          if (applied === undefined) throw new Error('The applied automation run was not found.');
          await this.appendExecuted(scope, applied);
        },
      };
      return work(transaction);
    });
  }
  // #endregion
}
