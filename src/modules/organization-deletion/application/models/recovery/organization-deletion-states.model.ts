import type { ObservedOrganizationDeletionState } from '../../../domain/value-objects/deletion/observed-organization-deletion-state.value-object.js';

/**
 * The answer of `POST /internal/v1/organization-deletion-states/lookup` of organization-service:
 * the current deletion state of each requested organization it knows, and the requested ids that
 * never named an organization. Organization ids are in lower case.
 */
export interface OrganizationDeletionStates {
  // #region Properties
  /** One entry per known organization, read in one snapshot. */
  readonly items: readonly {
    readonly organizationId: string;
    readonly state: ObservedOrganizationDeletionState;
  }[];

  /** The requested ids that never named an organization. */
  readonly unknown: readonly string[];
  // #endregion
}
