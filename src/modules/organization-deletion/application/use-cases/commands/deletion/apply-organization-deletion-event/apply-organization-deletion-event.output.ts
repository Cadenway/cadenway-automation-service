import type { OrganizationDeletionOutcome } from '../../../../../domain/value-objects/deletion/organization-deletion-outcome.value-object.js';

/** What the event did to the deletion state, and whether it enqueued the erasure. */
export interface ApplyOrganizationDeletionEventOutput {
  // #region Properties
  /** `applied`, `stale` (older than the applied sequence) or `dropped` (after the tombstone). */
  readonly outcome: OrganizationDeletionOutcome;

  /** Whether an erasure job was inserted in the transaction of the event. */
  readonly erasureEnqueued: boolean;
  // #endregion
}
