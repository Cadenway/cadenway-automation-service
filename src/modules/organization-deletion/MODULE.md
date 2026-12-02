# Organization deletion

## Purpose

Follows the deletion of organizations by organization-service, per the `x-consumers` entry of
automation-service in `asyncapi/organization-service.yaml`:

- the deletion state of each organization by `deletionSequence`: its runs stopped from a
  scheduling until a newer cancellation, and its tombstone;
- the erasure of the rules, their run history and execution claims, the trigger budget, the
  waiting trigger jobs and the kit's tenant rows of an organization deleted for good;
- the recovery of the deletions missed from `GET /internal/v1/deleted-organizations`.

It does not own the rules or the runs (`automations` module) and cuts no access: the membership
proof of organization-service refuses an organization from the commit of its scheduling.

## Public entry points

| Entry point                                     | Consumers   |
| ----------------------------------------------- | ----------- |
| `public/deletion/are-organization-runs-stopped` | automations |
| `organization-deletion.module`                  | automations |

## Owned tables

| Table                            | Scope and data                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `organization_deletions`         | Organization, highest applied `deletionSequence`, runs stopped, tombstone, erasure attempts, next attempt and end |
| `organization_deletion_recovery` | One row without organization: the cursor of the tombstone export and the full scan times                          |

`organization_deletions` uses forced row-level security; the recovery writes it in system
transactions. The tombstone is never removed.

## API

None. It calls `GET /internal/v1/deleted-organizations` of organization-service
(`listDeletedOrganizationsInternal`) as the system actor `automation-service`, without organization
or scope, 100 tombstones per page.

## Events emitted

None. The erasure emits no `automation.executed.v1`.

## Events consumed

Only while `AUTOMATION_ORGANIZATION_DELETION_ENABLED` is on:

| Event                                | Durable consumer                                      |
| ------------------------------------ | ----------------------------------------------------- |
| `organization.deletion-scheduled.v1` | `automation-service__organization-deletion-scheduled` |
| `organization.deletion-cancelled.v1` | `automation-service__organization-deletion-cancelled` |
| `organization.deleted.v1`            | `automation-service__organization-deleted`            |

## Invariants

- A scheduling or a cancellation changes the state only when its `deletionSequence` is greater
  than the highest applied; an older one is ignored.
- While the runs of an organization are stopped, the automations module acknowledges its Task
  triggers without recording anything that would later execute: no fanout job at admission, no
  action job from a queued page, and no claim or action from a queued action job, which completes
  `ignored`. A claimant reads the state again right before its action and gives its lease up
  without acting when the runs stopped meanwhile. A newer cancellation starts the runs again for
  the triggers that follow.
- `organization.deleted.v1`, or a tombstone of the export, is final whatever the sequence applied:
  it stops the runs for good, records the tombstone, and every later deletion event of the
  organization is dropped.
- Nothing is erased without a tombstone. The erasure ends only when a batch finds no waiting or
  running job of the organization in the trigger and receipt queues, no row in `automation_runs`,
  `automation_rules`, `automation_trigger_budget`, `idempotency_keys` and `event_versions`, and no
  `failed` row (parked for good by the relay) in `outbox_events`; a running trigger job makes the
  attempt fail and retry. Pending and sent outbox rows stay for the relay and the kit's retention.
- Each erasure attempt that starts pushes the next one back (5 minutes, doubling, at most 6 hours);
  each run of the recovery first resumes the due ones, longest due first, with a new job per attempt,
  so an erasure whose job was given up resumes, and one that keeps failing never starves the others.
- Between full scans the recovery goes on from the stored cursor; a full scan from the first page
  starts when the last one began a day ago or more, and at once when organization-service refuses the
  stored cursor.

## Transactions

Each deletion event applies in the tenant transaction the kit's deduplicator opens for it: the
state, the first erasure attempt and its job of a final deletion (`automation.erase-organization`,
occurrence key `erase:<attempt>`) and the processed event id commit together. The state is fenced
by a transaction-scoped advisory lock of the organization, which exists before its row does: the
deletion events and the recovery take it exclusive; the admission of a trigger, the enqueue of a
fanout and the claim of an execution read the runs state under it shared, in their own transaction,
so a deletion event applied meanwhile waits for them, and they see it once it commits. The erasure job removes 500 rows of one table, or 500 waiting jobs, per tenant
transaction; a failed batch rolls back alone and the retry resumes from what is left.
`automation.recover-deleted-organizations` runs every ten minutes: it first resumes up to 100 due
erasures in one system transaction, then, whatever that did, reads each page outside any
transaction and records its tombstones, their erasure jobs and the position reached in one system
transaction, at most 20 pages per run.

## Decisions

- The erasure and recovery workers are registered whatever the switch says, so turning it off
  never strands a started erasure; the recovery schedule exists only while it is on.
- The cursor moves only to a page's next one, so the last page is read again at the next run,
  harmlessly. A tombstone can commit behind the stored cursor, hence the daily full scan.
- Enabling the deletion requires `ORGANIZATION_SERVICE_URL` and `INTERNAL_TOKEN_PRIVATE_JWK`.
