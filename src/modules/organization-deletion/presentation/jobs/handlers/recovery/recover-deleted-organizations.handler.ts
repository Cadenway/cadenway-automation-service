import type { Job, JobScheduler, JobWorkerRegistry } from '@cadenway/nest-jobs/runtime';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';

import type { RecoverDeletedOrganizations } from '../../../../application/use-cases/commands/recovery/recover-deleted-organizations/recover-deleted-organizations.use-case.js';

/**
 * Constant SCHEDULE_KEY
 *
 * @description
 * Key of the stored schedule of the recovery.
 *
 * @type {string}
 */
const SCHEDULE_KEY: string = 'every-ten-minutes';

/**
 * Class RecoverDeletedOrganizationsHandler
 *
 * @description
 * The schedule and the worker of `automation.recover-deleted-organizations`, a system job without
 * organization. While `AUTOMATION_ORGANIZATION_DELETION_ENABLED` is on, every replica stores the
 * same schedule, every ten minutes in UTC, so the first run follows the start within ten minutes
 * and the next ones catch a deletion whose event was missed; while it is off, the stored schedule is
 * removed and a job still queued does nothing. The worker is registered in both cases.
 */
export class RecoverDeletedOrganizationsHandler implements OnApplicationBootstrap {
  // #region Properties
  /** Reports counts only. */
  private readonly logger: Logger = new Logger(RecoverDeletedOrganizationsHandler.name);
  // #endregion

  // #region Constructor
  /** Binds the queue, its schedule, the recovery and the switch. */
  public constructor(
    private readonly workers: Pick<JobWorkerRegistry, 'work'>,
    private readonly scheduler: Pick<JobScheduler, 'schedule' | 'unschedule'>,
    private readonly recover: Pick<RecoverDeletedOrganizations, 'execute'>,
    private readonly queue: string,
    private readonly enabled: boolean,
  ) {}
  // #endregion

  // #region Methods
  /** Stores or removes the schedule, then starts consuming the queue. */
  public async onApplicationBootstrap(): Promise<void> {
    if (this.enabled) {
      await this.scheduler.schedule(this.queue, '*/10 * * * *', {
        key: SCHEDULE_KEY,
        timeZone: 'UTC',
      });
    } else {
      await this.scheduler.unschedule(this.queue, { key: SCHEDULE_KEY });
    }
    await this.workers.work(this.queue, (job: Job) => this.handle(job));
  }

  /** Runs the recovery for a system job, when enabled. */
  public async handle(job: Job): Promise<void> {
    if (job.organizationId !== null) throw new Error('The recovery requires a system job.');
    if (!this.enabled) return;
    const output = await this.recover.execute(job.signal);
    if (output.recorded > 0) {
      this.logger.log(
        { jobId: job.id, pages: output.pages, recorded: output.recorded },
        'Missed organization deletions recorded',
      );
    }
  }
  // #endregion
}
