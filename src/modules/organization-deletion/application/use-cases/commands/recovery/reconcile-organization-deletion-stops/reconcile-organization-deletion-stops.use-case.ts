import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationDeletionOutcome } from '../../../../../domain/value-objects/deletion/organization-deletion-outcome.value-object.js';
import type { OrganizationDeletionReconciliation } from '../../../../../domain/value-objects/deletion/organization-deletion-reconciliation.value-object.js';
import type { DeletionRecoveryPosition } from '../../../../models/recovery/deletion-recovery-position.model.js';
import type { OrganizationDeletionStates } from '../../../../models/recovery/organization-deletion-states.model.js';
import type { PendingOrganizationDeletionPage } from '../../../../models/recovery/pending-organization-deletion-page.model.js';
import type { OrganizationDeletionStore } from '../../../../models/transactions/organization-deletion-store.model.js';
import type { OrganizationDeletionStatesSource } from '../../../../ports/outbound/organizations/recovery/organization-deletion-states-source.port.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import type { ReconcileOrganizationDeletionStopsOutput } from './reconcile-organization-deletion-stops.output.js';

/**
 * Constant LOOKUP_BATCH
 *
 * @description
 * Stops read and confirmed per lookup: the maximum of `getOrganizationDeletionStatesInternal`.
 *
 * @type {number}
 */
const LOOKUP_BATCH: number = 100;

/**
 * Constant MAX_PENDING_PAGES
 *
 * @description
 * Pages of the pending export one reconciliation reads at most (100 deletions each); an export that
 * has not ended by then counts as unavailable, so no stop is released without a complete export.
 *
 * @type {number}
 */
const MAX_PENDING_PAGES: number = 1_000;

/** The counts of a run, filled as each transaction commits. */
interface Tally {
  // #region Properties
  /** Schedulings recorded. */
  scheduled: number;

  /** Stops released. */
  released: number;

  /** Terminal fences recorded. */
  fenced: number;

  /** Stops whose organization the lookup does not know. */
  readonly unknown: string[];
  // #endregion
}

/**
 * Class ReconcileOrganizationDeletionStops
 *
 * @description
 * Reconciles the stops of the runs with organization-service ("Reconciliation of the stops" of
 * `asyncapi/organization-service.yaml`), once per finished full scan of the tombstone export
 * (`DeletionRecoveryPosition.reconciliationDue`), so only after a complete pass over the tombstones,
 * the consumers of the deletion events being subscribed since the start:
 *
 * 1. pages `GET /internal/v1/pending-organization-deletions` to `nextCursor: null` and applies each
 *    listed scheduling as a missed `organization.deletion-scheduled.v1`
 *    (`OrganizationDeletion.schedule`), one system transaction per page;
 * 2. only after a complete export, confirms each open stop the export did not list (runs stopped,
 *    no tombstone nor terminal fence, with or without a recorded `deleteAt`) with
 *    `POST /internal/v1/organization-deletion-states/lookup`, 100 per call, and applies each answer
 *    in a system transaction of its own (`OrganizationDeletion.reconcile`), against the state locked
 *    then and with a conditional update on its sequence, so an event applied meanwhile wins.
 *
 * Each read runs outside any transaction. A failed read, a `404` or a `503` included, ends the run
 * with `unavailable`: the remaining stops stay as they are, and the reconciliation stays due and
 * starts again from step 1 at the next run. Applying the state only, it sends nothing. Idempotent:
 * a repeated answer finds its sequence applied, its fence recorded or its stop released.
 */
export class ReconcileOrganizationDeletionStops {
  // #region Constructor
  /** Takes the unit of work of the deletion state and the reads of organization-service. */
  public constructor(
    private readonly work: OrganizationDeletionUnitOfWork,
    private readonly states: OrganizationDeletionStatesSource,
  ) {}
  // #endregion

