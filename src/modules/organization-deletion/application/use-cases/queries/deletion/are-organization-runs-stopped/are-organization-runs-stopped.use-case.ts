import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationDeletionStore } from '../../../../models/transactions/organization-deletion-store.model.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import type { AreOrganizationRunsStoppedInput } from './are-organization-runs-stopped.input.js';

/**
 * Class AreOrganizationRunsStopped
 *
 * @description
 * Whether the runs of the rules of the organization are stopped: from the application of
 * `organization.deletion-scheduled.v1` until a newer `organization.deletion-cancelled.v1`, and for
 * good from `organization.deleted.v1` (the `x-consumers` entry of automation-service in
 * `asyncapi/organization-service.yaml`). It reads in the tenant transaction of the organization,
 * joining the one already open (the admission of a trigger, the enqueue of a fanout, the claim of an
 * execution), under the shared deletion lock of the organization until that transaction commits,
 * even before any deletion event reached it, so a deletion event applied meanwhile waits for it.
 */
export class AreOrganizationRunsStopped {
  // #region Constructor
  /** Takes the unit of work of the deletion state. */
  public constructor(private readonly work: OrganizationDeletionUnitOfWork) {}
  // #endregion

  // #region Methods
  /** Reads the runs state of the organization. */
  public execute(input: AreOrganizationRunsStoppedInput): Promise<boolean> {
    return this.work.inTenant(async (store: OrganizationDeletionStore): Promise<boolean> => {
      const state: OrganizationDeletion | null = await store.deletions.find(
        input.organizationId,
        'share',
      );
      return state?.snapshot.runsStopped === true;
    });
  }
  // #endregion
}
