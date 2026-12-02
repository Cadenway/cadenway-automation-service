import { Logger } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';

import type { AutomationRunSkipReason } from '../../../application/models/runs/automation-run-skip-reason.model.js';
import type { AutomationRun } from '../../../application/models/runs/automation-run.model.js';
import type { AutomationRunSkips } from '../../../application/ports/outbound/telemetry/runs/automation-run-skips.port.js';

const skippedRuns = metrics.getMeter('automation-service').createCounter('automation.run.skipped', {
  description: 'Automation executions recorded as skipped, by reason.',
});

/**
 * Logs and counts committed skips. The metric label is the bounded reason only; the log carries
 * the execution, rule and organization identifiers, never task content.
 */
export class AutomationRunSkipsTelemetry implements AutomationRunSkips {
  // #region Properties
  /** Structured logger routed through the kit's pino logger. */
  private readonly logger = new Logger(AutomationRunSkipsTelemetry.name);
  // #endregion

  // #region Methods
  /** Reports one skip after its outcome was committed. */
  public recorded(run: AutomationRun, reason: AutomationRunSkipReason): void {
    skippedRuns.add(1, { reason });
    this.logger.log({
      msg: 'Automation execution skipped.',
      reason,
      organizationId: run.organizationId,
      ruleId: run.ruleId,
      executionId: run.id,
    });
  }
  // #endregion
}
