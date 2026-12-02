import type { TransactionDatabase } from '@cadenway/nest-common/database';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import type { OrganizationDeletionRepository } from '../../../../../application/ports/outbound/persistence/deletion/organization-deletion-repository.port.js';
import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import { organizationDeletions } from '../../schemas/deletion/organization-deletion.schema.js';

/** The row of `organization_deletions` the repository maps. */
type OrganizationDeletionRow = typeof organizationDeletions.$inferSelect;

/** Maps a stored row to the aggregate, which refuses a row that breaks an invariant. */
function toState(row: OrganizationDeletionRow): OrganizationDeletion {
  return OrganizationDeletion.restore({
    organizationId: row.organizationId,
    appliedSequence: row.appliedSequence,
    runsStopped: row.runsStopped,
    stopDeleteAt: row.stopDeleteAt,
    finalDeletionObserved: row.finalDeletionObserved,
    finalDeletionSequence: row.finalDeletionSequence,
    deletedAt: row.deletedAt,
    erasedAt: row.erasedAt,
    erasureAttempts: row.erasureAttempts,
    nextErasureAt: row.nextErasureAt,
  });
}

/**
 * The key of the transaction-scoped advisory lock of the deletion state of an organization, a
 * 64-bit hash of a name this service alone uses: it exists before any row of the organization, so
 * the first deletion event and the writers that run before it serialize too. A hash collision only
 * serializes two organizations more than needed.
 */
function lockKey(organizationId: string): SQL {
  return sql`hashtextextended(${`automation-service:organization-deletion:${organizationId}`}, 0)`;
}

/**
 * `OrganizationDeletionRepository` on Drizzle, bound to one transaction: a tenant one, where
 * row-level security limits the rows to the organization of the context, or a system one for the
 * recovery and the resumption of the erasures. Every statement on one organization filters on it
 * explicitly.
 */
export class DrizzleOrganizationDeletionRepository implements OrganizationDeletionRepository {
  // #region Constructor
  /** Binds the repository to the query builders of the transaction. */
  public constructor(private readonly db: TransactionDatabase) {}
  // #endregion

  // #region Methods
  /** Takes the exclusive advisory lock, inserts the initial row when missing, then locks it. */
  public async lock(organizationId: string): Promise<OrganizationDeletion> {
    await this.db.execute(sql`select pg_advisory_xact_lock(${lockKey(organizationId)})`);
    await this.db
      .insert(organizationDeletions)
      .values({ organizationId })
      .onConflictDoNothing({ target: organizationDeletions.organizationId });
    const [row] = await this.db
      .select()
      .from(organizationDeletions)
      .where(eq(organizationDeletions.organizationId, organizationId))
      .for('update');
    if (row === undefined) throw new Error('The organization deletion state vanished.');
    return toState(row);
  }

  /** Reads the state, after the shared advisory lock when asked. */
  public async find(
    organizationId: string,
    lock: 'share' | 'none',
  ): Promise<OrganizationDeletion | null> {
    if (lock === 'share') {
      await this.db.execute(sql`select pg_advisory_xact_lock_shared(${lockKey(organizationId)})`);
    }
    const [row] = await this.db
      .select()
      .from(organizationDeletions)
      .where(eq(organizationDeletions.organizationId, organizationId));
    return row === undefined ? null : toState(row);
  }

  /** Writes the state of a locked row. */
  public async save(state: OrganizationDeletion): Promise<void> {
    const {
      organizationId,
      appliedSequence,
      runsStopped,
      stopDeleteAt,
      finalDeletionObserved,
      finalDeletionSequence,
      deletedAt,
      erasedAt,
      erasureAttempts,
      nextErasureAt,
    } = state.snapshot;
    await this.db
      .update(organizationDeletions)
      .set({
        appliedSequence,
        runsStopped,
        stopDeleteAt,
        finalDeletionObserved,
        finalDeletionSequence,
        deletedAt,
        erasedAt,
        erasureAttempts,
        nextErasureAt,
        updatedAt: sql`now()`,
      })
      .where(eq(organizationDeletions.organizationId, organizationId));
  }

  /** Reads the due, unfinished erasures through `organization_deletions_due_erasure_idx`. */
  public async listDueErasures(limit: number): Promise<readonly string[]> {
    const rows = await this.db
      .select({ organizationId: organizationDeletions.organizationId })
      .from(organizationDeletions)
      .where(
        and(
          isNotNull(organizationDeletions.deletedAt),
          isNull(organizationDeletions.erasedAt),
          lte(organizationDeletions.nextErasureAt, sql`statement_timestamp()`),
        ),
      )
      .orderBy(asc(organizationDeletions.nextErasureAt), asc(organizationDeletions.organizationId))
      .limit(limit);
    return rows.map((row) => row.organizationId);
  }

  /**
   * Writes `next` with a conditional update on the applied sequence, the fence and the absence of
   * tombstone of `held`.
   */
  public async replace(held: OrganizationDeletion, next: OrganizationDeletion): Promise<boolean> {
    const { organizationId, appliedSequence, finalDeletionObserved } = held.snapshot;
    if (next.snapshot.organizationId !== organizationId) {
      throw new Error('A replacement keeps its organization.');
    }
    const {
      appliedSequence: nextSequence,
      runsStopped,
      stopDeleteAt,
      finalDeletionObserved: nextFence,
      finalDeletionSequence,
    } = next.snapshot;
    const written = await this.db
      .update(organizationDeletions)
      .set({
        appliedSequence: nextSequence,
        runsStopped,
        stopDeleteAt,
        finalDeletionObserved: nextFence,
        finalDeletionSequence,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(organizationDeletions.organizationId, organizationId),
          eq(organizationDeletions.appliedSequence, appliedSequence),
          eq(organizationDeletions.finalDeletionObserved, finalDeletionObserved),
          isNull(organizationDeletions.deletedAt),
        ),
      )
      .returning({ organizationId: organizationDeletions.organizationId });
    return written.length === 1;
  }

  /** Marks the organizations listed by the export of the reconciliation. */
  public async markListed(organizationIds: readonly string[], scanStartedAt: Date): Promise<void> {
    if (organizationIds.length === 0) return;
    await this.db
      .update(organizationDeletions)
      .set({ pendingListedScanAt: scanStartedAt })
      .where(inArray(organizationDeletions.organizationId, [...organizationIds]));
  }

  /** Reads the open stops through `organization_deletions_open_stop_idx`. */
  public async listOpenStops(
    scanStartedAt: Date,
    after: string | null,
    limit: number,
  ): Promise<readonly string[]> {
    const rows = await this.db
      .select({ organizationId: organizationDeletions.organizationId })
      .from(organizationDeletions)
      .where(
        and(
          eq(organizationDeletions.runsStopped, true),
          isNull(organizationDeletions.deletedAt),
          eq(organizationDeletions.finalDeletionObserved, false),
          or(
            isNull(organizationDeletions.pendingListedScanAt),
            ne(organizationDeletions.pendingListedScanAt, scanStartedAt),
          ),
          after === null ? undefined : gt(organizationDeletions.organizationId, after),
        ),
      )
      .orderBy(asc(organizationDeletions.organizationId))
      .limit(limit);
    return rows.map((row) => row.organizationId);
  }
  // #endregion
}
