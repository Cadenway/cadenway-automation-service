/**
 * Monthly automation run allowance of an organization as last reported by Billing.
 *
 * `exceeded` carries the end of the UTC month it describes: it decides a skip only before that
 * instant. `unavailable` means no current status could be obtained; the caller fails open and
 * executes.
 */
export type AutomationRunsQuotaStatus =
  | Readonly<{ kind: 'available' }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'exceeded'; periodEnd: Date }>;
