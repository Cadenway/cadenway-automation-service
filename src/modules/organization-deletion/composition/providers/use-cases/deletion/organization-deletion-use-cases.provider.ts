import { TenantTransactionRunner } from '@cadenway/nest-common/database';
import type { FactoryProvider } from '@nestjs/common';

import {
  AUTOMATION_ERASE_ORGANIZATION_QUEUE,
  jobQueues,
} from '../../../../../../config/job-queues.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../application/ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import { ApplyOrganizationDeletionEvent } from '../../../../application/use-cases/commands/deletion/apply-organization-deletion-event/apply-organization-deletion-event.use-case.js';
import { ResumeOrganizationErasures } from '../../../../application/use-cases/commands/erasure/resume-organization-erasures/resume-organization-erasures.use-case.js';
import { EraseOrganization } from '../../../../application/use-cases/commands/erasure/erase-organization/erase-organization.use-case.js';
import { AreOrganizationRunsStopped } from '../../../../application/use-cases/queries/deletion/are-organization-runs-stopped/are-organization-runs-stopped.use-case.js';
import { ReconcileOrganizationDeletionStops } from '../../../../application/use-cases/commands/recovery/reconcile-organization-deletion-stops/reconcile-organization-deletion-stops.use-case.js';
import { RecoverDeletedOrganizations } from '../../../../application/use-cases/commands/recovery/recover-deleted-organizations/recover-deleted-organizations.use-case.js';
import type { ErasedQueue } from '../../../../infrastructure/persistence/drizzle/repositories/erasure/sql-organization-data-eraser.repository.js';
import { SqlOrganizationDataEraser } from '../../../../infrastructure/persistence/drizzle/repositories/erasure/sql-organization-data-eraser.repository.js';
import { ORGANIZATION_DELETION_UNIT_OF_WORK } from '../../../tokens/deletion/organization-deletion-unit-of-work.token.js';
import { ORGANIZATION_SERVICE_SOURCES } from '../../../tokens/deletion/organization-service-sources.token.js';
import type { OrganizationServiceSources } from '../../adapters/deletion/organization-service-sources.provider.js';

/**
 * The queues whose jobs of a deleted organization the erasure removes: every declared queue but
 * the erasure's own, grouped by organization when the queue limits its concurrency per organization,
 * with their dead-letter queues, found by the organization of the job envelope.
 */
const erasedQueues: readonly ErasedQueue[] = jobQueues
  .filter((queue) => queue.name !== AUTOMATION_ERASE_ORGANIZATION_QUEUE.name)
  .flatMap((queue): ErasedQueue[] => [
    { name: queue.name, grouped: 'organizationConcurrency' in queue },
    { name: `${queue.name}.dead-letter`, grouped: false },
  ]);

/** Instantiates the use cases of the organization deletion on their ports. */
export const organizationDeletionUseCases: readonly FactoryProvider[] = [
  {
    provide: AreOrganizationRunsStopped,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK],
    useFactory: (work: OrganizationDeletionUnitOfWork): AreOrganizationRunsStopped =>
      new AreOrganizationRunsStopped(work),
  },
  {
    provide: ApplyOrganizationDeletionEvent,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK],
    useFactory: (work: OrganizationDeletionUnitOfWork): ApplyOrganizationDeletionEvent =>
      new ApplyOrganizationDeletionEvent(work, () => new Date()),
  },
  {
    provide: ResumeOrganizationErasures,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK],
    useFactory: (work: OrganizationDeletionUnitOfWork): ResumeOrganizationErasures =>
      new ResumeOrganizationErasures(work, () => new Date()),
  },
  {
    provide: EraseOrganization,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK, TenantTransactionRunner],
    useFactory: (
      work: OrganizationDeletionUnitOfWork,
      tenant: TenantTransactionRunner,
    ): EraseOrganization =>
      new EraseOrganization(
        work,
        new SqlOrganizationDataEraser(tenant, erasedQueues),
        () => new Date(),
      ),
  },
  {
    provide: RecoverDeletedOrganizations,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK, ORGANIZATION_SERVICE_SOURCES],
    useFactory: (
      work: OrganizationDeletionUnitOfWork,
      sources: OrganizationServiceSources,
    ): RecoverDeletedOrganizations =>
      new RecoverDeletedOrganizations(work, sources.deleted, () => new Date()),
  },
  {
    provide: ReconcileOrganizationDeletionStops,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK, ORGANIZATION_SERVICE_SOURCES],
    useFactory: (
      work: OrganizationDeletionUnitOfWork,
      sources: OrganizationServiceSources,
    ): ReconcileOrganizationDeletionStops =>
      new ReconcileOrganizationDeletionStops(work, sources.states),
  },
];
