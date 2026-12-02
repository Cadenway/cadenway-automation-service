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
   * Lists up to `limit` organizations deleted for good whose erasure has not finished and whose
   * next attempt is due, the longest due first. Needs a system transaction: it spans organizations.
   */
  listDueErasures(limit: number): Promise<readonly string[]>;

  /**
   * Lists up to `limit` organizations whose runs a scheduling stopped, without tombstone, whose
   * `deleteAt` is at or before `before`. Needs a system transaction: it spans organizations.
   */
  listReleasableStops(before: Date, limit: number): Promise<readonly string[]>;
  // #endregion
}
