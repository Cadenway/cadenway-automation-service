/**
 * Monthly automation run allowance of an organization as last reported by Billing.
 *
 * `unavailable` means no status could be obtained; the caller fails open and executes.
 */
export type AutomationRunsQuotaStatus = 'available' | 'exceeded' | 'unavailable';
