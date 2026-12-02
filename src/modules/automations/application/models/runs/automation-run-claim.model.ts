import type { AutomationRun } from './automation-run.model.js';

/**
 * A pending execution leased by one delivery of its trigger.
 *
 * Only the holder of the current lease token may record a decision or an outcome. A delivery
 * whose token was replaced by a takeover after the lease expired commits nothing.
 */
export interface AutomationRunClaim {
  // #region Properties
  /** The claimed execution as read when the lease was granted. */
  readonly run: AutomationRun;

  /** Token fencing every later write of this claimant. */
  readonly leaseToken: string;
  // #endregion
}
