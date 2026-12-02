import type { DeletionRecoveryPosition } from '../../../../models/recovery/deletion-recovery-position.model.js';
import type { StopReconciliationPosition } from '../../../../models/recovery/stop-reconciliation-position.model.js';

/**
 * Where the recovery of missed deletions resumes the tombstone export of organization-service, and
 * the reconciliation of the stops that a finished full scan made due.
 */
export interface DeletionRecoveryCursor {
  // #region Methods
  /** Reads the stored position; `null` before the first stored page. */
  read(): Promise<DeletionRecoveryPosition | null>;

  /** Stores the position in the tombstone export, leaving the reconciliation untouched. */
  save(position: DeletionRecoveryPosition): Promise<void>;

  /**
   * Makes a reconciliation due for the full scan that started at `scanStartedAt` and just finished,
   * from the first page of the pending-deletion export, unless one of a scan as recent or more
   * recent is already due. Needs the stored position.
   */
  markReconciliationDue(scanStartedAt: Date): Promise<void>;

  /** Reads the reconciliation due, `null` when none is. */
  readReconciliation(): Promise<StopReconciliationPosition | null>;

  /**
   * Stores the progress of the reconciliation `position.scanStartedAt` identifies, only while it is
   * still the one due. Resolves whether it was.
   */
  advanceReconciliation(position: StopReconciliationPosition): Promise<boolean>;

  /**
   * Clears the reconciliation of the full scan that started at `scanStartedAt`, only while it is
   * still the one due, never the tombstone cursor nor a newer reconciliation. Resolves whether it
   * was.
   */
  finishReconciliation(scanStartedAt: Date): Promise<boolean>;
  // #endregion
}
