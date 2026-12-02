import { organizationPolicy } from '@cadenway/nest-common/database';
import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * The deletion state of each organization a deletion event or the tombstone export reached: the
 * highest `deletionSequence` applied, whether the runs of its rules are stopped, and its tombstone
 * (`deleted_at`), kept for good after the erasure (`erased_at`) so a late event is dropped and no
 * trigger runs again. One row per organization, keyed by it, with forced row-level security; the
 * recovery writes it in a system transaction.
 */
export const organizationDeletions = pgTable(
  'organization_deletions',
  {
    organizationId: uuid('organization_id').primaryKey(),
    appliedSequence: integer('applied_sequence').notNull().default(0),
    runsStopped: boolean('runs_stopped').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true, precision: 3 }),
    erasedAt: timestamp('erased_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    check('organization_deletions_sequence_check', sql`${table.appliedSequence} >= 0`),
    check(
      'organization_deletions_tombstone_check',
      sql`(${table.deletedAt} is null or ${table.runsStopped}) and (${table.erasedAt} is null or ${table.deletedAt} is not null)`,
    ),
    organizationPolicy('organization_deletions_organization_isolation'),
  ],
);
