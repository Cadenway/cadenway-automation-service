/**
 * Where the recovery of missed deletions stands in the tombstone export of organization-service.
 * A full scan reads the export again from its first page, at least once a day, because a deletion
 * that commits while a page is read may sort before the cursor already stored. Each finished full
 * scan makes the reconciliation of the stops due until one completes.
 */
export interface DeletionRecoveryPosition {
  // #region Properties
  /** The cursor of the next page to read, `null` for the first page. */
  readonly cursor: string | null;

  /** When the full scan in progress started from the first page, `null` between full scans. */
  readonly fullScanStartedAt: Date | null;

  /** When the last finished full scan started, `null` before the first one finished. */
  readonly lastFullScanAt: Date | null;

  /**
   * Whether a full scan of the tombstones finished since the last complete reconciliation of the
   * stops, which then runs at the end of each recovery until it completes.
   */
  readonly reconciliationDue: boolean;
  // #endregion
}
