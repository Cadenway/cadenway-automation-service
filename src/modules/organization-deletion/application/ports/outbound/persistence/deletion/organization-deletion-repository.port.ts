import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';

/** The deletion states of the organizations, bound to the transaction of a unit of work. */
export interface OrganizationDeletionRepository {
  // #region Methods
  /**
   * Takes the exclusive deletion lock of the organization for the transaction, then reads its state,
   * creating the initial row first when no event reached it yet: two deletion events of one
   * organization apply one after the other, and after the admissions, fanouts and claims that hold
   * the shared lock.
   */
  lock(organizationId: string): Promise<OrganizationDeletion>;

  /**
   * Reads the state, `null` when no event reached the organization. With `share`, first takes the
   * shared deletion lock of the organization for the transaction, even when no row exists yet, so a
   * deletion event applied meanwhile waits for the reader's commit.
   */
  find(organizationId: string, lock: 'share' | 'none'): Promise<OrganizationDeletion | null>;

  /** Writes a state read with `lock`. */
  save(state: OrganizationDeletion): Promise<void>;

  /**
   * Writes `next` only while the stored row still holds the applied sequence, the terminal fence
   * and the absence of tombstone of `held`, the state read with `lock` in the same transaction.
   * Resolves whether it wrote, so a reconciliation never overwrites an event applied meanwhile.
   */
  replace(held: OrganizationDeletion, next: OrganizationDeletion): Promise<boolean>;

  /**
   * Lists up to `limit` organizations deleted for good whose erasure has not finished and whose
   * next attempt is due, the longest due first. Needs a system transaction: it spans organizations.
   */
  listDueErasures(limit: number): Promise<readonly string[]>;

  /**
   * Records that the pending-deletion export of the reconciliation identified by `scanStartedAt`
   * listed these organizations, whose rows `lock` created. Needs a system transaction.
   */
  markListed(organizationIds: readonly string[], scanStartedAt: Date): Promise<void>;

  /**
   * Lists up to `limit` organizations whose runs are stopped, without tombstone nor terminal fence,
   * that the pending-deletion export of the reconciliation identified by `scanStartedAt` did not
   * list, by ascending organization after `after` (`null` for the first). Needs a system
   * transaction: it spans organizations.
   */
  listOpenStops(
    scanStartedAt: Date,
    after: string | null,
    limit: number,
  ): Promise<readonly string[]>;
  // #endregion
}
