import { describe, expect, it } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { ApplyOrganizationDeletionEvent } from './apply-organization-deletion-event.use-case.js';

const occurredAt = new Date('2027-01-01T10:00:05.000Z');

describe('ApplyOrganizationDeletionEvent', () => {
  it('stops the runs at a scheduling and starts them again at its cancellation, by deletionSequence', async () => {
    const memory = deletionMemory();
    const apply = new ApplyOrganizationDeletionEvent(memory.work, () => occurredAt);

    await expect(
      apply.execute({
        kind: 'scheduled',
        organizationId: atelierNord,
        deletionSequence: 1,
        occurredAt,
        deleteAt: occurredAt,
      }),
    ).resolves.toEqual({ outcome: 'applied', erasureEnqueued: false });
    expect(memory.states.get(atelierNord)).toMatchObject({ appliedSequence: 1, runsStopped: true });
    await expect(
      apply.execute({
        kind: 'cancelled',
        organizationId: atelierNord,
        deletionSequence: 2,
        occurredAt,
        deleteAt: occurredAt,
      }),
    ).resolves.toEqual({ outcome: 'applied', erasureEnqueued: false });
    expect(memory.states.get(atelierNord)).toMatchObject({
      appliedSequence: 2,
      runsStopped: false,
    });
    expect(memory.transactions).toEqual(['tenant', 'tenant']);
  });

  it('ignores a scheduling that arrives after its own cancellation', async () => {
    const memory = deletionMemory();
    const apply = new ApplyOrganizationDeletionEvent(memory.work, () => occurredAt);

    await apply.execute({
      kind: 'cancelled',
      organizationId: atelierNord,
      deletionSequence: 2,
      occurredAt,
      deleteAt: null,
    });
    await expect(
      apply.execute({
        kind: 'scheduled',
        organizationId: atelierNord,
        deletionSequence: 1,
        occurredAt,
        deleteAt: occurredAt,
      }),
    ).resolves.toEqual({ outcome: 'stale', erasureEnqueued: false });
    expect(memory.states.get(atelierNord)).toMatchObject({
      appliedSequence: 2,
      runsStopped: false,
    });
  });

  it('drops scheduled and cancelled events after the terminal fence but applies the final deletion', async () => {
    const memory = deletionMemory();
    const [, stopped] = OrganizationDeletion.initial(atelierNord).schedule(1, occurredAt);
    const [, fenced] = stopped.reconcile({ status: 'deleted', deletionSequence: null });
    memory.states.set(atelierNord, fenced.snapshot);
    const apply = new ApplyOrganizationDeletionEvent(memory.work, () => occurredAt);
    for (const kind of ['scheduled', 'cancelled'] as const) {
      await expect(
        apply.execute({
          kind,
          organizationId: atelierNord,
          deletionSequence: 10,
          occurredAt,
          deleteAt: occurredAt,
        }),
      ).resolves.toEqual({ outcome: 'dropped', erasureEnqueued: false });
    }
    await expect(
      apply.execute({
        kind: 'deleted',
        organizationId: atelierNord,
        deletionSequence: 2,
        occurredAt,
        deleteAt: null,
      }),
    ).resolves.toEqual({ outcome: 'applied', erasureEnqueued: true });
    expect(memory.states.get(atelierNord)?.deletedAt).toEqual(occurredAt);
    expect(memory.erasures).toEqual([`${atelierNord}:1`]);
  });

  it('records the tombstone with its erasure whatever the sequence applied and drops every later event', async () => {
    const memory = deletionMemory();
    const [, scheduled] = OrganizationDeletion.initial(atelierNord).schedule(
      9,
      new Date('2027-01-01T10:00:00.000Z'),
    );
    memory.states.set(atelierNord, scheduled.snapshot);
    const apply = new ApplyOrganizationDeletionEvent(memory.work, () => occurredAt);

    await expect(
      apply.execute({
        kind: 'deleted',
        organizationId: atelierNord,
        deletionSequence: 3,
        occurredAt,
        deleteAt: occurredAt,
      }),
    ).resolves.toEqual({ outcome: 'applied', erasureEnqueued: true });
    expect(memory.states.get(atelierNord)).toMatchObject({
      appliedSequence: 9,
      runsStopped: true,
      deletedAt: occurredAt,
      erasedAt: null,
    });
    for (const kind of ['scheduled', 'cancelled', 'deleted'] as const) {
      await expect(
        apply.execute({
          kind,
          organizationId: atelierNord,
          deletionSequence: 12,
          occurredAt,
          deleteAt: occurredAt,
        }),
      ).resolves.toEqual({ outcome: 'dropped', erasureEnqueued: false });
    }
    expect(memory.states.get(atelierNord)?.deletedAt).toEqual(occurredAt);
    expect(memory.erasures).toEqual([`${atelierNord}:1`]);
    expect(memory.states.get(atelierNord)?.erasureAttempts).toBe(1);
  });
});
