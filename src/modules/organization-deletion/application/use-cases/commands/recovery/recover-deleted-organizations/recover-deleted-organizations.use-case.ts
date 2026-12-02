import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationDeletionOutcome } from '../../../../../domain/value-objects/deletion/organization-deletion-outcome.value-object.js';
import type { DeletedOrganizationPage } from '../../../../models/recovery/deleted-organization-page.model.js';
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
 * Class RecoverDeletedOrganizations
 *
 * @description
 * Recovers the final deletions the consumer of `organization.deleted.v1` missed, from
 * `GET /internal/v1/deleted-organizations` of organization-service
 * (`listDeletedOrganizationsInternal`): each tombstone listed is recorded as an
 * `organization.deleted.v1` without sequence (`OrganizationDeletion.delete`) and its erasure job is
 * enqueued, in one system transaction per page; a tombstone already recorded changes nothing, and
 * re-enqueues the erasure while it is unfinished.
 *
 * The cursor is stored only when a page returns a next one: the last page ends with
 * `nextCursor: null`, so the next run starts again from the start of that page (or from the first
 * page while there is only one) and reads its tombstones again, harmlessly, then the ones added
 * after it. The HTTP read runs outside any transaction. Two runs that overlap (two replicas) record
 * the same tombstones twice, which changes nothing.
 */
export class RecoverDeletedOrganizations {
  // #region Constructor
  /** Takes the unit of work of the deletion state and the tombstone export. */
  public constructor(
    private readonly work: OrganizationDeletionUnitOfWork,
    private readonly source: DeletedOrganizationsSource,
  ) {}
  // #endregion

  // #region Methods
  /** Reads the export from the stored cursor and records each tombstone. */
  public async execute(signal?: AbortSignal): Promise<RecoverDeletedOrganizationsOutput> {
    let cursor: string | null = await this.work.inSystem(
      (store: OrganizationDeletionStore) => store.recovery.read(),
      true,
    );
    let pages: number = 0;
    let recorded: number = 0;
    while (pages < MAX_PAGES) {
      signal?.throwIfAborted();
      const page: DeletedOrganizationPage = await this.source.page(cursor);
      pages += 1;
      recorded += await this.work.inSystem(async (store: OrganizationDeletionStore) => {
        let added: number = 0;
        for (const item of page.items) {
          const current: OrganizationDeletion = await store.deletions.lock(item.organizationId);
          const [outcome, next]: readonly [OrganizationDeletionOutcome, OrganizationDeletion] =
            current.delete(null, item.deletedAt);
          if (outcome === 'applied') {
            await store.deletions.save(next);
            added += 1;
          }
          if (next.awaitsErasure()) await store.erasures.enqueue(item.organizationId);
        }
        if (page.nextCursor !== null) await store.recovery.save(page.nextCursor);
        return added;
      }, false);
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    return { pages, recorded };
  }
  // #endregion
}
