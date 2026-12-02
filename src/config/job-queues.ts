import type { JobQueueDeclaration } from '@cadenway/nest-jobs/provisioning';

/** Retains abandoned work beyond the action window so a resumed worker can dead-letter it. */
export const AUTOMATION_TASK_TRIGGER_QUEUE = {
  name: 'automation.dispatch-task-trigger',
  retryLimit: 4,
  retryDelaySeconds: 15,
  retryDelayMaxSeconds: 120,
  expireInSeconds: 30,
  retentionSeconds: 48 * 60 * 60,
  organizationConcurrency: 1,
} as const satisfies JobQueueDeclaration;

/** Deletes expired API receipts in bounded system transactions. */
export const AUTOMATION_PURGE_RECEIPTS_QUEUE = {
  name: 'automation.purge-idempotency-receipts',
  retryLimit: 0,
  expireInSeconds: 30,
} as const satisfies JobQueueDeclaration;

/**
 * Erases every tenant table and the waiting trigger jobs of an organization deleted for good
 * (`EraseOrganization` of the organization-deletion module). It is enqueued with its tombstone, once
 * per organization (occurrence key `erase`), and each attempt resumes from what is left: a batch
 * removes at most 500 rows of one table in its own tenant transaction.
 */
export const AUTOMATION_ERASE_ORGANIZATION_QUEUE = {
  name: 'automation.erase-organization',
  retryLimit: 8,
  retryDelaySeconds: 30,
  retryDelayMaxSeconds: 3_600,
  expireInSeconds: 900,
} as const satisfies JobQueueDeclaration;

/**
 * System-only recovery of missed deletions: every ten minutes, while
 * `AUTOMATION_ORGANIZATION_DELETION_ENABLED` is on, it pages the tombstone export of
 * organization-service from the stored cursor, at most 20 pages per run.
 */
export const AUTOMATION_RECOVER_DELETED_ORGANIZATIONS_QUEUE = {
  name: 'automation.recover-deleted-organizations',
  retryLimit: 0,
  expireInSeconds: 300,
} as const satisfies JobQueueDeclaration;

export const jobQueues = [
  AUTOMATION_TASK_TRIGGER_QUEUE,
  AUTOMATION_PURGE_RECEIPTS_QUEUE,
  AUTOMATION_ERASE_ORGANIZATION_QUEUE,
  AUTOMATION_RECOVER_DELETED_ORGANIZATIONS_QUEUE,
] as const;
