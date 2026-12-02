import {
  eventSchemas,
  ORGANIZATION_DELETED_V1,
  ORGANIZATION_DELETION_CANCELLED_V1,
  ORGANIZATION_DELETION_SCHEDULED_V1,
} from '@cadenway/contracts/events/organization-service';
import type {
  OrganizationDeletedV1,
  OrganizationDeletionCancelledV1,
  OrganizationDeletionScheduledV1,
} from '@cadenway/contracts/events/organization-service';
import type { EventConsumers, EventContext, EventRedelivery } from '@cadenway/nest-messaging';
import type { OnApplicationBootstrap } from '@nestjs/common';

import type { ApplyOrganizationDeletionEventInput } from '../../../../application/use-cases/commands/deletion/apply-organization-deletion-event/apply-organization-deletion-event.input.js';
import type { ApplyOrganizationDeletionEvent } from '../../../../application/use-cases/commands/deletion/apply-organization-deletion-event/apply-organization-deletion-event.use-case.js';

/** A deletion event of organization-service, as the three payloads share it. */
type DeletionEvent =
  OrganizationDeletionScheduledV1 | OrganizationDeletionCancelledV1 | OrganizationDeletedV1;

/**
 * Class OrganizationDeletionEventsHandler
 *
 * @description
 * Subscribes the deletion state to the three deletion events of organization-service
 * (`asyncapi/organization-service.yaml`), one durable consumer of `EVENTS` each, filtered on its
 * subject: `automation-service__organization-deletion-scheduled`,
 * `automation-service__organization-deletion-cancelled` and `automation-service__organization-deleted`.
 * The handler names are those the NATS grants of the `automation` user allow (cadenway-ops): they
 * must not change. Nothing subscribes while `AUTOMATION_ORGANIZATION_DELETION_ENABLED` is off.
 *
 * Each consumer keeps the default `deliverPolicy: 'all'`; the deduplicator of the kit applies each
 * event id once in the tenant transaction of its organization, which
 * `ApplyOrganizationDeletionEvent` joins. A failure is retried on `redelivery` (about 25 h 43 min):
 * a final deletion given up would leave the data of the organization in place until the recovery
 * of missed deletions finds it.
 */
export class OrganizationDeletionEventsHandler implements OnApplicationBootstrap {
  // #region Constructor
  /** Binds the consumers, the use case, the redelivery schedule and the switch. */
  public constructor(
    private readonly consumers: Pick<EventConsumers, 'subscribe'>,
    private readonly apply: Pick<ApplyOrganizationDeletionEvent, 'execute'>,
    private readonly redelivery: EventRedelivery,
    private readonly enabled: boolean,
  ) {}
  // #endregion

  // #region Methods
  /** Registers the three consumers once the application has bootstrapped, when enabled. */
  public async onApplicationBootstrap(): Promise<void> {
    if (!this.enabled) return;
    await this.consumers.subscribe({
      handler: 'organization-deletion-scheduled',
      schemas: eventSchemas,
      event: ORGANIZATION_DELETION_SCHEDULED_V1,
      redelivery: this.redelivery,
      handle: (payload: OrganizationDeletionScheduledV1, context: EventContext) =>
        this.handle('scheduled', payload, context),
    });
    await this.consumers.subscribe({
      handler: 'organization-deletion-cancelled',
      schemas: eventSchemas,
      event: ORGANIZATION_DELETION_CANCELLED_V1,
      redelivery: this.redelivery,
      handle: (payload: OrganizationDeletionCancelledV1, context: EventContext) =>
        this.handle('cancelled', payload, context),
    });
    await this.consumers.subscribe({
      handler: 'organization-deleted',
      schemas: eventSchemas,
      event: ORGANIZATION_DELETED_V1,
      redelivery: this.redelivery,
      handle: (payload: OrganizationDeletedV1, context: EventContext) =>
        this.handle('deleted', payload, context),
    });
  }

  /** Maps a validated payload to the use case input, ids in lower case. */
  private async handle(
    kind: ApplyOrganizationDeletionEventInput['kind'],
    payload: DeletionEvent,
    context: EventContext,
  ): Promise<void> {
    context.signal.throwIfAborted();
    await this.apply.execute({
      kind,
      organizationId: payload.organizationId.toLowerCase(),
      deletionSequence: payload.deletionSequence,
      occurredAt: new Date(payload.occurredAt),
      deleteAt: 'deleteAt' in payload ? new Date(payload.deleteAt) : null,
    });
  }
  // #endregion
}
