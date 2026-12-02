/**
 * The reconciliation of the stops that is due, and where it stands. It is identified by
 * `scanStartedAt`, the start of the full scan of the tombstone export whose end made it due: a later
 * finished scan replaces it with a new one, and every write of its progress is conditional on that
 * identity, so an overlapping run never rewrites a newer reconciliation.
 */
export interface StopReconciliationPosition {
  // #region Properties
  /** The start of the full scan that made this reconciliation due. */
  readonly scanStartedAt: Date;

  /** The cursor of the next page of the pending-deletion export, `null` for the first. */
  readonly cursor: string | null;

  /** Whether the pending-deletion export was read to `nextCursor: null` for this reconciliation. */
  readonly exported: boolean;

  /**
   * The last organization whose stop step 2 confirmed, by ascending organization, `null` before the
   * first batch; set only once the export was read to its end.
   */
  readonly confirmedAfter: string | null;
  // #endregion
}
