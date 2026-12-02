import { sql } from 'drizzle-orm';
import { boolean, check, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * The position of the recovery of missed deletions in the tombstone export of organization-service:
 * one row, without organization (the export spans every organization), holding the opaque cursor of
 * the next page to read (`null` for the first page), the start of the full scan in progress, the
 * start of the last finished one, and whether the reconciliation of the stops that follows a
 * finished full scan is still due.
 */
export const organizationDeletionRecovery = pgTable(
  'organization_deletion_recovery',
  {
    singleton: boolean('singleton').primaryKey(),
    cursor: text('cursor'),
    fullScanStartedAt: timestamp('full_scan_started_at', { withTimezone: true, precision: 3 }),
    lastFullScanAt: timestamp('last_full_scan_at', { withTimezone: true, precision: 3 }),
    reconciliationDue: boolean('reconciliation_due').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    check('organization_deletion_recovery_singleton_check', sql`${table.singleton}`),
    check(
      'organization_deletion_recovery_cursor_check',
      sql`${table.cursor} is null or char_length(${table.cursor}) between 1 and 1024`,
    ),
  ],
);
