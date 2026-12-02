import type { TransactionScope } from '@cadenway/nest-common/database';
import type { JobEnqueueResult, JobProducer } from '@cadenway/nest-jobs/runtime';

import type { OrganizationErasureQueue } from '../../../../application/ports/outbound/jobs/erasure/organization-erasure-queue.port.js';

/**
 * `OrganizationErasureQueue` on the `automation.erase-organization` queue, bound to the transaction
 * of a unit of work, tenant or system: the job row is inserted through its connection with the
 * envelope of the organization, so the worker runs it in that organization, and it exists if and
 * only if the transaction commits. The occurrence key `erase:<attempt>`, scoped by the kit to the
 * queue and the organization, enqueues one job per erasure attempt while its row is kept, so a new
 * attempt is never swallowed by the kept row of a dead-lettered one. The payload is empty.
 */
export class JobsOrganizationErasureQueue implements OrganizationErasureQueue {
  // #region Constructor
  /** Binds the queue to a transaction. */
  public constructor(
    private readonly transaction: TransactionScope,
    private readonly jobs: JobProducer,
    private readonly queue: string,
  ) {}
  // #endregion

  // #region Methods
  /** Enqueues the erasure of the organization. */
  public async enqueue(organizationId: string, attempt: number): Promise<boolean> {
    const result: JobEnqueueResult = await this.jobs.enqueue(
      { client: this.transaction.client, organizationId },
      this.queue,
      {},
      { occurrenceKey: `erase:${String(attempt)}` },
    );
    return !result.duplicate;
  }
  // #endregion
}
