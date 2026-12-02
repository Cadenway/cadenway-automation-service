import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationDeletionOutcome } from '../../../../../domain/value-objects/deletion/organization-deletion-outcome.value-object.js';
import type { OrganizationDeletionStore } from '../../../../models/transactions/organization-deletion-store.model.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import type { ApplyOrganizationDeletionEventInput } from './apply-organization-deletion-event.input.js';
import type { ApplyOrganizationDeletionEventOutput } from './apply-organization-deletion-event.output.js';

/**
 * Class ApplyOrganizationDeletionEvent
 *
 * @description
 * Applies a deletion event of organization-service to the deletion state of its organization, in
 * the tenant transaction the deduplicator of the kit opened for the event: the state row is locked,
 * the transition of `OrganizationDeletion` decides by `deletionSequence`, and a final deletion
 * records the tombstone and enqueues the erasure job in the same transaction, so the tombstone, the
 * job and the processed event id commit together or not at all. A final deletion that finds the
 * tombstone of a still unfinished erasure enqueues the job again (a no-op while its row is kept),
 * so a redelivery heals a lost job. Idempotent: a redelivered event finds its sequence applied.
 */
export class ApplyOrganizationDeletionEvent {
  // #region Constructor
  /** Takes the unit of work of the deletion state. */
  public constructor(private readonly work: OrganizationDeletionUnitOfWork) {}
  // #endregion

  // #region Methods
  /** Applies the event. */
  public execute(
    input: ApplyOrganizationDeletionEventInput,
  ): Promise<ApplyOrganizationDeletionEventOutput> {
    return this.work.inTenant(async (store: OrganizationDeletionStore) => {
      const current: OrganizationDeletion = await store.deletions.lock(input.organizationId);
      let outcome: OrganizationDeletionOutcome;
      let next: OrganizationDeletion;
      switch (input.kind) {
        case 'scheduled':
          [outcome, next] = current.schedule(input.deletionSequence);
          break;
        case 'cancelled':
          [outcome, next] = current.cancel(input.deletionSequence);
          break;
        case 'deleted':
          [outcome, next] = current.delete(input.deletionSequence, input.occurredAt);
          break;
      }
      if (outcome === 'applied') await store.deletions.save(next);
      const erasureEnqueued: boolean = next.awaitsErasure()
        ? await store.erasures.enqueue(input.organizationId)
        : false;
      return { outcome, erasureEnqueued };
    });
  }
  // #endregion
}
