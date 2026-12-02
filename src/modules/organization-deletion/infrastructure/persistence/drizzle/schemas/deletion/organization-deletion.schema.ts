import { organizationPolicy } from '@cadenway/nest-common/database';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * The deletion state of each organization a deletion event, the tombstone export or the
 * reconciliation of the stops reached: the highest `deletionSequence` applied, whether the runs of
 * its rules are stopped (with the `deleteAt` of the scheduling that stopped them, `stop_delete_at`,
 * when known), the terminal fence of a final deletion the lookup observed before any tombstone
 * (`final_deletion_observed`, with `final_deletion_sequence` when known; its invariants live in the
 * domain, so that no constraint refuses a write of the previous release), the reconciliation whose
 * pending-deletion export listed it (`pending_listed_scan_at`, the start of the full scan that made
 * that reconciliation due), and its tombstone
 * (`deleted_at`), kept for good after the erasure (`erased_at`) so a late event is dropped and no
 * trigger runs again. `erasure_attempts` and `next_erasure_at` schedule the erasure attempts, each
 * pushed back further than the one before. One row per organization, keyed by it, with forced
 * row-level security; the recovery and the resumption of the erasures use a system transaction.
 * Its readers and writers serialize on a transaction-scoped advisory lock of the organization, which
 * exists before the row does.
 */
export const organizationDeletions = pgTable(
  'organization_deletions',
  {
    organizationId: uuid('organization_id').primaryKey(),
    appliedSequence: integer('applied_sequence').notNull().default(0),
    runsStopped: boolean('runs_stopped').notNull().default(false),
    stopDeleteAt: timestamp('stop_delete_at', { withTimezone: true, precision: 3 }),
    finalDeletionObserved: boolean('final_deletion_observed').notNull().default(false),
    finalDeletionSequence: integer('final_deletion_sequence'),
    pendingListedScanAt: timestamp('pending_listed_scan_at', { withTimezone: true, precision: 3 }),
    deletedAt: timestamp('deleted_at', { withTimezone: true, precision: 3 }),
    erasedAt: timestamp('erased_at', { withTimezone: true, precision: 3 }),
    erasureAttempts: integer('erasure_attempts').notNull().default(0),
    nextErasureAt: timestamp('next_erasure_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    check('organization_deletions_sequence_check', sql`${table.appliedSequence} >= 0`),
    check(
      'organization_deletions_tombstone_check',
      sql`(${table.deletedAt} is null or ${table.runsStopped}) and (${table.erasedAt} is null or ${table.deletedAt} is not null)`,
    ),
    check(
      'organization_deletions_erasure_check',
      sql`${table.erasureAttempts} >= 0 and (${table.nextErasureAt} is null) = (${table.deletedAt} is null)`,
    ),
    check(
      'organization_deletions_stop_check',
      sql`(${table.stopDeleteAt} is not null) = (${table.runsStopped} and ${table.deletedAt} is null)`,
    ),
    index('organization_deletions_open_stop_idx')
      .on(table.organizationId)
      .where(
        sql`${table.runsStopped} and ${table.deletedAt} is null and not ${table.finalDeletionObserved}`,
      ),
    index('organization_deletions_due_erasure_idx')
      .on(table.nextErasureAt, table.organizationId)
      .where(sql`${table.deletedAt} is not null and ${table.erasedAt} is null`),
    organizationPolicy('organization_deletions_organization_isolation'),
  ],
);
