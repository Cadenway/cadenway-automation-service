/**
 * What automation-service applied of the deletion of one organization ("Ordering of the deletion
 * events" of `asyncapi/organization-service.yaml`).
 */
export interface OrganizationDeletionSnapshot {
  // #region Properties
  /** The organization, in lower case. */
  readonly organizationId: string;

  /** The highest `deletionSequence` applied to the state, `0` before any. */
  readonly appliedSequence: number;

  /**
   * Whether the runs of the rules of the organization are stopped: from a scheduling until a newer
   * cancellation, and for good from the tombstone.
   */
  readonly runsStopped: boolean;

  /**
   * The `deleteAt` of the scheduling that stopped the runs, while they are stopped and no tombstone
   * is recorded; `null` otherwise.
   */
  readonly stopDeleteAt: Date | null;

  /** The tombstone: when the organization was deleted for good, `null` while it lives. */
  readonly deletedAt: Date | null;

  /** When the erasure of its data finished, `null` before. */
  readonly erasedAt: Date | null;

  /** How many erasure attempts started, `0` before the first. */
  readonly erasureAttempts: number;

  /**
   * When the next erasure attempt is due: the tombstone time at first, pushed back by each attempt
   * that starts; `null` while there is no tombstone.
   */
  readonly nextErasureAt: Date | null;
  // #endregion
}
