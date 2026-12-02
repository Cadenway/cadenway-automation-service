/**
 * What a run of the reconciliation of the stops did. `outcome` is:
 *
 * - `not-due` when no full scan of the tombstones finished since the last complete reconciliation;
 * - `in-progress` when the run read its bound of pending-deletion pages or sent its bound of lookups,
 *   the next run going on from where it stopped;
 * - `unavailable` when a read of organization-service failed, which keeps every remaining stop and
 *   leaves the reconciliation due where it stood;
 * - `superseded` when a newer finished full scan made another reconciliation due meanwhile, which
 *   the next run starts;
 * - `complete` when both steps ran to their end and the reconciliation was cleared.
 *
 * The counts cover what committed, even in a run that did not complete.
 */
export interface ReconcileOrganizationDeletionStopsOutput {
  // #region Properties
  /** Whether the reconciliation ran, and how far. */
  readonly outcome: 'not-due' | 'in-progress' | 'unavailable' | 'superseded' | 'complete';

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
