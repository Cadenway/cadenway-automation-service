import { Module } from '@nestjs/common';

import { organizationDeletionHandlers } from './composition/providers/adapters/deletion/organization-deletion-handlers.provider.js';
import { organizationDeletionUnitOfWorkProvider } from './composition/providers/adapters/deletion/organization-deletion-unit-of-work.provider.js';
import { organizationServiceSourcesProvider } from './composition/providers/adapters/deletion/organization-service-sources.provider.js';
import { organizationDeletionUseCases } from './composition/providers/use-cases/deletion/organization-deletion-use-cases.provider.js';
import { AreOrganizationRunsStopped } from './public/deletion/are-organization-runs-stopped.js';

/**
 * Follows the deletion of organizations by organization-service: the consumers of the three
 * deletion events (behind `AUTOMATION_ORGANIZATION_DELETION_ENABLED`), the deletion state they keep
 * by `deletionSequence` with the tombstone, the erasure worker, the recovery of missed deletions and
 * the reconciliation of the stops.
 * It exports `AreOrganizationRunsStopped`, the runs state the automations module reads before
 * admitting, fanning out or claiming an execution.
 */
@Module({
  providers: [
    organizationDeletionUnitOfWorkProvider,
    organizationServiceSourcesProvider,
    ...organizationDeletionUseCases,
    ...organizationDeletionHandlers,
  ],
  exports: [AreOrganizationRunsStopped],
})
export class OrganizationDeletionModule {}
