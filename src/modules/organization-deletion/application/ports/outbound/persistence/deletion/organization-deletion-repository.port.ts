import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';

/** The deletion states of the organizations, bound to the transaction of a unit of work. */
export interface OrganizationDeletionRepository {
  // #region Methods
  /**
   * Locks the state of the organization `FOR UPDATE`, creating its initial row first when no event
   * reached it yet, so two deletion events of one organization apply one after the other.
   */
  lock(organizationId: string): Promise<OrganizationDeletion>;

  /**
   * Reads the state, `null` when no event reached the organization. With `share`, holds it
   * `FOR SHARE` until the commit, so a deletion event applied meanwhile waits for the reader.
   */
  find(organizationId: string, lock: 'share' | 'none'): Promise<OrganizationDeletion | null>;

  /** Writes a state read with `lock`. */
  save(state: OrganizationDeletion): Promise<void>;
  // #endregion
}
