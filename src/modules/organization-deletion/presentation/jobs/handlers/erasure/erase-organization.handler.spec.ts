import { getOrganizationContext } from '@cadenway/nest-common';
import type { Job } from '@cadenway/nest-jobs/runtime';
import { describe, expect, it, vi } from 'vitest';

import { EraseOrganizationHandler } from './erase-organization.handler.js';

const atelierNord = '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b2f';

function job(organizationId: string | null): Job {
  return {
    id: 'job-1',
    organizationId,
    payload: {},
    signal: new AbortController().signal,
  } as unknown as Job;
}

describe('EraseOrganizationHandler', () => {
  it('registers its worker and erases the organization of the job in lower case', async () => {
    const work = vi.fn().mockResolvedValue(undefined);
    const seen: (string | null | undefined)[][] = [];
    let erased = true;
    const execute = vi.fn((input: { readonly organizationId: string }) => {
      seen.push([input.organizationId, getOrganizationContext()?.organizationId]);
      return Promise.resolve(
        erased
          ? { outcome: 'erased' as const, batches: 2, rows: 3 }
          : { outcome: 'not-deleted' as const },
      );
    });
    const handler = new EraseOrganizationHandler({ work }, { execute }, 'automation.erase');

    await handler.onApplicationBootstrap();
    await handler.handle(job(atelierNord.toUpperCase()));
    erased = false;
    await handler.handle(job(atelierNord));

    expect(work).toHaveBeenCalledWith('automation.erase', expect.any(Function));
    expect(seen).toEqual([
      [atelierNord, atelierNord],
      [atelierNord, atelierNord],
    ]);
  });

  it('fails a job without organization', async () => {
    const handler = new EraseOrganizationHandler(
      { work: vi.fn() },
      { execute: vi.fn() },
      'automation.erase',
    );

    await expect(handler.handle(job(null))).rejects.toThrow('needs an organization');
  });
});
