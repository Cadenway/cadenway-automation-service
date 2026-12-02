import { describe, expect, it, vi } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { ObservedOrganizationDeletionState } from '../../../../../domain/value-objects/deletion/observed-organization-deletion-state.value-object.js';
import type { OrganizationDeletionStates } from '../../../../models/recovery/organization-deletion-states.model.js';
import type { PendingOrganizationDeletionPage } from '../../../../models/recovery/pending-organization-deletion-page.model.js';
import type { OrganizationDeletionStatesSource } from '../../../../ports/outbound/organizations/recovery/organization-deletion-states-source.port.js';
import type { DeletionMemory } from '../../../organization-deletion.fixture.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { ReconcileOrganizationDeletionStops } from './reconcile-organization-deletion-stops.use-case.js';

const studioPivot = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
const ateliersReunis = '019a5f41-3c7e-7f2b-9d4a-6e8f0a2b4c61';
const maisonClaire = '019a5f42-4d8f-7a3c-8e5b-7f9a1b3c5d72';
const deleteAt = new Date('2027-01-01T10:00:00.000Z');
const laterDeleteAt = new Date('2027-01-04T09:00:00.000Z');
/** The start of the full scan whose end made the reconciliation due. */
const scanStartedAt = new Date('2026-12-02T09:00:00.000Z');
/** The start of a newer full scan, finished by an overlapping run. */
const newerScan = new Date('2026-12-03T09:00:00.000Z');
const deletedAt = new Date('2026-11-20T03:00:00.000Z');

/** A memory whose last full scan made the reconciliation due, from the first page. */
function dueMemory(): DeletionMemory {
  const memory = deletionMemory();
  memory.reconciliation = { scanStartedAt, cursor: null, exported: false, confirmedAfter: null };
  return memory;
}

/** Stores a stop of the organization by a scheduling of `sequence`. */
function stop(memory: DeletionMemory, organizationId: string, sequence: number): void {
  const [, stopped] = OrganizationDeletion.initial(organizationId).schedule(sequence, deleteAt);
  memory.states.set(organizationId, stopped.snapshot);
}

/** A source over pages by cursor (`first` for the first) and lookup answers by organization. */
function source(
  pages: Readonly<Record<string, PendingOrganizationDeletionPage | 'unavailable'>>,
  answers: Readonly<Record<string, ObservedOrganizationDeletionState | 'unknown'>>,
) {
  const pendingPage = vi.fn((cursor: string | null): Promise<PendingOrganizationDeletionPage> => {
    const found = pages[cursor ?? 'first'];
    if (found === undefined || found === 'unavailable') {
      return Promise.reject(new Error('The organization deletion states are unavailable.'));
    }
    return Promise.resolve(found);
  });
  const lookup = vi.fn((organizationIds: readonly string[]): Promise<OrganizationDeletionStates> =>
    Promise.resolve({
      items: organizationIds.flatMap((organizationId: string) => {
        const state = answers[organizationId];
        return state === undefined || state === 'unknown' ? [] : [{ organizationId, state }];
      }),
      unknown: organizationIds.filter((id: string) => answers[id] === 'unknown'),
    }),
  );
  const adapter: OrganizationDeletionStatesSource = { pendingPage, lookup };
  return { adapter, pendingPage, lookup };
}

const emptyExport = { first: { items: [], nextCursor: null } } as const;

const nothing = { scheduled: 0, released: 0, fenced: 0, unknown: [] } as const;

