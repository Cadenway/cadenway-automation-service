import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationDeletionOutcome } from '../../../../../domain/value-objects/deletion/organization-deletion-outcome.value-object.js';
import type { OrganizationDeletionReconciliation } from '../../../../../domain/value-objects/deletion/organization-deletion-reconciliation.value-object.js';
import type { OrganizationDeletionStates } from '../../../../models/recovery/organization-deletion-states.model.js';
import type { PendingOrganizationDeletionPage } from '../../../../models/recovery/pending-organization-deletion-page.model.js';
import type { StopReconciliationPosition } from '../../../../models/recovery/stop-reconciliation-position.model.js';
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
 * Pages of the pending-deletion export one run reads at most (100 deletions each), so a run stays
 * well within the expiry of its job; the next run goes on from the stored cursor.
 *
 * @type {number}
 */
const MAX_PENDING_PAGES: number = 10;

/**
 * Constant MAX_LOOKUPS
 *
 * @description
 * Lookups one run sends at most (100 stops each), so a run stays well within the expiry of its job
 * whatever the number of stops; the next run goes on after the last organization confirmed.
 *
 * @type {number}
 */
const MAX_LOOKUPS: number = 20;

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

/** Where a step left the reconciliation of this run. */
type Progress = 'done' | 'in-progress' | 'superseded' | 'unavailable';

/**
 * Class ReconcileOrganizationDeletionStops
 *
 * @description
 * Reconciles the stops of the runs with organization-service ("Reconciliation of the stops" of
 * `asyncapi/organization-service.yaml`), once per finished full scan of the tombstone export, which
 * makes a reconciliation due (`StopReconciliationPosition`), so only after a complete pass over the
 * tombstones, the consumers of the deletion events being subscribed since the start:
 *
 * 1. pages `GET /internal/v1/pending-organization-deletions` to `nextCursor: null` and applies each
 *    listed scheduling as a missed `organization.deletion-scheduled.v1`
 *    (`OrganizationDeletion.schedule`), in one system transaction per page that also marks the
 *    organizations listed and stores the next cursor, at most 10 pages per run: the next run goes on
 *    from the stored cursor;
 * 2. only once that export reached its end, confirms each open stop it did not list (runs stopped,
 *    no tombstone nor terminal fence) with `POST /internal/v1/organization-deletion-states/lookup`,
 *    100 per call, and applies each answer in a system transaction of its own
 *    (`OrganizationDeletion.reconcile`), against the state locked then and with a conditional update
 *    on its sequence, so an event applied meanwhile wins; after each batch it stores the last
 *    organization confirmed, at most 20 lookups per run: the next run goes on after it. The
 *    reconciliation completes only when step 2 reaches the last stop.
 *
 * Each read runs outside any transaction. A failed read, a `404` or a `503` included, ends the run
 * with `unavailable`: the remaining stops stay as they are and the reconciliation stays due where it
 * stood. Every write of its progress, and its end, is conditional on the scan that made it due, so
 * an overlapping run that finished a newer scan is never overwritten (`superseded`). Applying the
 * state only, it sends nothing. Idempotent: a repeated answer finds its sequence applied, its fence
 * recorded or its stop released.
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
  /** Goes on with the reconciliation due, if any, and clears it once both steps complete. */
  public async execute(signal?: AbortSignal): Promise<ReconcileOrganizationDeletionStopsOutput> {
    const tally: Tally = { scheduled: 0, released: 0, fenced: 0, unknown: [] };
    const due: StopReconciliationPosition | null = await this.work.inSystem(
      (store: OrganizationDeletionStore) => store.recovery.readReconciliation(),
      true,
    );
    if (due === null) return { outcome: 'not-due', ...tally };
    const exported: Progress = due.exported
      ? 'done'
      : await this.applyPendingDeletions(due, tally, signal);
    if (exported !== 'done') return { outcome: exported, ...tally };
    const confirmed: Progress = await this.confirmStops(
      due.exported ? due : { ...due, cursor: null, exported: true, confirmedAfter: null },
      tally,
      signal,
    );
    if (confirmed !== 'done') return { outcome: confirmed, ...tally };
    const finished: boolean = await this.work.inSystem(
      (store: OrganizationDeletionStore) => store.recovery.finishReconciliation(due.scanStartedAt),
      false,
    );
    return { outcome: finished ? 'complete' : 'superseded', ...tally };
  }

  /**
   * Step 1: pages the pending-deletion export from the stored cursor, applying each listed
   * scheduling, until its end or the page bound of the run.
   */
  private async applyPendingDeletions(
    due: StopReconciliationPosition,
    tally: Tally,
    signal: AbortSignal | undefined,
  ): Promise<Progress> {
    let cursor: string | null = due.cursor;
    for (let pages: number = 0; pages < MAX_PENDING_PAGES; pages += 1) {
      signal?.throwIfAborted();
      const page: PendingOrganizationDeletionPage | null =
        await ReconcileOrganizationDeletionStops.settle(this.states.pendingPage(cursor));
      if (page === null) return 'unavailable';
      const next: StopReconciliationPosition = {
        scanStartedAt: due.scanStartedAt,
        cursor: page.nextCursor,
        exported: page.nextCursor === null,
        confirmedAfter: null,
      };
      const current: boolean = await this.work.inSystem(
        async (store: OrganizationDeletionStore) => {
          for (const item of page.items) {
            const held: OrganizationDeletion = await store.deletions.lock(item.organizationId);
            const [outcome, scheduled]: readonly [
              OrganizationDeletionOutcome,
              OrganizationDeletion,
            ] = held.schedule(item.deletionSequence, item.deleteAt);
            if (outcome === 'applied') {
              await store.deletions.save(scheduled);
              tally.scheduled += 1;
            }
          }
          await store.deletions.markListed(
            page.items.map((item) => item.organizationId),
            due.scanStartedAt,
          );
          return store.recovery.advanceReconciliation(next);
        },
        false,
      );
      if (!current) return 'superseded';
      if (next.exported) return 'done';
      cursor = next.cursor;
    }
    return 'in-progress';
  }

  /**
   * Step 2: confirms each open stop the export did not list, batch by batch in organization order,
   * from the last organization confirmed, storing it after each batch, at most `MAX_LOOKUPS` batches
   * per run. Ends `unavailable` at the first lookup that fails, which the next run sends again.
   */
  private async confirmStops(
    due: StopReconciliationPosition,
    tally: Tally,
    signal: AbortSignal | undefined,
  ): Promise<Progress> {
    let after: string | null = due.confirmedAfter;
    for (let lookups: number = 0; lookups < MAX_LOOKUPS; lookups += 1) {
      signal?.throwIfAborted();
      const from: string | null = after;
      const stops: readonly string[] = await this.work.inSystem(
        (store: OrganizationDeletionStore) =>
          store.deletions.listOpenStops(due.scanStartedAt, from, LOOKUP_BATCH),
        true,
      );
      const last: string | undefined = stops.at(-1);
      if (last === undefined) return 'done';
      if (!(await this.confirmBatch(stops, tally))) return 'unavailable';
      const current: boolean = await this.work.inSystem(
        (store: OrganizationDeletionStore) =>
          store.recovery.advanceReconciliation({ ...due, confirmedAfter: last }),
        false,
      );
      if (!current) return 'superseded';
      if (stops.length < LOOKUP_BATCH) return 'done';
      after = last;
    }
    return 'in-progress';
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