  // #region Methods
  /** Runs both steps when due, and clears the due mark once they complete. */
  public async execute(signal?: AbortSignal): Promise<ReconcileOrganizationDeletionStopsOutput> {
    const tally: Tally = { scheduled: 0, released: 0, fenced: 0, unknown: [] };
    const position: DeletionRecoveryPosition | null = await this.work.inSystem(
      (store: OrganizationDeletionStore) => store.recovery.read(),
      true,
    );
    if (position?.reconciliationDue !== true) return { outcome: 'not-due', ...tally };
    const listed: ReadonlySet<string> | null = await this.applyPendingDeletions(tally, signal);
    if (listed === null || !(await this.confirmStops(listed, tally, signal))) {
      return { outcome: 'unavailable', ...tally };
    }
    await this.work.inSystem(async (store: OrganizationDeletionStore) => {
      const current: DeletionRecoveryPosition | null = await store.recovery.read();
      if (current !== null) await store.recovery.save({ ...current, reconciliationDue: false });
    }, false);
    return { outcome: 'complete', ...tally };
  }

  /**
   * Step 1: pages the pending export to its end and applies each listed scheduling. Resolves the
   * organizations listed, or `null` when the export could not be read to its end.
   */
  private async applyPendingDeletions(
    tally: Tally,
    signal: AbortSignal | undefined,
  ): Promise<ReadonlySet<string> | null> {
    const listed: Set<string> = new Set<string>();
    let cursor: string | null = null;
    for (let pages: number = 0; pages < MAX_PENDING_PAGES; pages += 1) {
      signal?.throwIfAborted();
      const page: PendingOrganizationDeletionPage | null =
        await ReconcileOrganizationDeletionStops.settle(this.states.pendingPage(cursor));
      if (page === null) return null;
      tally.scheduled += await this.work.inSystem(async (store: OrganizationDeletionStore) => {
        let applied: number = 0;
        for (const item of page.items) {
          const held: OrganizationDeletion = await store.deletions.lock(item.organizationId);
          const [outcome, next]: readonly [OrganizationDeletionOutcome, OrganizationDeletion] =
            held.schedule(item.deletionSequence, item.deleteAt);
          if (outcome === 'applied') {
            await store.deletions.save(next);
            applied += 1;
          }
        }
        return applied;
      }, false);
      for (const item of page.items) listed.add(item.organizationId);
      if (page.nextCursor === null) return listed;
      cursor = page.nextCursor;
    }
    return null;
  }

  /**
   * Step 2: confirms each open stop the export did not list, batch by batch in organization order.
   * Resolves `false` at the first lookup that fails.
   */
  private async confirmStops(
    listed: ReadonlySet<string>,
    tally: Tally,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    let after: string | null = null;
    for (;;) {
      signal?.throwIfAborted();
      const from: string | null = after;
      const stops: readonly string[] = await this.work.inSystem(
        (store: OrganizationDeletionStore) => store.deletions.listOpenStops(from, LOOKUP_BATCH),
        true,
      );
      const last: string | undefined = stops.at(-1);
      if (last === undefined) return true;
      after = last;
      const unlisted: readonly string[] = stops.filter((id: string) => !listed.has(id));
      if (unlisted.length > 0 && !(await this.confirmBatch(unlisted, tally))) return false;
      if (stops.length < LOOKUP_BATCH) return true;
    }
  }

  /** Looks up one batch of stops and applies each answer in its own transaction. */
  private async confirmBatch(organizationIds: readonly string[], tally: Tally): Promise<boolean> {
    const answer: OrganizationDeletionStates | null =
      await ReconcileOrganizationDeletionStops.settle(this.states.lookup(organizationIds));
    if (answer === null) return false;
    const requested: ReadonlySet<string> = new Set<string>(organizationIds);
    tally.unknown.push(...answer.unknown.filter((id: string) => requested.has(id)));
    for (const { organizationId, state } of answer.items) {
      if (!requested.has(organizationId)) continue;
      const outcome: OrganizationDeletionReconciliation = await this.work.inSystem(
        async (store: OrganizationDeletionStore) => {
          const held: OrganizationDeletion = await store.deletions.lock(organizationId);
          const [decided, next]: readonly [
            OrganizationDeletionReconciliation,
            OrganizationDeletion,
          ] = held.reconcile(state);
          if (decided === 'kept') return decided;
          return (await store.deletions.replace(held, next)) ? decided : 'kept';
        },
        false,
      );
      if (outcome !== 'kept') tally[outcome] += 1;
    }
    return true;
  }

  /** Resolves the read, or `null` when it failed: the reconciliation then keeps every stop. */
  private static async settle<T>(read: Promise<T>): Promise<T | null> {
    try {
      return await read;
    } catch {
      return null;
    }
  }
  // #endregion
}
