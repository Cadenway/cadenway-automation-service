import type { DeletedOrganizationPage } from '../../../../models/recovery/deleted-organization-page.model.js';

/** The tombstone export of organization-service (`listDeletedOrganizationsInternal`). */
export interface DeletedOrganizationsSource {
  // #region Methods
  /**
   * Reads one page after `cursor` (`null` for the first) as the system actor `automation-service`.
   * Must run outside any transaction.
   */
  page(cursor: string | null): Promise<DeletedOrganizationPage>;
  // #endregion
}
