import { DomainError } from './domain.error.js';

/** A refused deletion transition or stored state of an organization. */
export class OrganizationDeletionError extends DomainError {
  // #region Constructor
  /** Names the broken rule. */
  public constructor(public readonly reason: 'invalid-sequence' | 'invalid-state' | 'not-deleted') {
    super(`The organization deletion refused the operation (${reason}).`);
  }
  // #endregion
}
