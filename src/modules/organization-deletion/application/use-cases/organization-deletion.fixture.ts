import { OrganizationDeletion } from '../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationDeletionSnapshot } from '../../domain/value-objects/deletion/organization-deletion-snapshot.value-object.js';
import type { DeletionRecoveryPosition } from '../models/recovery/deletion-recovery-position.model.js';
import type { StopReconciliationPosition } from '../models/recovery/stop-reconciliation-position.model.js';
import type { OrganizationDeletionStore } from '../models/transactions/organization-deletion-store.model.js';
import type { OrganizationDeletionUnitOfWork } from '../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';

/** Atelier Nord, the organization of the mockup. */
export const atelierNord: string = '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b2f';

/** An in-memory deletion state with what its transactions did. */
export interface DeletionMemory {
  // #region Properties
  /** The stored states, by organization, committed only when the work resolves. */
  readonly states: Map<string, OrganizationDeletionSnapshot>;

  /** The erasure jobs enqueued, as `<organization>:<attempt>`, once each. */
  readonly erasures: string[];

  /** The stored recovery position. */
  position: DeletionRecoveryPosition | null;

  /** The reconciliation of the stops due, `null` when none is. */
  reconciliation: StopReconciliationPosition | null;

  /** The reconciliation whose pending export listed each organization, by organization. */
  readonly listed: Map<string, Date>;

  /** The transactions opened, by kind. */
  readonly transactions: string[];

  /** The unit of work over this memory. */
  readonly work: OrganizationDeletionUnitOfWork;
  // #endregion
}

/** Builds an in-memory unit of work whose transactions commit or roll back as a whole. */
export function deletionMemory(): DeletionMemory {
  const memory: DeletionMemory = {
    states: new Map(),
    erasures: [],
    position: null,
    reconciliation: null,
    listed: new Map(),
    transactions: [],
    work: {
      inTenant: (work) => run('tenant', work),
      inSystem: (work, readOnly) => run(readOnly ? 'system-read' : 'system', work),
    },
  };
  async function run<T>(
    kind: string,
    work: (store: OrganizationDeletionStore) => Promise<T>,
  ): Promise<T> {
    memory.transactions.push(kind);
    const states = new Map(memory.states);
    const erasures = [...memory.erasures];
    let position: DeletionRecoveryPosition | null = memory.position;
    let reconciliation: StopReconciliationPosition | null = memory.reconciliation;
    const listed = new Map(memory.listed);
    const result: T = await work({
      deletions: {
        lock: (organizationId: string) => {
          const state = states.get(organizationId);
          return Promise.resolve(
            state === undefined
              ? OrganizationDeletion.initial(organizationId)
              : OrganizationDeletion.restore(state),
          );
        },
        find: (organizationId: string) => {
          const state = states.get(organizationId);
          return Promise.resolve(state === undefined ? null : OrganizationDeletion.restore(state));
        },
        save: (state: OrganizationDeletion) => {
          states.set(state.snapshot.organizationId, state.snapshot);
          return Promise.resolve();
        },
        listDueErasures: (limit: number) =>
          Promise.resolve(
            [...states.values()]
              .filter(
                (state) =>
                  state.erasedAt === null &&
                  state.nextErasureAt !== null &&
                  state.nextErasureAt.getTime() <= Date.now(),
              )
              .sort((a, b) => (a.nextErasureAt?.getTime() ?? 0) - (b.nextErasureAt?.getTime() ?? 0))
              .map((state) => state.organizationId)
              .slice(0, limit),
          ),
        replace: (held: OrganizationDeletion, next: OrganizationDeletion) => {
          const stored = states.get(held.snapshot.organizationId);
          const holds =
            stored?.appliedSequence === held.snapshot.appliedSequence &&
            stored.finalDeletionObserved === held.snapshot.finalDeletionObserved &&
            stored.deletedAt === null;
          if (holds) states.set(next.snapshot.organizationId, next.snapshot);
          return Promise.resolve(holds);
        },
        markListed: (organizationIds: readonly string[], scanStartedAt: Date) => {
          for (const id of organizationIds) listed.set(id, scanStartedAt);
          return Promise.resolve();
        },
        listOpenStops: (scanStartedAt: Date, after: string | null, limit: number) =>
          Promise.resolve(
            [...states.values()]
              .filter(
                (state) =>
                  state.runsStopped &&
                  state.deletedAt === null &&
                  !state.finalDeletionObserved &&
                  listed.get(state.organizationId)?.getTime() !== scanStartedAt.getTime() &&
                  (after === null || state.organizationId > after),
              )
              .map((state) => state.organizationId)
              .sort()
              .slice(0, limit),
          ),
      },
      erasures: {
        enqueue: (organizationId: string, attempt: number) => {
          const key = `${organizationId}:${String(attempt)}`;
          const inserted = !erasures.includes(key);
          if (inserted) erasures.push(key);
          return Promise.resolve(inserted);
        },
      },
      recovery: {
        read: () => Promise.resolve(position),
        save: (next: DeletionRecoveryPosition) => {
          position = next;
          return Promise.resolve();
        },
        markReconciliationDue: (scanStartedAt: Date) => {
          if (
            reconciliation === null ||
            reconciliation.scanStartedAt.getTime() < scanStartedAt.getTime()
          ) {
            reconciliation = { scanStartedAt, cursor: null, exported: false, confirmedAfter: null };
          }
          return Promise.resolve();
        },
        readReconciliation: () => Promise.resolve(reconciliation),
        advanceReconciliation: (next: StopReconciliationPosition) => {
          const current = reconciliation?.scanStartedAt.getTime() === next.scanStartedAt.getTime();
          if (current) reconciliation = next;
          return Promise.resolve(current);
        },
        finishReconciliation: (scanStartedAt: Date) => {
          const current = reconciliation?.scanStartedAt.getTime() === scanStartedAt.getTime();
          if (current) reconciliation = null;
          return Promise.resolve(current);
        },
      },
    });
    memory.states.clear();
    for (const [key, value] of states) memory.states.set(key, value);
    memory.erasures.length = 0;
    memory.erasures.push(...erasures);
    memory.position = position;
    memory.reconciliation = reconciliation;
    memory.listed.clear();
    for (const [key, value] of listed) memory.listed.set(key, value);
    return result;
  }
  return memory;
}
