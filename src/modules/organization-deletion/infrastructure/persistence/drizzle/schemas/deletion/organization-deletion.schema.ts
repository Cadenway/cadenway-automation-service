import { organizationPolicy } from '@cadenway/nest-common/database';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * The deletion state of each organization a deletion event or the tombstone export reached: the
 * highest `deletionSequence` applied, whether the runs of its rules are stopped (with the `deleteAt`
 * of the scheduling that stopped them, `stop_delete_at`), and its tombstone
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
    index('organization_deletions_stop_delete_at_idx')
      .on(table.stopDeleteAt)
      .where(sql`${table.stopDeleteAt} is not null`),
    index('organization_deletions_due_erasure_idx')
      .on(table.nextErasureAt, table.organizationId)
      .where(sql`${table.deletedAt} is not null and ${table.erasedAt} is null`),
    organizationPolicy('organization_deletions_organization_isolation'),
  ],
);
