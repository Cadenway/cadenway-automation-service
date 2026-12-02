/**
 * One deletion event of organization-service (`asyncapi/organization-service.yaml`), reduced to
 * what orders it: which transition, the organization of its envelope in lower case, its
 * `deletionSequence` and when it was committed.
 */
export interface ApplyOrganizationDeletionEventInput {
  // #region Properties
  /** `organization.deletion-scheduled.v1`, `organization.deletion-cancelled.v1` or `organization.deleted.v1`. */
  readonly kind: 'scheduled' | 'cancelled' | 'deleted';

  /** The organization, in lower case: the one of the tenant transaction of the event. */
  readonly organizationId: string;

  /** The `deletionSequence` of the event. */
  readonly deletionSequence: number;

  /** The `occurredAt` of the event: the time of the tombstone for a final deletion. */
  readonly occurredAt: Date;

  /** The `deleteAt` of a scheduling, `null` for the other two events. */
  readonly deleteAt: Date | null;
  // #endregion
}
