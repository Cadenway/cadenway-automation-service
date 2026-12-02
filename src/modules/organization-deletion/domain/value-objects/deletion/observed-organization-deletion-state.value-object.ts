/**
 * The deletion state organization-service answered for one organization to
 * `POST /internal/v1/organization-deletion-states/lookup` ("Reconciliation of the stops" of
 * `asyncapi/organization-service.yaml`): `active` with the sequence of its last cancellation (`0`
 * before any transition), `pending-deletion` with the sequence and `deleteAt` of its scheduling, or
 * `deleted` with the sequence of its final deletion, `null` when its tombstone predates the sequence.
 */
export type ObservedOrganizationDeletionState =
  | { readonly status: 'active'; readonly deletionSequence: number }
  | {
      readonly status: 'pending-deletion';
      readonly deletionSequence: number;
      readonly deleteAt: Date;
    }
  | { readonly status: 'deleted'; readonly deletionSequence: number | null };
