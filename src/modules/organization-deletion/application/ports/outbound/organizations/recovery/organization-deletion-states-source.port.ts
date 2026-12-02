import type { OrganizationDeletionStates } from '../../../../models/recovery/organization-deletion-states.model.js';
import type { PendingOrganizationDeletionPage } from '../../../../models/recovery/pending-organization-deletion-page.model.js';

/**
 * The reads of organization-service the reconciliation of the stops needs ("Reconciliation of the
 * stops" of `asyncapi/organization-service.yaml`): the pending-deletion export
 * (`listPendingOrganizationDeletionsInternal`) and the deletion-state lookup
 * (`getOrganizationDeletionStatesInternal`), both as the system actor `automation-service`. Both
 * must run outside any transaction and reject on any failure, a refused cursor, a `404` or a `503`
 * included, without echoing upstream data.
 */
export interface OrganizationDeletionStatesSource {
  // #region Methods
  /** Reads one page of pending deletions after `cursor` (`null` for the first). */
  pendingPage(cursor: string | null): Promise<PendingOrganizationDeletionPage>;

  /** Reads the current deletion state of 1 to 100 organizations, in one snapshot. */
  lookup(organizationIds: readonly string[]): Promise<OrganizationDeletionStates>;
  // #endregion
}
