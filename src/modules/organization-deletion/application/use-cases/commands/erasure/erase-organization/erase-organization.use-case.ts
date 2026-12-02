import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationErasureBatch } from '../../../../models/erasure/organization-erasure-batch.model.js';
import type { OrganizationDeletionStore } from '../../../../models/transactions/organization-deletion-store.model.js';
import type { OrganizationDataEraser } from '../../../../ports/outbound/persistence/erasure/organization-data-eraser.port.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import type { EraseOrganizationInput } from './erase-organization.input.js';
import type { EraseOrganizationOutput } from './erase-organization.output.js';

/**
 * Class EraseOrganization
 *
 * @description
 * The work of an `automation.erase-organization` job: erases the rules, their run history and
 * execution claims, the trigger budget, the waiting trigger jobs and every other tenant row of an
 * organization deleted for good (`organization.deleted.v1`, the `x-consumers` entry of
 * automation-service in `asyncapi/organization-service.yaml`), batch after batch, each batch in a
 * tenant transaction of its own, and emits no event: no `automation.executed.v1` in particular.
 *
 * It erases nothing without the tombstone of the organization. It stops only when a batch finds
 * nothing left, never on a short batch, and fails while a trigger job of the organization still runs
 * or the relay has not settled one of its outbox rows (the retry erases what is left then), and starts no batch once its signal aborted. A failed batch
 * rolls back alone; the retry resumes from what is left, so a run after a crash, a second job or
 * a run after the end changes nothing more. It then records the end of
 * the erasure on the tombstone, which is kept for good.
 */
export class EraseOrganization {
  // #region Constructor
  /** Takes the unit of work of the deletion state, the eraser and the clock. */
  public constructor(
    private readonly work: OrganizationDeletionUnitOfWork,
    private readonly eraser: OrganizationDataEraser,
    private readonly now: () => Date,
  ) {}
  // #endregion

  // #region Methods
  /** Erases what is left of the organization. */
  public async execute(input: EraseOrganizationInput): Promise<EraseOrganizationOutput> {
    const { organizationId } = input;
    const state: OrganizationDeletion | null = await this.work.inTenant(
      (store: OrganizationDeletionStore) => store.deletions.find(organizationId, 'none'),
    );
    if (state?.isDeleted() !== true) return { outcome: 'not-deleted' };
    let batches: number = 0;
    let rows: number = 0;
    for (;;) {
      input.signal?.throwIfAborted();
      const batch: OrganizationErasureBatch = await this.eraser.eraseBatch(organizationId);
      if (batch.outcome === 'none-left') break;
      if (batch.outcome === 'busy') {
        // The job fails and its retry, or the next resumed attempt, finishes the erasure.
        throw new Error(
          'The erasure waits for running trigger jobs or unsettled outbox rows of the organization.',
        );
      }
      batches += 1;
      rows += batch.rows;
    }
    await this.work.inTenant(async (store: OrganizationDeletionStore): Promise<void> => {
      const locked: OrganizationDeletion = await store.deletions.lock(organizationId);
      const erased: OrganizationDeletion = locked.finishErasure(this.now());
      if (erased !== locked) await store.deletions.save(erased);
    });
    return { outcome: 'erased', batches, rows };
  }
  // #endregion
}
