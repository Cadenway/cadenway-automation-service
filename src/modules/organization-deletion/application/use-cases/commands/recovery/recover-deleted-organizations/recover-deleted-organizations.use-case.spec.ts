import { describe, expect, it, vi } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { DeletedOrganizationPage } from '../../../../models/recovery/deleted-organization-page.model.js';
import type { DeletedOrganizationsRead } from '../../../../models/recovery/deleted-organizations-read.model.js';
import type { DeletedOrganizationsSource } from '../../../../ports/outbound/organizations/recovery/deleted-organizations-source.port.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { RecoverDeletedOrganizations } from './recover-deleted-organizations.use-case.js';

const studioPivot = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
const deletedAt = new Date('2026-11-20T03:00:00.000Z');
const now = new Date('2026-12-02T10:00:00.000Z');
const hourAgo = new Date('2026-12-02T09:00:00.000Z');
const twoDaysAgo = new Date('2026-11-30T10:00:00.000Z');

function source(pages: Readonly<Record<string, DeletedOrganizationPage | 'rejected'>>) {
  const page = vi.fn((cursor: string | null): Promise<DeletedOrganizationsRead> => {
    const found = pages[cursor ?? 'first'];
    if (found === 'rejected') return Promise.resolve({ outcome: 'cursor-rejected' });
    if (found === undefined) return Promise.reject(new Error(`No page ${String(cursor)}.`));
    return Promise.resolve({ outcome: 'page', page: found });
  });
  const adapter: DeletedOrganizationsSource = { page };
  return { adapter, page };
}

describe('RecoverDeletedOrganizations', () => {
  it('runs a first full scan, records each tombstone and stores the position of each page', async () => {
    const memory = deletionMemory();
    const { adapter, page } = source({
      first: { items: [{ organizationId: studioPivot, deletedAt }], nextCursor: 'c1' },
      c1: { items: [{ organizationId: atelierNord, deletedAt }], nextCursor: null },
    });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).resolves.toEqual({ pages: 2, recorded: 2 });
    expect(page.mock.calls).toEqual([[null], ['c1']]);
    expect(memory.states.get(studioPivot)).toMatchObject({ deletedAt, erasedAt: null });
    expect(memory.states.get(atelierNord)).toMatchObject({ deletedAt, erasureAttempts: 1 });
    expect(memory.erasures).toEqual([`${studioPivot}:1`, `${atelierNord}:1`]);
    expect(memory.position).toEqual({
      cursor: 'c1',
      fullScanStartedAt: null,
      lastFullScanAt: now,
      reconciliationDue: true,
    });
    expect(memory.transactions).toEqual(['system-read', 'system', 'system']);
  });

  it('goes on from the stored cursor between full scans and records nothing twice', async () => {
    const memory = deletionMemory();
    memory.position = {
      cursor: 'c1',
      fullScanStartedAt: null,
      lastFullScanAt: hourAgo,
      reconciliationDue: false,
    };
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(6, deletedAt);
    memory.states.set(atelierNord, deleted.finishErasure(deletedAt).snapshot);
    const { adapter, page } = source({
      c1: { items: [{ organizationId: atelierNord, deletedAt }], nextCursor: null },
    });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).resolves.toEqual({ pages: 1, recorded: 0 });
    expect(page.mock.calls).toEqual([['c1']]);
    expect(memory.states.get(atelierNord)?.appliedSequence).toBe(6);
    expect(memory.erasures).toEqual([]);
    expect(memory.position).toEqual({
      cursor: 'c1',
      fullScanStartedAt: null,
      lastFullScanAt: hourAgo,
      reconciliationDue: false,
    });
  });

  it('starts a daily full scan from the first page, which finds a tombstone behind the cursor', async () => {
    const memory = deletionMemory();
    memory.position = {
      cursor: 'c9',
      fullScanStartedAt: null,
      lastFullScanAt: twoDaysAgo,
      reconciliationDue: false,
    };
    const { adapter, page } = source({
      first: { items: [{ organizationId: studioPivot, deletedAt }], nextCursor: null },
    });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).resolves.toEqual({ pages: 1, recorded: 1 });
    expect(page.mock.calls).toEqual([[null]]);
    expect(memory.position).toEqual({
      cursor: null,
      fullScanStartedAt: null,
      lastFullScanAt: now,
      reconciliationDue: true,
    });
  });

  it('resumes a full scan spread over several runs and finishes it at the end of the export', async () => {
    const memory = deletionMemory();
    memory.position = {
      cursor: 'c5',
      fullScanStartedAt: hourAgo,
      lastFullScanAt: twoDaysAgo,
      reconciliationDue: false,
    };
    const { adapter, page } = source({
      c5: { items: [], nextCursor: 'c6' },
      c6: { items: [], nextCursor: null },
    });

    await new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute();

    expect(page.mock.calls).toEqual([['c5'], ['c6']]);
    expect(memory.position).toEqual({
      cursor: 'c6',
      fullScanStartedAt: null,
      lastFullScanAt: hourAgo,
      reconciliationDue: true,
    });
  });

  it('starts a full scan from the first page when organization-service refuses the cursor', async () => {
    const memory = deletionMemory();
    memory.position = {
      cursor: 'stale',
      fullScanStartedAt: null,
      lastFullScanAt: hourAgo,
      reconciliationDue: false,
    };
    const { adapter, page } = source({
      stale: 'rejected',
      first: { items: [{ organizationId: studioPivot, deletedAt }], nextCursor: null },
    });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).resolves.toEqual({ pages: 1, recorded: 1 });
    expect(page.mock.calls).toEqual([['stale'], [null]]);
    expect(memory.position).toEqual({
      cursor: null,
      fullScanStartedAt: null,
      lastFullScanAt: now,
      reconciliationDue: true,
    });
  });

  it('fails when the first page itself is refused, and on any other failure', async () => {
    const memory = deletionMemory();
    const { adapter } = source({ first: 'rejected' });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).rejects.toThrow('refused its first page');
    await expect(
      new RecoverDeletedOrganizations(memory.work, source({}).adapter, () => now).execute(),
    ).rejects.toThrow('No page');
    expect(memory.position).toBeNull();
  });

  it('keeps a reconciliation of the stops due until it completes, across runs between full scans', async () => {
    const memory = deletionMemory();
    memory.position = {
      cursor: 'c1',
      fullScanStartedAt: null,
      lastFullScanAt: hourAgo,
      reconciliationDue: true,
    };
    const { adapter } = source({ c1: { items: [], nextCursor: null } });

    await new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute();

    expect(memory.position).toMatchObject({ cursor: 'c1', reconciliationDue: true });
  });

  it('stops after twenty pages and reads no page once its signal aborted', async () => {
    const memory = deletionMemory();
    const page = vi.fn((cursor: string | null): Promise<DeletedOrganizationsRead> =>
      Promise.resolve({
        outcome: 'page',
        page: { items: [], nextCursor: `${cursor ?? ''}x` },
      }),
    );
    const recover = new RecoverDeletedOrganizations(memory.work, { page }, () => now);

    await expect(recover.execute()).resolves.toEqual({ pages: 20, recorded: 0 });
    page.mockClear();
    await expect(recover.execute(AbortSignal.abort())).rejects.toThrow();
    expect(page).not.toHaveBeenCalled();
  });
});
