import type { AreOrganizationRunsStopped } from '../../../../organization-deletion/public/deletion/are-organization-runs-stopped.js';
import type { AutomationOrganizationActivity } from '../../../application/ports/outbound/deletion/runs/automation-organization-activity.port.js';

/** `AutomationOrganizationActivity` on the public runs state of the organization-deletion module. */
export class OrganizationDeletionActivityAdapter implements AutomationOrganizationActivity {
  // #region Constructor
  /** Binds the public query of the organization-deletion module. */
  public constructor(private readonly query: Pick<AreOrganizationRunsStopped, 'execute'>) {}
  // #endregion

  // #region Methods
  /** Reads the runs state of the organization, in lower case. */
  public areRunsStopped(organizationId: string): Promise<boolean> {
    return this.query.execute({ organizationId: organizationId.toLowerCase() });
  }
  // #endregion
}
