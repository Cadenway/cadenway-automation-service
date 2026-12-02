import type { AutomationOrganizationActivity } from '../../../../ports/outbound/deletion/runs/automation-organization-activity.port.js';
import type { AutomationTriggerJobs } from '../../../../ports/outbound/jobs/runs/automation-trigger-jobs.port.js';
import type { AdmitAutomationTaskTriggerInput } from './admit-automation-task-trigger.input.js';

/** Reserves durable fanout for a Task fact without opening any external connection. */
export class AdmitAutomationTaskTrigger {
  // #region Constructor
  /** Binds the transaction-aware queue and the runs state of the organizations. */
  public constructor(
    private readonly jobs: AutomationTriggerJobs,
    private readonly activity: AutomationOrganizationActivity,
  ) {}
  // #endregion

  // #region Methods
  /**
   * Ignores rule-generated events and the triggers of an organization whose runs are stopped by its
   * deletion (acknowledged, nothing recorded), and commits one initial page for every other one.
   */
  public async execute(input: AdmitAutomationTaskTriggerInput): Promise<void> {
    const { organizationId, source, signal } = input;
    signal.throwIfAborted();
    if (source.trigger.actorType === 'automation') return;
    if (await this.activity.areRunsStopped(organizationId)) return;
    await this.jobs.enqueue(organizationId, [{ kind: 'page', source, after: null }], signal);
  }
  // #endregion
}
