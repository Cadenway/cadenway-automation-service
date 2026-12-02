import { CONFIG, InternalTokenSigner } from '@cadenway/nest-common';
import type { FactoryProvider } from '@nestjs/common';

import type { AppConfig } from '../../../../../../config/app-config.js';
import type { DeletedOrganizationsSource } from '../../../../application/ports/outbound/organizations/recovery/deleted-organizations-source.port.js';
import type { OrganizationDeletionStatesSource } from '../../../../application/ports/outbound/organizations/recovery/organization-deletion-states-source.port.js';
import { OrganizationDeletedOrganizations } from '../../../../infrastructure/adapters/organization-service/organization-deleted-organizations.adapter.js';
import { OrganizationServiceDeletionStates } from '../../../../infrastructure/adapters/organization-service/organization-deletion-states.adapter.js';
import { ORGANIZATION_SERVICE_SOURCES } from '../../../tokens/deletion/organization-service-sources.token.js';

/** The reads of organization-service the recovery and the reconciliation of the stops use. */
export interface OrganizationServiceSources {
  // #region Properties
  /** The tombstone export. */
  readonly deleted: DeletedOrganizationsSource;

  /** The pending-deletion export and the deletion-state lookup. */
  readonly states: OrganizationDeletionStatesSource;
  // #endregion
}

/**
 * Constant disabledSources
 *
 * @description
 * The sources bound while the organization deletion is off: never read, since nothing runs.
 *
 * @type {OrganizationServiceSources}
 */
const disabledSources: OrganizationServiceSources = {
  deleted: { page: () => Promise.reject(new Error('The organization deletion is disabled.')) },
  states: {
    pendingPage: () => Promise.reject(new Error('The organization deletion is disabled.')),
    lookup: () => Promise.reject(new Error('The organization deletion is disabled.')),
  },
};

/**
 * Binds the reads of organization-service to its origin and to one internal token signer of
 * automation-service, while `AUTOMATION_ORGANIZATION_DELETION_ENABLED` is on; enabling it requires
 * `ORGANIZATION_SERVICE_URL` and `INTERNAL_TOKEN_PRIVATE_JWK`.
 */
export const organizationServiceSourcesProvider: FactoryProvider<OrganizationServiceSources> = {
  provide: ORGANIZATION_SERVICE_SOURCES,
  inject: [CONFIG],
  useFactory: async (config: AppConfig): Promise<OrganizationServiceSources> => {
    if (!config.AUTOMATION_ORGANIZATION_DELETION_ENABLED) return disabledSources;
    const { ORGANIZATION_SERVICE_URL: origin, INTERNAL_TOKEN_PRIVATE_JWK: privateJwk } = config;
    if (origin === undefined || privateJwk === undefined) {
      throw new Error('The organization deletion requires the Organization origin and signer.');
    }
    const signer = await InternalTokenSigner.create({
      issuer: config.INTERNAL_TOKEN_ISSUER,
      privateJwk,
    });
    return {
      deleted: new OrganizationDeletedOrganizations({ origin, signer }),
      states: new OrganizationServiceDeletionStates({ origin, signer }),
    };
  },
};
