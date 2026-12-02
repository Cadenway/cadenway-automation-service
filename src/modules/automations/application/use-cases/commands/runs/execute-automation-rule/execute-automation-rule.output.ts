/**
 * Outcome of processing one event for one rule.
 *
 * `skipped` means the claimant recorded a skip because the monthly automation run allowance was
 * used up: no action was applied and no execution fact was published.
 */
export type ExecuteAutomationRuleOutput =
  | Readonly<{ status: 'ignored' }>
  | Readonly<{ status: 'applied' | 'no_op' | 'skipped'; runId: string }>;
