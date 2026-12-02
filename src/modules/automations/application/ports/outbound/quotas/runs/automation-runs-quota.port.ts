import type { AutomationRunsQuotaStatus } from '../../../../models/runs/automation-runs-quota-status.model.js';

/** Reads whether an organization has used up its monthly automation run allowance. */
export interface AutomationRunsQuota {
  // #region Properties
  /**
   * Returns the status for the organization, possibly kept for up to a minute. Never rejects for
   * an unavailable Billing: it resolves `unavailable` instead. Rejects only when cancelled.
   */
  readonly status: (
    organizationId: string,
    signal?: AbortSignal,
  ) => Promise<AutomationRunsQuotaStatus>;
  // #endregion
}
