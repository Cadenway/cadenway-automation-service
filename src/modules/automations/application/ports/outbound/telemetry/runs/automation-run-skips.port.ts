import type { AutomationRunSkipReason } from '../../../../models/runs/automation-run-skip-reason.model.js';
import type { AutomationRun } from '../../../../models/runs/automation-run.model.js';

/** Reports committed skips to logs and metrics only; no contract carries a skipped execution. */
export interface AutomationRunSkips {
  // #region Properties
  /** Called once, after the skip outcome of the run has been committed. */
  readonly recorded: (run: AutomationRun, reason: AutomationRunSkipReason) => void;
  // #endregion
}
