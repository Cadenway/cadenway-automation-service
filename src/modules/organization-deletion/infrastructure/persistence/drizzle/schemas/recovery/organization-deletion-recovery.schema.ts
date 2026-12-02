import { sql } from 'drizzle-orm';
import { boolean, check, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * The position of the recovery of missed deletions in the tombstone export of organization-service:
 * one row, without organization (the export spans every organization), holding the opaque cursor of
 * the next page to read (`null` for the first page), the start of the full scan in progress and
 * the start of the last finished one; and the reconciliation of the stops still due, identified by
 * the start of the full scan that made it due (`reconciliation_scan_at`, `null` when none is due),
 * with the cursor of the next page of the pending-deletion export (`reconciliation_cursor`, `null`
 * for the first), whether that export was read to its end (`reconciliation_exported`), and the last
 * organization whose stop step 2 confirmed (`reconciliation_confirmed_after`).
 */
export const organizationDeletionRecovery = pgTable(
  'organization_deletion_recovery',
  {
    singleton: boolean('singleton').primaryKey(),
    cursor: text('cursor'),
    fullScanStartedAt: timestamp('full_scan_started_at', { withTimezone: true, precision: 3 }),
    lastFullScanAt: timestamp('last_full_scan_at', { withTimezone: true, precision: 3 }),
    reconciliationScanAt: timestamp('reconciliation_scan_at', { withTimezone: true, precision: 3 }),
    reconciliationCursor: text('reconciliation_cursor'),
    reconciliationExported: boolean('reconciliation_exported').notNull().default(false),
    reconciliationConfirmedAfter: uuid('reconciliation_confirmed_after'),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    check('organization_deletion_recovery_singleton_check', sql`${table.singleton}`),
    check(
      'organization_deletion_recovery_cursor_check',
      sql`${table.cursor} is null or char_length(${table.cursor}) between 1 and 1024`,
    ),
    check(
      'organization_deletion_recovery_reconciliation_check',
      sql`(${table.reconciliationCursor} is null or char_length(${table.reconciliationCursor}) between 1 and 1024) and (${table.reconciliationScanAt} is not null or (${table.reconciliationCursor} is null and not ${table.reconciliationExported})) and (${table.reconciliationConfirmedAfter} is null or ${table.reconciliationExported})`,
    ),
  ],
);
