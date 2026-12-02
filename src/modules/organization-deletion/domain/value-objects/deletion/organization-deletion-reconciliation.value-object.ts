/**
 * What one answer of the deletion-state lookup did to a stop: `released` started the runs again and
 * recorded the cancellation, `scheduled` recorded a newer scheduling, `fenced` recorded the terminal
 * fence of a final deletion, `kept` recorded nothing.
 */
export type OrganizationDeletionReconciliation = 'released' | 'scheduled' | 'fenced' | 'kept';
