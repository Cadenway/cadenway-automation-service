import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationDeletionOutcome } from '../../../../../domain/value-objects/deletion/organization-deletion-outcome.value-object.js';
import type { DeletedOrganizationsRead } from '../../../../models/recovery/deleted-organizations-read.model.js';
import type { DeletionRecoveryPosition } from '../../../../models/recovery/deletion-recovery-position.model.js';
import type { OrganizationDeletionStore } from '../../../../models/transactions/organization-deletion-store.model.js';
import type { DeletedOrganizationsSource } from '../../../../ports/outbound/organizations/recovery/deleted-organizations-source.port.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import type { RecoverDeletedOrganizationsOutput } from './recover-deleted-organizations.output.js';

/**
 * Constant MAX_PAGES
 *
 * @description
 * Pages one run reads at most (100 tombstones each); the next run goes on from the stored cursor.
 *
 * @type {number}
 */
const MAX_PAGES: number = 20;

/**
 * Constant FULL_SCAN_INTERVAL_MS
 *
 * @description
 * Time after the start of the last finished full scan from which the next run starts another one
 * from the first page.
 *
 * @type {number}
 */
const FULL_SCAN_INTERVAL_MS: number = 24 * 60 * 60 * 1_000;

/**
 * Constant MAX_RELEASED
 *
 * @description
 * Stops one finished full scan releases at most; the next full scan releases the others.
 *
 * @type {number}
 */
const MAX_RELEASED: number = 1_000;

/**
 * Class RecoverDeletedOrganizations
 *
 * @description
 * Recovers the final deletions the consumer of `organization.deleted.v1` missed, from
 * `GET /internal/v1/deleted-organizations` of organization-service
 * (`listDeletedOrganizationsInternal`): each tombstone listed is recorded as an
 * `organization.deleted.v1` without sequence (`OrganizationDeletion.delete`), in one system
 * transaction per page with the position reached, with the first erasure attempt of each new one and
 * its job; a tombstone already recorded changes nothing. The unfinished erasures are resumed by
 * `ResumeOrganizationErasures`, before and whatever this read does. The page that finishes a full
 * scan also starts again the runs whose stop outlived its deletion (`releaseExpiredStops`).
 *
 * Between full scans a run goes on from the stored cursor; the cursor moves only to a page's next
 * one, so the last page is read again at the next run, harmlessly. A deletion can commit behind the
 * stored cursor (its `deletedAt` sorts before it), so a run starts a full scan from the first page
 * when the last finished one started a day ago or more, and the scan, spread over several runs when
 * it is long, finishes at the end of the export. A cursor refused by organization-service starts a
 * full scan at once, once per run. The HTTP read runs outside any transaction; two runs that
 * overlap record the same tombstones twice, which changes nothing.
 */
export class RecoverDeletedOrganizations {
  // #region Constructor
  /** Takes the unit of work of the deletion state, the tombstone export and the clock. */
  public constructor(
    private readonly work: OrganizationDeletionUnitOfWork,
    private readonly source: DeletedOrganizationsSource,
    private readonly now: () => Date,
  ) {}
  // #endregion

  // #region Methods
  /** Reads the export from the stored position and records each tombstone. */
  public async execute(signal?: AbortSignal): Promise<RecoverDeletedOrganizationsOutput> {
    const stored: DeletionRecoveryPosition | null = await this.work.inSystem(
      (store: OrganizationDeletionStore) => store.recovery.read(),
      true,
    );
    let position: DeletionRecoveryPosition = this.startOf(stored);
    let pages: number = 0;
    let recorded: number = 0;
    let released: number = 0;
    let restarted: boolean = false;
    while (pages < MAX_PAGES) {
      signal?.throwIfAborted();
      const read: DeletedOrganizationsRead = await this.source.page(position.cursor);
      if (read.outcome === 'cursor-rejected') {
        if (restarted || position.cursor === null) {
          throw new Error('The deleted organizations export refused its first page.');
        }
        restarted = true;
        position = this.fullScan(position);
        continue;
      }
      const { page } = read;
      pages += 1;
      const next: DeletionRecoveryPosition = RecoverDeletedOrganizations.after(
        position,
        page.nextCursor,
      );
      recorded += await this.work.inSystem(async (store: OrganizationDeletionStore) => {
        let added: number = 0;
        for (const item of page.items) {
          const current: OrganizationDeletion = await store.deletions.lock(item.organizationId);
          const [outcome, deleted]: readonly [OrganizationDeletionOutcome, OrganizationDeletion] =
            current.delete(null, item.deletedAt);
          if (outcome === 'applied') {
            const attempt: OrganizationDeletion = deleted.startErasureAttempt(this.now());
            await store.deletions.save(attempt);
            await store.erasures.enqueue(item.organizationId, attempt.snapshot.erasureAttempts);
            added += 1;
          }
        }
        await store.recovery.save(next);
        const scanStart: Date | null = position.fullScanStartedAt;
        if (page.nextCursor === null && scanStart !== null) {
          released += await RecoverDeletedOrganizations.releaseExpiredStops(store, scanStart);
        }
        return added;
      }, false);
      position = next;
      if (page.nextCursor === null) break;
    }
    return { pages, recorded, released };
  }

  /**
   * Starts again the runs a scheduling stopped when the full scan that started at `scanStart` and
   * just finished, a day or more after its `deleteAt`, listed no tombstone of the organization: the
   * cancellation was missed, or the deletion is no longer pending.
   */
  private static async releaseExpiredStops(
    store: OrganizationDeletionStore,
    scanStart: Date,
  ): Promise<number> {
    const candidates: readonly string[] = await store.deletions.listReleasableStops(
      OrganizationDeletion.releasableBefore(scanStart),
      MAX_RELEASED,
    );
    let released: number = 0;
    for (const organizationId of candidates) {
      const locked: OrganizationDeletion = await store.deletions.lock(organizationId);
      const next: OrganizationDeletion = locked.releaseExpiredStop(scanStart);
      if (next !== locked) {
        await store.deletions.save(next);
        released += 1;
      }
    }
    return released;
  }

  /** The position a run starts from: a new full scan when the last one is a day old or more. */
  private startOf(stored: DeletionRecoveryPosition | null): DeletionRecoveryPosition {
    const position: DeletionRecoveryPosition = stored ?? {
      cursor: null,
      fullScanStartedAt: null,
      lastFullScanAt: null,
    };
    if (position.fullScanStartedAt !== null) return position;
    const last: Date | null = position.lastFullScanAt;
    if (last !== null && this.now().getTime() - last.getTime() < FULL_SCAN_INTERVAL_MS) {
      return position;
    }
    return this.fullScan(position);
  }

  /** A full scan starting now from the first page. */
  private fullScan(position: DeletionRecoveryPosition): DeletionRecoveryPosition {
    return { cursor: null, fullScanStartedAt: this.now(), lastFullScanAt: position.lastFullScanAt };
  }

  /** The position after a page: its next cursor, or the end of the full scan in progress. */
  private static after(
    position: DeletionRecoveryPosition,
    nextCursor: string | null,
  ): DeletionRecoveryPosition {
    if (nextCursor !== null) return { ...position, cursor: nextCursor };
    if (position.fullScanStartedAt === null) return position;
    return {
      cursor: position.cursor,
      fullScanStartedAt: null,
      lastFullScanAt: position.fullScanStartedAt,
    };
  }
  // #endregion
}
