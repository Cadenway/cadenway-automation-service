/**
 * Why a claimant recorded a skip instead of executing.
 *
 * `quota.automation-runs-exceeded`: Billing reported the organization's monthly automation run
 * allowance as used up (`asyncapi/automation-service.yaml` of `@cadenway/contracts`).
 */
export type AutomationRunSkipReason = 'quota.automation-runs-exceeded';
