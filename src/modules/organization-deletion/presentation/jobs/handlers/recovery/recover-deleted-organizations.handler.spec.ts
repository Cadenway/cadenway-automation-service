import type { Job } from '@cadenway/nest-jobs/runtime';
import { describe, expect, it, vi } from 'vitest';

import { RecoverDeletedOrganizationsHandler } from './recover-deleted-organizations.handler.js';

function job(organizationId: string | null): Job {
  return {
    id: 'job-1',
    organizationId,
    payload: null,
    signal: new AbortController().signal,
  } as unknown as Job;
}

function fixture(enabled: boolean) {
  const scheduler = {
    schedule: vi.fn().mockResolvedValue(undefined),
    unschedule: vi.fn().mockResolvedValue(undefined),
  };
  const work = vi.fn().mockResolvedValue(undefined);
  const execute = vi.fn().mockResolvedValue({ pages: 1, recorded: 1 });
  const resume = vi.fn().mockResolvedValue({ resumed: 2 });
  const handler = new RecoverDeletedOrganizationsHandler(
    { work },
    scheduler,
    { execute: resume },
    { execute },
    'automation.recover',
    enabled,
  );
  return { handler, scheduler, work, execute, resume };
}

describe('RecoverDeletedOrganizationsHandler', () => {
  it('schedules the recovery every ten minutes and runs it for a system job when enabled', async () => {
    const { handler, scheduler, work, execute, resume } = fixture(true);

    await handler.onApplicationBootstrap();
    await handler.handle(job(null));
    expect(resume.mock.invocationCallOrder[0]).toBeLessThan(
      execute.mock.invocationCallOrder[0] ?? 0,
    );

    expect(scheduler.schedule).toHaveBeenCalledWith('automation.recover', '*/10 * * * *', {
      key: 'every-ten-minutes',
      timeZone: 'UTC',
    });
    expect(work).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
    await expect(handler.handle(job('019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b2f'))).rejects.toThrow(
      'system job',
    );
  });

  it('reads the export even when the resumption of the erasures fails', async () => {
    const { handler, execute, resume } = fixture(true);
    resume.mockRejectedValueOnce(new Error('lock timeout'));

    await handler.handle(job(null));

    expect(resume).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
  });

  it('removes the schedule and recovers nothing when disabled', async () => {
    const { handler, scheduler, work, execute, resume } = fixture(false);

    await handler.onApplicationBootstrap();
    await handler.handle(job(null));

    expect(scheduler.unschedule).toHaveBeenCalledWith('automation.recover', {
      key: 'every-ten-minutes',
    });
    expect(work).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });
});
