import { describe, expect, it, vi } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { DeletedOrganizationPage } from '../../../../models/recovery/deleted-organization-page.model.js';
import type { DeletedOrganizationsSource } from '../../../../ports/outbound/organizations/recovery/deleted-organizations-source.port.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { RecoverDeletedOrganizations } from './recover-deleted-organizations.use-case.js';

const studioPivot = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
const deletedAt = new Date('2026-11-20T03:00:00.000Z');

function source(pages: Readonly<Record<string, DeletedOrganizationPage>>) {
  const page = vi.fn((cursor: string | null): Promise<DeletedOrganizationPage> => {
    const found = pages[cursor ?? 'first'];
    if (found === undefined) return Promise.reject(new Error(`No page ${String(cursor)}.`));
    return Promise.resolve(found);
  });
  const adapter: DeletedOrganizationsSource = { page };
  return { adapter, page };
}

describe('RecoverDeletedOrganizations', () => {
  it('records each tombstone with its erasure and stores the cursor of each page that has a next one', async () => {
    const memory = deletionMemory();
    const { adapter, page } = source({
      first: { items: [{ organizationId: studioPivot, deletedAt }], nextCursor: 'c1' },
      c1: { items: [{ organizationId: atelierNord, deletedAt }], nextCursor: null },
    });

    await expect(new RecoverDeletedOrganizations(memory.work, adapter).execute()).resolves.toEqual({
      pages: 2,
      recorded: 2,
    });
    expect(page.mock.calls).toEqual([[null], ['c1']]);
    expect(memory.states.get(studioPivot)).toMatchObject({ deletedAt, erasedAt: null });
    expect(memory.states.get(atelierNord)).toMatchObject({ deletedAt, erasedAt: null });
    expect([...memory.erasures].sort()).toEqual([studioPivot, atelierNord].sort());
    expect(memory.cursor).toBe('c1');
    expect(memory.transactions).toEqual(['system-read', 'system', 'system']);
  });

  it('reads the last page again from the stored cursor and records nothing twice', async () => {
    const memory = deletionMemory();
    memory.cursor = 'c1';
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(6, deletedAt);
    memory.states.set(atelierNord, deleted.finishErasure(deletedAt).snapshot);
    const { adapter, page } = source({
      c1: { items: [{ organizationId: atelierNord, deletedAt }], nextCursor: null },
    });

    await expect(new RecoverDeletedOrganizations(memory.work, adapter).execute()).resolves.toEqual({
      pages: 1,
      recorded: 0,
    });
    expect(page.mock.calls).toEqual([['c1']]);
    expect(memory.states.get(atelierNord)?.appliedSequence).toBe(6);
    expect(memory.erasures.size).toBe(0);
  });

  it('enqueues the erasure again for a tombstone whose erasure is unfinished', async () => {
    const memory = deletionMemory();
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(6, deletedAt);
    memory.states.set(atelierNord, deleted.snapshot);
    const { adapter } = source({
      first: { items: [{ organizationId: atelierNord, deletedAt }], nextCursor: null },
    });

    await new RecoverDeletedOrganizations(memory.work, adapter).execute();

    expect([...memory.erasures]).toEqual([atelierNord]);
  });

  it('stops after twenty pages and reads no page once its signal aborted', async () => {
    const memory = deletionMemory();
    const page = vi.fn((cursor: string | null): Promise<DeletedOrganizationPage> =>
      Promise.resolve({ items: [], nextCursor: `${cursor ?? ''}x` }),
    );
    const recover = new RecoverDeletedOrganizations(memory.work, { page });

    await expect(recover.execute()).resolves.toEqual({ pages: 20, recorded: 0 });
    page.mockClear();
    await expect(recover.execute(AbortSignal.abort())).rejects.toThrow();
    expect(page).not.toHaveBeenCalled();
  });
});
