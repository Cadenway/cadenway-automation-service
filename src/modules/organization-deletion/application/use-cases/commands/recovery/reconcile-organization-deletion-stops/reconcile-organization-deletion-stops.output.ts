/**
 * What a run of the reconciliation of the stops did. `outcome` is `not-due` when no full scan of the
 * tombstones finished since the last complete reconciliation, `complete` when both steps ran to
 * their end, `unavailable` when a read of organization-service failed, which keeps every remaining
 * stop and leaves the reconciliation due for the next run. The counts cover what committed, even
 * in a run that did not complete.
 */
export interface ReconcileOrganizationDeletionStopsOutput {
  // #region Properties
  /** Whether the reconciliation ran, and to its end. */
  readonly outcome: 'not-due' | 'complete' | 'unavailable';

  /** Schedulings recorded from the pending export or a `pending-deletion` answer. */
  readonly scheduled: number;

  /** Stops released by an `active` answer. */
  readonly released: number;

  /** Terminal fences recorded from a `deleted` answer. */
  readonly fenced: number;

  /** Stops whose organization the lookup listed as `unknown`, an anomaly; they stay stopped. */
  readonly unknown: readonly string[];
  // #endregion
}
