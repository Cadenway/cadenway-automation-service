import type { OrganizationErasureBatch } from '../../../../models/erasure/organization-erasure-batch.model.js';

/** Erases the data of a deleted organization from every tenant table of the service. */
export interface OrganizationDataEraser {
  // #region Methods
  /**
   * Erases one bounded batch in a tenant transaction of its own, so a failure rolls back that batch
   * alone and the next call resumes from what is left. Emits no event. Resolves `none-left` once
   * nothing of the organization is left.
   */
  eraseBatch(organizationId: string): Promise<OrganizationErasureBatch>;
  // #endregion
}
