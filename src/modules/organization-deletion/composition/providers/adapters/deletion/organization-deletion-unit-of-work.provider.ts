import { SystemTransactionRunner, TenantTransactionRunner } from '@cadenway/nest-common/database';
import type { TransactionScope } from '@cadenway/nest-common/database';
import { JobProducer } from '@cadenway/nest-jobs/runtime';
import type { FactoryProvider } from '@nestjs/common';

import { AUTOMATION_ERASE_ORGANIZATION_QUEUE } from '../../../../../../config/job-queues.js';
import type { OrganizationDeletionStore } from '../../../../application/models/transactions/organization-deletion-store.model.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../application/ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import { JobsOrganizationErasureQueue } from '../../../../infrastructure/jobs/pg-boss/erasure/jobs-organization-erasure-queue.adapter.js';
import { DrizzleOrganizationDeletionRepository } from '../../../../infrastructure/persistence/drizzle/repositories/deletion/drizzle-organization-deletion.repository.js';
import { DrizzleDeletionRecoveryCursor } from '../../../../infrastructure/persistence/drizzle/repositories/recovery/drizzle-deletion-recovery-cursor.repository.js';
import { ORGANIZATION_DELETION_UNIT_OF_WORK } from '../../../tokens/deletion/organization-deletion-unit-of-work.token.js';

/**
 * Binds the deletion state to the tenant runner (joined by the event, admission and claim
 * transactions) and to the system runner (the recovery), each store bound to the one transaction it
 * runs in, the erasure jobs included.
 */
export const organizationDeletionUnitOfWorkProvider: FactoryProvider<OrganizationDeletionUnitOfWork> =
  {
    provide: ORGANIZATION_DELETION_UNIT_OF_WORK,
    inject: [TenantTransactionRunner, SystemTransactionRunner, JobProducer],
    useFactory: (
      tenant: TenantTransactionRunner,
      system: SystemTransactionRunner,
      jobs: JobProducer,
    ): OrganizationDeletionUnitOfWork => {
      const store = (transaction: TransactionScope): OrganizationDeletionStore => ({
        deletions: new DrizzleOrganizationDeletionRepository(transaction.db),
        erasures: new JobsOrganizationErasureQueue(
          transaction,
          jobs,
          AUTOMATION_ERASE_ORGANIZATION_QUEUE.name,
        ),
        recovery: new DrizzleDeletionRecoveryCursor(transaction.db),
      });
      return {
        inTenant: <T>(work: (deletionStore: OrganizationDeletionStore) => Promise<T>): Promise<T> =>
          tenant.run((transaction: TransactionScope) => work(store(transaction))),
        inSystem: <T>(
          work: (deletionStore: OrganizationDeletionStore) => Promise<T>,
          readOnly: boolean,
        ): Promise<T> =>
          system.run(
            (transaction: TransactionScope) => work(store(transaction)),
            readOnly ? { readOnly } : {},
          ),
      };
    },
  };
