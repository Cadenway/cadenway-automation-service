import type { OrganizationDeletionStore } from '../../../../models/transactions/organization-deletion-store.model.js';

/** Opens or joins the transactions of the deletion state. */
export interface OrganizationDeletionUnitOfWork {
  // #region Methods
  /**
   * Runs `work` in the tenant transaction of the organization of the context, joining the one
   * already open (the deduplication transaction of an event, the claim of an execution).
   */
  inTenant<TResult>(work: (store: OrganizationDeletionStore) => Promise<TResult>): Promise<TResult>;

  /**
   * Runs `work` in a system transaction of its own, outside any organization: the recovery, which
   * records the tombstones of several organizations. It cannot run inside a tenant transaction.
   */
  inSystem<TResult>(
    work: (store: OrganizationDeletionStore) => Promise<TResult>,
    readOnly: boolean,
  ): Promise<TResult>;
  // #endregion
}
