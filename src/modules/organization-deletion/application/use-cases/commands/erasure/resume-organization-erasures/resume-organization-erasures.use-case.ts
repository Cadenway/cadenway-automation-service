import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationDeletionStore } from '../../../../models/transactions/organization-deletion-store.model.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import type { ResumeOrganizationErasuresOutput } from './resume-organization-erasures.output.js';

/**
 * Constant MAX_RESUMED
 *
 * @description
 * Erasure attempts one run starts at most; the next run takes the following ones.
 *
 * @type {number}
 */
const MAX_RESUMED: number = 100;

/**
 * Class ResumeOrganizationErasures
 *
 * @description
 * Resumes the erasures of the organizations deleted for good whose job was lost, given up or is
 * still failing: in one system transaction, each due one (the longest due first) starts a new
 * attempt, which pushes its next one back (`startErasureAttempt`), and enqueues its job with that
 * attempt number, so a dead-lettered job never blocks the next one. An erasure that keeps failing is
 * retried less and less often and never holds up the others. It runs before the read of the
 * tombstone export and whatever that read does.
 */
export class ResumeOrganizationErasures {
  // #region Constructor
  /** Takes the unit of work of the deletion state and the clock. */
  public constructor(
    private readonly work: OrganizationDeletionUnitOfWork,
    private readonly now: () => Date,
  ) {}
  // #endregion

  // #region Methods
  /** Starts the due erasure attempts. */
  public async execute(): Promise<ResumeOrganizationErasuresOutput> {
    const resumed: number = await this.work.inSystem(
      async (store: OrganizationDeletionStore): Promise<number> => {
        const due: readonly string[] = await store.deletions.listDueErasures(MAX_RESUMED);
        let started: number = 0;
        for (const organizationId of due) {
          const locked: OrganizationDeletion = await store.deletions.lock(organizationId);
          if (!locked.awaitsErasure()) continue;
          const attempt: OrganizationDeletion = locked.startErasureAttempt(this.now());
          await store.deletions.save(attempt);
          await store.erasures.enqueue(organizationId, attempt.snapshot.erasureAttempts);
          started += 1;
        }
        return started;
      },
      false,
    );
    return { resumed };
  }
  // #endregion
}
