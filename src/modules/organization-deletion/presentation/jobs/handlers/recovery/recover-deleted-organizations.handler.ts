import type { Job, JobScheduler, JobWorkerRegistry } from '@cadenway/nest-jobs/runtime';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';

import type { ResumeOrganizationErasures } from '../../../../application/use-cases/commands/erasure/resume-organization-erasures/resume-organization-erasures.use-case.js';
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
 *
 * Each run first resumes the due erasures (`ResumeOrganizationErasures`), then reads the export: a
 * failure of the one never keeps the other from running, and an export that stays unavailable never
 * holds up the erasures already recorded.
 */
export class RecoverDeletedOrganizationsHandler implements OnApplicationBootstrap {
  // #region Properties
  /** Reports counts only. */
  private readonly logger: Logger = new Logger(RecoverDeletedOrganizationsHandler.name);
  // #endregion

  // #region Constructor
  /** Binds the queue, its schedule, the resumption of the erasures, the recovery and the switch. */
  public constructor(
    private readonly workers: Pick<JobWorkerRegistry, 'work'>,
    private readonly scheduler: Pick<JobScheduler, 'schedule' | 'unschedule'>,
    private readonly resume: Pick<ResumeOrganizationErasures, 'execute'>,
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

  /** Resumes the due erasures, then runs the recovery, for a system job, when enabled. */
  public async handle(job: Job): Promise<void> {
    if (job.organizationId !== null) throw new Error('The recovery requires a system job.');
    if (!this.enabled) return;
    try {
      const { resumed } = await this.resume.execute();
      if (resumed > 0) this.logger.log({ jobId: job.id, resumed }, 'Organization erasures resumed');
    } catch (error: unknown) {
      this.logger.warn({ jobId: job.id, err: error }, 'The resumption of the erasures failed');
    }
    job.signal.throwIfAborted();
    const output = await this.recover.execute(job.signal);
    if (output.recorded > 0 || output.released > 0) {
      this.logger.log(
        {
          jobId: job.id,
          pages: output.pages,
          recorded: output.recorded,
          released: output.released,
        },
        'Missed organization deletions recorded',
      );
    }
  }
  // #endregion
}
