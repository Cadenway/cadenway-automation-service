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
 * records the tombstone, starts the first erasure attempt and enqueues its job in the same
 * transaction, so the tombstone, the job and the processed event id commit together or not at all.
 * The state is held under the exclusive deletion lock of the organization, so the state change waits
 * for the admissions, fanouts and claims that read it under the shared one. An erasure whose job is
 * lost or given up is resumed by `ResumeOrganizationErasures`. Idempotent: a redelivered event finds
 * its sequence applied or the tombstone recorded.
 */
export class ApplyOrganizationDeletionEvent {
  // #region Constructor
  /** Takes the unit of work of the deletion state and the clock. */
  public constructor(
    private readonly work: OrganizationDeletionUnitOfWork,
    private readonly now: () => Date,
  ) {}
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
          if (input.deleteAt === null) throw new Error('A scheduling carries its deleteAt.');
          [outcome, next] = current.schedule(input.deletionSequence, input.deleteAt);
          break;
        case 'cancelled':
          [outcome, next] = current.cancel(input.deletionSequence);
          break;
        case 'deleted':
          [outcome, next] = current.delete(input.deletionSequence, input.occurredAt);
          break;
      }
      if (outcome !== 'applied') return { outcome, erasureEnqueued: false };
      if (!next.awaitsErasure()) {
        await store.deletions.save(next);
        return { outcome, erasureEnqueued: false };
      }
      const attempt: OrganizationDeletion = next.startErasureAttempt(this.now());
      await store.deletions.save(attempt);
      const erasureEnqueued: boolean = await store.erasures.enqueue(
        input.organizationId,
        attempt.snapshot.erasureAttempts,
      );
      return { outcome, erasureEnqueued };
    });
  }
  // #endregion
}
