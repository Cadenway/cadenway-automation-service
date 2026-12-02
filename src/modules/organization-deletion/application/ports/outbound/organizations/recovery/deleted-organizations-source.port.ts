import type { DeletedOrganizationsRead } from '../../../../models/recovery/deleted-organizations-read.model.js';

/** The tombstone export of organization-service (`listDeletedOrganizationsInternal`). */
export interface DeletedOrganizationsSource {
  // #region Methods
  /**
   * Reads one page after `cursor` (`null` for the first) as the system actor `automation-service`.
   * Must run outside any transaction. Resolves `cursor-rejected` when organization-service refuses
   * the cursor; rejects on any other failure.
   */
  page(cursor: string | null): Promise<DeletedOrganizationsRead>;
  // #endregion
}
