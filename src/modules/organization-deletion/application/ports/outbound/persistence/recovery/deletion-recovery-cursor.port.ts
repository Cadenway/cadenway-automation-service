import type { DeletionRecoveryPosition } from '../../../../models/recovery/deletion-recovery-position.model.js';

/** Where the recovery of missed deletions resumes the tombstone export of organization-service. */
export interface DeletionRecoveryCursor {
  // #region Methods
  /** Reads the stored position; `null` before the first stored page. */
  read(): Promise<DeletionRecoveryPosition | null>;

  /** Stores the position. */
  save(position: DeletionRecoveryPosition): Promise<void>;
  // #endregion
}
