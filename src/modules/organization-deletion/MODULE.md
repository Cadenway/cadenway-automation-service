# Organization deletion

## Purpose

Follows the deletion of organizations by organization-service, per the `x-consumers` entry of
automation-service in `asyncapi/organization-service.yaml`:

- the deletion state of each organization by `deletionSequence`: its runs stopped from a
  scheduling until a newer cancellation, the terminal fence of a final deletion observed before
  its tombstone, and its tombstone;
- the erasure of the rules, their run history and execution claims, the trigger budget, the
  waiting trigger jobs and the kit's tenant rows of an organization deleted for good;
- the recovery of the deletions missed from `GET /internal/v1/deleted-organizations`;
- the reconciliation of the stops with organization-service ("Reconciliation of the stops" of
  `asyncapi/organization-service.yaml`), after each full scan of that export.

It does not own the rules or the runs (`automations` module) and cuts no access: the membership
proof of organization-service refuses an organization from the commit of its scheduling.

## Public entry points

| Entry point                                     | Consumers   |
| ----------------------------------------------- | ----------- |
| `public/deletion/are-organization-runs-stopped` | automations |
| `organization-deletion.module`                  | automations |

## Owned tables

| Table                            | Scope and data                                                                                                                                                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organization_deletions`         | Organization, highest applied `deletionSequence`, runs stopped with their `deleteAt`, terminal fence, last reconciliation whose export listed it, tombstone, erasure attempts, next attempt and end                                 |
| `organization_deletion_recovery` | One row without organization: the cursor of the tombstone export, the full scan times, and the reconciliation due (its scan, its cursor in the pending-deletion export, whether that export ended, the last organization confirmed) |

`organization_deletions` uses forced row-level security; the recovery writes it in system
transactions. The tombstone is never removed.

## API

None. It calls, as the system actor `automation-service`, without organization or scope, these
routes of organization-service:

- `GET /internal/v1/deleted-organizations` (`listDeletedOrganizationsInternal`), 100 tombstones per
  page;
- `GET /internal/v1/pending-organization-deletions` (`listPendingOrganizationDeletionsInternal`),
  100 pending deletions per page;
- `POST /internal/v1/organization-deletion-states/lookup` (`getOrganizationDeletionStatesInternal`),
  100 organizations per call.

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
  than the highest applied; an older one is ignored. After the terminal fence, both are dropped
  whatever their sequence; the tombstone still applies.
- While the runs of an organization are stopped, the automations module acknowledges its Task
  triggers without recording anything that would later execute: no fanout job at admission, no
  action job from a queued page, and no claim or action from a queued action job, which completes
  `ignored`. A claimant reads the state again right before its action and gives its lease up
  without acting when the runs stopped meanwhile. A newer cancellation starts the runs again for
  the triggers that follow.
- A missed scheduling or cancellation is reconciled with organization-service after each full scan
  of the tombstone export, never from the absence of a tombstone:
  1. every scheduling of the pending-deletion export newer than the applied sequence applies as a
     missed `organization.deletion-scheduled.v1`, recording its `deleteAt` and sequence, so a late
     cancellation of an older deletion is stale;
  2. once that export is read to its end, each stop it did not list and without tombstone or fence
     is confirmed with the lookup: `active` with a sequence at least the applied one releases the
     stop and records that sequence as the cancellation; `pending-deletion` with a greater sequence
     applies as its scheduling; `deleted` keeps the stop and records the terminal fence
     (`final_deletion_observed`, with `final_deletion_sequence` when not `null`) without the
     tombstone or the erasure, which only `organization.deleted.v1` or the tombstone export bring;
     anything else, `unknown` included (logged as an anomaly), records nothing. When an event
     released the stop between the lookup and its transaction, that event wins and a `deleted`
     answer records nothing: no stop is left to keep, and the tombstone stops the runs.
- Every stop without tombstone keeps its `deleteAt` (`stop_delete_at`), fenced or not, as the check
  of `0007` requires since the table exists: there is no stop without `deleteAt` to reconcile.
- A reconciliation that cannot read organization-service to the end (an error, a `404` of a release
  that does not serve the routes yet, a `503`) keeps every remaining stop and stays due where it
  stood: the next run goes on from the stored cursor of the export, or in step 2 after the last
  organization confirmed once the export ended. A reconciliation completes only when step 2 reaches
  the last open stop. It applies the state only and sends nothing.
- `organization.deleted.v1`, or a tombstone of the export, is final whatever the sequence applied:
  it stops the runs for good, records the tombstone, and every later deletion event of the
  organization is dropped.
- Nothing is erased without a tombstone. The erasure ends only when a batch finds no job of the
  organization in the trigger and receipt queues and their dead letters, and no row in
  `automation_runs`, `automation_rules`, `automation_trigger_budget`, `idempotency_keys`,
  `event_versions` and `outbox_events`. It erases outbox rows once the relay settled them (`sent`
  or `failed`). While a trigger job of the organization runs or one of its outbox rows is `pending`
  or `leased`, the attempt fails and retries. Its final pass looks for that open work first, then
  again at the finished jobs, every table and the settled rows, so a job finishing or a row settled
  during the pass is still erased. Job scans are bounded by the organization: by `group_id` in the
  grouped trigger queue (the index of pg-boss on running grouped jobs), by the envelope elsewhere.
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
so a deletion event applied meanwhile waits for them, and they see it once it commits. The erasure
job removes 500 rows of one table, or 500 waiting jobs, per tenant
transaction; a failed batch rolls back alone and the retry resumes from what is left.
`automation.recover-deleted-organizations` runs every ten minutes: it first resumes up to 100 due
erasures in one system transaction, then, whatever that did, reads each page outside any
transaction and records its tombstones, their erasure jobs and the position reached in one system
transaction, at most 20 pages per run. The page that finishes a full scan also makes a
reconciliation of the stops due in its transaction, identified by the start of that scan, unless
one of a newer scan is already due; a newer one restarts from the first page of the
pending-deletion export. Then, while one is due, the run reads at most 10 pages of that export from
the stored cursor, each outside any transaction, and applies its schedulings, marks the
organizations listed (`pending_listed_scan_at`) and stores the next cursor in one system transaction
per page. Once the export ended, it reads the open stops not listed 100 at a time, after the last
organization confirmed, looks each batch up outside any transaction, and applies each answer in a
system transaction of its own, under the exclusive lock of the organization and with an update
conditional on the applied sequence, the fence and the absence of tombstone it read, so an event
applied meanwhile wins; after each batch it stores its last organization, at most 20 lookups per
run. The reconciliation still due when the read of the tombstones fails goes on all the same, and
the job then reports that failure. Every write of the
progress, and the clearing of a complete reconciliation, is an update conditional on the scan that
identifies it, touching neither the tombstone cursor nor a newer reconciliation an overlapping run
made due.

## Decisions

- The erasure and recovery workers are registered whatever the switch says, so turning it off
  never strands a started erasure; the recovery schedule exists only while it is on.
- The cursor moves only to a page's next one, so the last page is read again at the next run,
  harmlessly. A tombstone can commit behind the stored cursor, hence the daily full scan.
- Enabling the deletion requires `ORGANIZATION_SERVICE_URL` and `INTERNAL_TOKEN_PRIVATE_JWK`.
- The reconciliation replaced the release of a stop by a full scan without tombstone a day after its
  `deleteAt`: the final deletion may be late, so only organization-service's answer releases a stop.
  `stop_delete_at` is kept and now only records the `deleteAt`.
- The fence invariants live in the domain, not in a database constraint, so `0008` adds no
  constraint a write of the previous release could break; the previous release loads every row this
  one writes, since a stop always keeps its `deleteAt`.
- **Rollback floor**: once the organization deletion has been enabled, this release is the minimum
  rollback target. The previous release ignores the terminal fence: it would apply a late
  cancellation to a fenced stop, and its elapsed-time release would start the runs of a fenced
  organization a day after its `deleteAt`. Roll back freely before the deletion is ever enabled;
  after, roll forward only.
- **Enable order**: deploy this release everywhere before organization-service turns
  `ORGANIZATION_DELETION_ENABLED` on, and before `AUTOMATION_ORGANIZATION_DELETION_ENABLED` is turned
  on here.
