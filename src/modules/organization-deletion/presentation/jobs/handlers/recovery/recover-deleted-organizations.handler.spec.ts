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
  const handler = new RecoverDeletedOrganizationsHandler(
    { work },
    scheduler,
    { execute },
    'automation.recover',
    enabled,
  );
  return { handler, scheduler, work, execute };
}

describe('RecoverDeletedOrganizationsHandler', () => {
  it('schedules the recovery every ten minutes and runs it for a system job when enabled', async () => {
    const { handler, scheduler, work, execute } = fixture(true);

    await handler.onApplicationBootstrap();
    await handler.handle(job(null));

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

  it('removes the schedule and recovers nothing when disabled', async () => {
    const { handler, scheduler, work, execute } = fixture(false);

    await handler.onApplicationBootstrap();
    await handler.handle(job(null));

    expect(scheduler.unschedule).toHaveBeenCalledWith('automation.recover', {
      key: 'every-ten-minutes',
    });
    expect(work).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
  });
});
