import { CONFIG, InternalTokenSigner } from '@cadenway/nest-common';
import { TenantTransactionRunner } from '@cadenway/nest-common/database';
import type { FactoryProvider } from '@nestjs/common';

import type { AppConfig } from '../../../../../../config/app-config.js';
import {
  AUTOMATION_ERASE_ORGANIZATION_QUEUE,
  jobQueues,
} from '../../../../../../config/job-queues.js';
import type { DeletedOrganizationsSource } from '../../../../application/ports/outbound/organizations/recovery/deleted-organizations-source.port.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../application/ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import { ApplyOrganizationDeletionEvent } from '../../../../application/use-cases/commands/deletion/apply-organization-deletion-event/apply-organization-deletion-event.use-case.js';
import { ResumeOrganizationErasures } from '../../../../application/use-cases/commands/erasure/resume-organization-erasures/resume-organization-erasures.use-case.js';
import { EraseOrganization } from '../../../../application/use-cases/commands/erasure/erase-organization/erase-organization.use-case.js';
import { AreOrganizationRunsStopped } from '../../../../application/use-cases/queries/deletion/are-organization-runs-stopped/are-organization-runs-stopped.use-case.js';
import { RecoverDeletedOrganizations } from '../../../../application/use-cases/commands/recovery/recover-deleted-organizations/recover-deleted-organizations.use-case.js';
import { OrganizationDeletedOrganizations } from '../../../../infrastructure/adapters/organization-service/organization-deleted-organizations.adapter.js';
import type { ErasedQueue } from '../../../../infrastructure/persistence/drizzle/repositories/erasure/sql-organization-data-eraser.repository.js';
import { SqlOrganizationDataEraser } from '../../../../infrastructure/persistence/drizzle/repositories/erasure/sql-organization-data-eraser.repository.js';
import { ORGANIZATION_DELETION_UNIT_OF_WORK } from '../../../tokens/deletion/organization-deletion-unit-of-work.token.js';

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

/** The source bound while the organization deletion is off: never read, since nothing runs. */
const disabledSource: DeletedOrganizationsSource = {
  page: () => Promise.reject(new Error('The organization deletion is disabled.')),
};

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
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK, CONFIG],
    useFactory: async (
      work: OrganizationDeletionUnitOfWork,
      config: AppConfig,
    ): Promise<RecoverDeletedOrganizations> => {
      if (!config.AUTOMATION_ORGANIZATION_DELETION_ENABLED) {
        return new RecoverDeletedOrganizations(work, disabledSource, () => new Date());
      }
      const { ORGANIZATION_SERVICE_URL: origin, INTERNAL_TOKEN_PRIVATE_JWK: privateJwk } = config;
      if (origin === undefined || privateJwk === undefined) {
        throw new Error('The organization deletion requires the Organization origin and signer.');
      }
      const signer = await InternalTokenSigner.create({
        issuer: config.INTERNAL_TOKEN_ISSUER,
        privateJwk,
      });
      return new RecoverDeletedOrganizations(
        work,
        new OrganizationDeletedOrganizations({ origin, signer }),
        () => new Date(),
      );
    },
  },
];