describe('ReconcileOrganizationDeletionStops', () => {
  it('reads nothing while no full scan of the tombstones made a reconciliation due', async () => {
    const memory = deletionMemory();
    stop(memory, atelierNord, 1);
    const { adapter, pendingPage, lookup } = source(emptyExport, {});

    await expect(
      new ReconcileOrganizationDeletionStops(memory.work, adapter).execute(),
    ).resolves.toEqual({ outcome: 'not-due', ...nothing });
    expect(pendingPage).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('applies each listed scheduling newer than the applied one, page by page, then clears the reconciliation', async () => {
    const memory = dueMemory();
    stop(memory, studioPivot, 4);
    const { adapter, pendingPage, lookup } = source(
      {
        first: {
          items: [{ organizationId: atelierNord, deletionSequence: 3, deleteAt }],
          nextCursor: 'p2',
        },
        p2: {
          items: [{ organizationId: studioPivot, deletionSequence: 4, deleteAt: laterDeleteAt }],
          nextCursor: null,
        },
      },
      {},
    );

    await expect(
      new ReconcileOrganizationDeletionStops(memory.work, adapter).execute(),
    ).resolves.toEqual({ outcome: 'complete', ...nothing, scheduled: 1 });
    expect(pendingPage.mock.calls).toEqual([[null], ['p2']]);
    expect(memory.states.get(atelierNord)).toMatchObject({
      appliedSequence: 3,
      runsStopped: true,
      stopDeleteAt: deleteAt,
    });
    expect(memory.states.get(studioPivot)).toMatchObject({
      appliedSequence: 4,
      stopDeleteAt: deleteAt,
    });
    expect(lookup).not.toHaveBeenCalled();
    expect(memory.reconciliation).toBeNull();
    expect(memory.transactions).toEqual([
      'system-read',
      'system',
      'system',
      'system-read',
      'system',
    ]);
  });

  it('makes a late cancellation of an older deletion stale once its newer scheduling is reconciled', async () => {
    const memory = dueMemory();
    const { adapter } = source(
      {
        first: {
          items: [{ organizationId: atelierNord, deletionSequence: 3, deleteAt }],
          nextCursor: null,
        },
      },
      {},
    );

    await new ReconcileOrganizationDeletionStops(memory.work, adapter).execute();

    const held = OrganizationDeletion.restore(memory.states.get(atelierNord) ?? fail());
    expect(held.cancel(2)).toEqual(['stale', held]);
    expect(held.cancel(3)).toEqual(['stale', held]);
  });

  it('confirms each unlisted stop and applies every answer of the lookup', async () => {
    const memory = dueMemory();
    stop(memory, atelierNord, 3);
    stop(memory, studioPivot, 3);
    stop(memory, ateliersReunis, 3);
    stop(memory, maisonClaire, 3);
    const older = '019a5f44-6fa1-7c5e-8a7d-9b1c3d5e7f94';
    const notNewer = '019a5f45-70b2-7d6f-9b8e-0c2d4e6f8a05';
    stop(memory, older, 5);
    stop(memory, notNewer, 5);
    const { adapter, lookup } = source(emptyExport, {
      [atelierNord]: { status: 'active', deletionSequence: 4 },
      [studioPivot]: { status: 'pending-deletion', deletionSequence: 6, deleteAt: laterDeleteAt },
      [ateliersReunis]: { status: 'deleted', deletionSequence: null },
      [maisonClaire]: 'unknown',
      [older]: { status: 'active', deletionSequence: 4 },
      [notNewer]: { status: 'pending-deletion', deletionSequence: 5, deleteAt: laterDeleteAt },
    });

    await expect(
      new ReconcileOrganizationDeletionStops(memory.work, adapter).execute(),
    ).resolves.toEqual({
      outcome: 'complete',
      scheduled: 1,
      released: 1,
      fenced: 1,
      unknown: [maisonClaire],
    });
    expect(lookup).toHaveBeenCalledOnce();
    expect(memory.states.get(atelierNord)).toMatchObject({
      appliedSequence: 4,
      runsStopped: false,
      stopDeleteAt: null,
    });
    expect(memory.states.get(studioPivot)).toMatchObject({
      appliedSequence: 6,
      runsStopped: true,
      stopDeleteAt: laterDeleteAt,
    });
    expect(memory.states.get(ateliersReunis)).toMatchObject({
      appliedSequence: 3,
      runsStopped: true,
      stopDeleteAt: deleteAt,
      finalDeletionObserved: true,
      finalDeletionSequence: null,
      deletedAt: null,
    });
    expect(memory.states.get(maisonClaire)).toMatchObject({
      appliedSequence: 3,
      runsStopped: true,
    });
    expect(memory.states.get(older)).toMatchObject({ appliedSequence: 5, runsStopped: true });
    expect(memory.states.get(notNewer)).toMatchObject({
      appliedSequence: 5,
      stopDeleteAt: deleteAt,
    });
    expect(memory.erasures).toEqual([]);
    expect(memory.reconciliation).toBeNull();
  });

  it('looks up no stop the export listed, nor one fenced or deleted for good', async () => {
    const memory = dueMemory();
    stop(memory, atelierNord, 3);
    stop(memory, studioPivot, 3);
    const [, fenced] = OrganizationDeletion.initial(ateliersReunis)
      .schedule(1, deleteAt)[1]
      .reconcile({ status: 'deleted', deletionSequence: 2 });
    memory.states.set(ateliersReunis, fenced.snapshot);
    const [, deleted] = OrganizationDeletion.initial(maisonClaire).delete(2, deletedAt);
    memory.states.set(maisonClaire, deleted.snapshot);
    const { adapter, lookup } = source(
      {
        first: {
          items: [{ organizationId: atelierNord, deletionSequence: 3, deleteAt }],
          nextCursor: null,
        },
      },
      { [studioPivot]: { status: 'pending-deletion', deletionSequence: 3, deleteAt } },
    );

    await new ReconcileOrganizationDeletionStops(memory.work, adapter).execute();

    expect(lookup.mock.calls).toEqual([[[studioPivot]]]);
  });

  it('confirms the stops by batches of one hundred', async () => {
    const memory = dueMemory();
    const ids = Array.from(
      { length: 150 },
      (_, index: number) => `019a5f50-0000-7000-8000-${index.toString(16).padStart(12, '0')}`,
    );
    for (const id of ids) stop(memory, id, 1);
    const { adapter, lookup } = source(
      emptyExport,
      Object.fromEntries(ids.map((id) => [id, { status: 'active', deletionSequence: 2 }])),
    );

    await expect(
      new ReconcileOrganizationDeletionStops(memory.work, adapter).execute(),
    ).resolves.toMatchObject({ outcome: 'complete', released: 150 });
    expect(lookup.mock.calls.map(([batch]) => batch)).toEqual([ids.slice(0, 100), ids.slice(100)]);
  });

  it('reads ten pages of the export per run and goes on from the stored cursor at the next run', async () => {
    const memory = dueMemory();
    stop(memory, studioPivot, 1);
    const pages: Record<string, PendingOrganizationDeletionPage> = {};
    for (let page = 0; page < 12; page += 1) {
      pages[page === 0 ? 'first' : `p${String(page)}`] = {
        items: page === 0 ? [{ organizationId: studioPivot, deletionSequence: 1, deleteAt }] : [],
        nextCursor: page === 11 ? null : `p${String(page + 1)}`,
      };
    }
    const { adapter, pendingPage, lookup } = source(pages, {
      [studioPivot]: { status: 'active', deletionSequence: 2 },
    });
    const reconcile = new ReconcileOrganizationDeletionStops(memory.work, adapter);

    await expect(reconcile.execute()).resolves.toEqual({ outcome: 'in-progress', ...nothing });
    expect(pendingPage).toHaveBeenCalledTimes(10);
    expect(memory.reconciliation).toEqual({
      scanStartedAt,
      cursor: 'p10',
      exported: false,
      confirmedAfter: null,
    });
    expect(lookup).not.toHaveBeenCalled();

    pendingPage.mockClear();
    await expect(reconcile.execute()).resolves.toEqual({ outcome: 'complete', ...nothing });
    expect(pendingPage.mock.calls).toEqual([['p10'], ['p11']]);
    // Listed on the first page of the export, in the earlier run: never looked up.
    expect(lookup).not.toHaveBeenCalled();
    expect(memory.states.get(studioPivot)).toMatchObject({ runsStopped: true });
  });

  it('sends twenty lookups per run and confirms the later stops after the stored organization at the next run', async () => {
    const memory = dueMemory();
    memory.reconciliation = { scanStartedAt, cursor: null, exported: true, confirmedAfter: null };
    // 2,050 stops the lookup leaves unchanged or does not know sort before the one it releases.
    const early = Array.from(
      { length: 2_050 },
      (_, index: number) => `019a5f60-0000-7000-8000-${index.toString(16).padStart(12, '0')}`,
    );
    const late = '019a5f60-0000-7000-8000-ffffffffffff';
    for (const id of [...early, late]) stop(memory, id, 3);
    const answers: Record<string, ObservedOrganizationDeletionState | 'unknown'> = {
      [late]: { status: 'active', deletionSequence: 4 },
    };
    early.forEach((id: string, index: number) => {
      answers[id] = index % 2 === 0 ? 'unknown' : { status: 'active', deletionSequence: 2 };
    });
    const { adapter, pendingPage, lookup } = source(emptyExport, answers);
    const reconcile = new ReconcileOrganizationDeletionStops(memory.work, adapter);

    await expect(reconcile.execute()).resolves.toMatchObject({
      outcome: 'in-progress',
      released: 0,
    });
    expect(lookup).toHaveBeenCalledTimes(20);
    expect(memory.reconciliation).toEqual({
      scanStartedAt,
      cursor: null,
      exported: true,
      confirmedAfter: early[1_999],
    });
    expect(memory.states.get(late)).toMatchObject({ runsStopped: true });

    lookup.mockClear();
    await expect(reconcile.execute()).resolves.toMatchObject({ outcome: 'complete', released: 1 });
    expect(lookup.mock.calls).toEqual([[[...early.slice(2_000), late]]]);
    expect(pendingPage).not.toHaveBeenCalled();
    expect(memory.states.get(late)).toMatchObject({ appliedSequence: 4, runsStopped: false });
    expect(memory.reconciliation).toBeNull();
  });

  it('keeps every stop and goes on from the page reached when the export cannot be read to its end', async () => {
    const memory = dueMemory();
    stop(memory, studioPivot, 1);
    const pages: Record<string, PendingOrganizationDeletionPage | 'unavailable'> = {
      first: {
        items: [{ organizationId: atelierNord, deletionSequence: 3, deleteAt }],
        nextCursor: 'p2',
      },
      p2: 'unavailable',
    };
    const { adapter, pendingPage, lookup } = source(pages, {
      [studioPivot]: { status: 'active', deletionSequence: 2 },
    });
    const reconcile = new ReconcileOrganizationDeletionStops(memory.work, adapter);

    await expect(reconcile.execute()).resolves.toEqual({
      outcome: 'unavailable',
      ...nothing,
      scheduled: 1,
    });
    expect(lookup).not.toHaveBeenCalled();
    expect(memory.states.get(studioPivot)).toMatchObject({ runsStopped: true });
    expect(memory.reconciliation).toEqual({
      scanStartedAt,
      cursor: 'p2',
      exported: false,
      confirmedAfter: null,
    });

    pages.p2 = { items: [], nextCursor: null };
    pendingPage.mockClear();
    await expect(reconcile.execute()).resolves.toMatchObject({ outcome: 'complete', released: 1 });
    expect(pendingPage.mock.calls).toEqual([['p2']]);
    expect(lookup.mock.calls).toEqual([[[studioPivot]]]);
  });

  it('keeps the stop, records nothing and stays due after the export when the lookup fails', async () => {
    const memory = dueMemory();
    stop(memory, atelierNord, 1);
    const { adapter, pendingPage, lookup } = source(emptyExport, {
      [atelierNord]: { status: 'active', deletionSequence: 2 },
    });
    lookup.mockRejectedValueOnce(new Error('The organization deletion states are unavailable.'));
    const reconcile = new ReconcileOrganizationDeletionStops(memory.work, adapter);

    await expect(reconcile.execute()).resolves.toMatchObject({
      outcome: 'unavailable',
      released: 0,
    });
    expect(memory.states.get(atelierNord)).toMatchObject({ appliedSequence: 1, runsStopped: true });
    expect(memory.reconciliation).toEqual({
      scanStartedAt,
      cursor: null,
      exported: true,
      confirmedAfter: null,
    });

    pendingPage.mockClear();
    await expect(reconcile.execute()).resolves.toMatchObject({ outcome: 'complete', released: 1 });
    expect(pendingPage).not.toHaveBeenCalled();
  });

  it('never clears the newer reconciliation an overlapping scan made due while it completes', async () => {
    const memory = dueMemory();
    stop(memory, atelierNord, 1);
    const { adapter, lookup } = source(emptyExport, {
      [atelierNord]: { status: 'active', deletionSequence: 2 },
    });
    lookup.mockImplementationOnce((ids: readonly string[]) => {
      // An overlapping run finishes a newer full scan while this one confirms its stops.
      memory.reconciliation = {
        scanStartedAt: newerScan,
        cursor: null,
        exported: false,
        confirmedAfter: null,
      };
      return Promise.resolve({
        items: ids.map((organizationId: string) => ({
          organizationId,
          state: { status: 'active', deletionSequence: 2 } as const,
        })),
        unknown: [],
      });
    });

    await expect(
      new ReconcileOrganizationDeletionStops(memory.work, adapter).execute(),
    ).resolves.toMatchObject({ outcome: 'superseded', released: 1 });
    expect(memory.reconciliation).toEqual({
      scanStartedAt: newerScan,
      cursor: null,
      exported: false,
      confirmedAfter: null,
    });
  });

  it('stops paging the export of a reconciliation a newer scan replaced, leaving the newer one', async () => {
    const memory = dueMemory();
    const { adapter, pendingPage } = source(
      { first: { items: [], nextCursor: 'p2' }, p2: { items: [], nextCursor: null } },
      {},
    );
    pendingPage.mockImplementationOnce(() => {
      memory.reconciliation = {
        scanStartedAt: newerScan,
        cursor: null,
        exported: false,
        confirmedAfter: null,
      };
      return Promise.resolve({ items: [], nextCursor: 'p2' });
    });

    await expect(
      new ReconcileOrganizationDeletionStops(memory.work, adapter).execute(),
    ).resolves.toMatchObject({ outcome: 'superseded' });
    expect(pendingPage).toHaveBeenCalledOnce();
    expect(memory.reconciliation).toEqual({
      scanStartedAt: newerScan,
      cursor: null,
      exported: false,
      confirmedAfter: null,
    });
  });

  it('lets an event applied before the answer commits win over the answer', async () => {
    const memory = dueMemory();
    stop(memory, atelierNord, 3);
    const { adapter, lookup } = source(emptyExport, {});
    lookup.mockImplementationOnce((ids: readonly string[]) => {
      // A newer scheduling arrives between the lookup and the transaction that applies its answer.
      stop(memory, atelierNord, 5);
      return Promise.resolve({
        items: ids.map((organizationId: string) => ({
          organizationId,
          state: { status: 'active', deletionSequence: 4 } as const,
        })),
        unknown: [],
      });
    });

    await expect(
      new ReconcileOrganizationDeletionStops(memory.work, adapter).execute(),
    ).resolves.toMatchObject({ outcome: 'complete', released: 0 });
    expect(memory.states.get(atelierNord)).toMatchObject({ appliedSequence: 5, runsStopped: true });
  });

  it('reads nothing once its signal aborted', async () => {
    const memory = dueMemory();
    const { adapter, pendingPage } = source(emptyExport, {});

    await expect(
      new ReconcileOrganizationDeletionStops(memory.work, adapter).execute(AbortSignal.abort()),
    ).rejects.toThrow();
    expect(pendingPage).not.toHaveBeenCalled();
    expect(memory.reconciliation).toEqual({
      scanStartedAt,
      cursor: null,
      exported: false,
      confirmedAfter: null,
    });
  });
});

/** Fails a test whose stored state is missing. */
function fail(): never {
  throw new Error('Missing state.');
}
