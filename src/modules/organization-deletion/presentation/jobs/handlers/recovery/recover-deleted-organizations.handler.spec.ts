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
  const reconcile = vi.fn().mockResolvedValue({
    outcome: 'complete',
    scheduled: 1,
    released: 1,
    fenced: 0,
    unknown: ['019a5f42-4d8f-7a3c-8e5b-7f9a1b3c5d72'],
  });
  const handler = new RecoverDeletedOrganizationsHandler(
    { work },
    scheduler,
    { execute: resume },
    { execute },
    { execute: reconcile },
    'automation.recover',
    enabled,
  );
  return { handler, scheduler, work, execute, resume, reconcile };
}

describe('RecoverDeletedOrganizationsHandler', () => {
  it('schedules the recovery every ten minutes and runs it for a system job when enabled', async () => {
    const { handler, scheduler, work, execute, resume, reconcile } = fixture(true);

    await handler.onApplicationBootstrap();
    await handler.handle(job(null));
    expect(resume.mock.invocationCallOrder[0]).toBeLessThan(
      execute.mock.invocationCallOrder[0] ?? 0,
    );
    expect(execute.mock.invocationCallOrder[0]).toBeLessThan(
      reconcile.mock.invocationCallOrder[0] ?? 0,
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

  it('goes on with a reconciliation already due when the read of the tombstones fails, then fails', async () => {
    const { handler, execute, reconcile } = fixture(true);
    execute.mockRejectedValueOnce(new Error('The deleted organizations export is unavailable.'));

    await expect(handler.handle(job(null))).rejects.toThrow('unavailable');

    expect(reconcile).toHaveBeenCalledOnce();
    expect(execute.mock.invocationCallOrder[0]).toBeLessThan(
      reconcile.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('completes the job when the reconciliation is unavailable, leaving it due', async () => {
    const { handler, reconcile } = fixture(true);
    reconcile.mockResolvedValueOnce({
      outcome: 'unavailable',
      scheduled: 0,
      released: 0,
      fenced: 0,
      unknown: [],
    });

    await expect(handler.handle(job(null))).resolves.toBeUndefined();
  });

  it('removes the schedule and recovers nothing when disabled', async () => {
    const { handler, scheduler, work, execute, resume, reconcile } = fixture(false);

    await handler.onApplicationBootstrap();
    await handler.handle(job(null));

    expect(scheduler.unschedule).toHaveBeenCalledWith('automation.recover', {
      key: 'every-ten-minutes',
    });
    expect(work).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });
});
