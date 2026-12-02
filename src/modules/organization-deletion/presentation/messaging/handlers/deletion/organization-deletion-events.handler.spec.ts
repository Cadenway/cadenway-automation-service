import type { EventContext, EventRedelivery } from '@cadenway/nest-messaging';
import { describe, expect, it, vi } from 'vitest';

import { OrganizationDeletionEventsHandler } from './organization-deletion-events.handler.js';

const redelivery: EventRedelivery = { delaysMs: [1_000], maxDeliveries: 2 };
const context = { signal: new AbortController().signal, deliveryCount: 1 } as EventContext;

/** A subscription as the handler registers it, reduced to what the test drives. */
interface Registered {
  // #region Properties
  /** The durable handler name. */
  readonly handler: string;

  /** The event name. */
  readonly event: string;

  /** The redelivery schedule. */
  readonly redelivery?: EventRedelivery;

  /** The handler of a delivery. */
  readonly handle: (payload: unknown, context: EventContext) => Promise<void>;
  // #endregion
}

function fixture(enabled: boolean) {
  const subscriptions: Registered[] = [];
  const subscribe = vi.fn((subscription: unknown): Promise<void> => {
    subscriptions.push(subscription as Registered);
    return Promise.resolve();
  });
  const execute = vi.fn().mockResolvedValue({ outcome: 'applied' });
  const handler = new OrganizationDeletionEventsHandler(
    { subscribe },
    { execute },
    redelivery,
    enabled,
  );
  return { handler, subscribe, subscriptions, execute };
}

describe('OrganizationDeletionEventsHandler', () => {
  it('subscribes nothing while the organization deletion is disabled', async () => {
    const { handler, subscribe } = fixture(false);

    await handler.onApplicationBootstrap();

    expect(subscribe).not.toHaveBeenCalled();
  });

  it('registers the three durable consumers with their granted names and maps each payload', async () => {
    const { handler, subscriptions, execute } = fixture(true);

    await handler.onApplicationBootstrap();

    expect(subscriptions.map(({ handler: name, event }) => [name, event])).toEqual([
      ['organization-deletion-scheduled', 'organization.deletion-scheduled.v1'],
      ['organization-deletion-cancelled', 'organization.deletion-cancelled.v1'],
      ['organization-deleted', 'organization.deleted.v1'],
    ]);
    expect(subscriptions.every((entry) => entry.redelivery === redelivery)).toBe(true);
    const payload = {
      organizationId: '019A5F3C-8D2E-7C4A-9B1F-3E5D7A9C1B2F',
      deletionSequence: 3,
      occurredAt: '2027-01-01T10:00:05Z',
    };
    const [scheduled, ...others] = subscriptions;
    await scheduled?.handle({ ...payload, deleteAt: '2027-01-31T10:00:05Z' }, context);
    for (const subscription of others) await subscription.handle(payload, context);
    expect(execute.mock.calls.map(([input]) => input as unknown)).toEqual(
      ['scheduled', 'cancelled', 'deleted'].map((kind) => ({
        kind,
        organizationId: '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b2f',
        deletionSequence: 3,
        occurredAt: new Date('2027-01-01T10:00:05Z'),
        deleteAt: kind === 'scheduled' ? new Date('2027-01-31T10:00:05Z') : null,
      })),
    );
  });

  it('applies nothing for a delivery abandoned before it started', async () => {
    const { handler, subscriptions, execute } = fixture(true);
    await handler.onApplicationBootstrap();
    const aborted = { signal: AbortSignal.abort(), deliveryCount: 1 } as EventContext;

    await expect(subscriptions[0]?.handle({}, aborted)).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });
});
