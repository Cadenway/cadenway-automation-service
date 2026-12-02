import { runWithOrganizationContext } from '@cadenway/nest-common';
import type { Job, JobWorkerRegistry } from '@cadenway/nest-jobs/runtime';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';

import type { EraseOrganization } from '../../../../application/use-cases/commands/erasure/erase-organization/erase-organization.use-case.js';

/**
 * Class EraseOrganizationHandler
 *
 * @description
 * The worker of `automation.erase-organization`: runs `EraseOrganization` in the organization of
 * its job envelope, as the system actor `automation-service`, so every batch is a tenant transaction
 * of it (the runtime of this service restores no context by itself). A job without organization is a defect and fails.
 * The worker is registered whatever `AUTOMATION_ORGANIZATION_DELETION_ENABLED` says: a job exists
 * only once a tombstone was recorded, and turning the switch off must not strand a started erasure.
 * A failed attempt is retried on the settings of `src/config/job-queues.ts` and resumes from what is
 * left; a job given up becomes a dead letter of `automation.erase-organization.dead-letter`.
 */
export class EraseOrganizationHandler implements OnApplicationBootstrap {
  // #region Properties
  /** Reports counts and ids only. */
  private readonly logger: Logger = new Logger(EraseOrganizationHandler.name);
  // #endregion

  // #region Constructor
  /** Binds the queue and the erasure. */
  public constructor(
    private readonly workers: Pick<JobWorkerRegistry, 'work'>,
    private readonly erase: Pick<EraseOrganization, 'execute'>,
    private readonly queue: string,
  ) {}
  // #endregion

  // #region Methods
  /** Starts consuming the queue. */
  public async onApplicationBootstrap(): Promise<void> {
    await this.workers.work(this.queue, (job: Job) => this.handle(job));
  }

  /** Erases the organization of the job. */
  public async handle(job: Job): Promise<void> {
    if (job.organizationId === null) throw new Error('An erasure job needs an organization.');
    const organizationId: string = job.organizationId.toLowerCase();
    const output = await runWithOrganizationContext(
      {
        organizationId,
        actor: { type: 'system', id: 'automation-service' },
        role: null,
        scopes: [],
      },
      () => this.erase.execute({ organizationId, signal: job.signal }),
    );
    if (output.outcome === 'not-deleted') {
      this.logger.warn({ jobId: job.id, organizationId }, 'Erasure skipped without a tombstone');
      return;
    }
    this.logger.log(
      { jobId: job.id, organizationId, batches: output.batches, rows: output.rows },
      'Organization data erased',
    );
  }
  // #endregion
}
