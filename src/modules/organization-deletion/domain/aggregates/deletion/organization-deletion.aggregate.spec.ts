import { describe, expect, it } from 'vitest';

import { OrganizationDeletionError } from '../../errors/deletion/organization-deletion.error.js';
import { OrganizationDeletion } from './organization-deletion.aggregate.js';

const atelierNord = '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b2f';
const deletedAt = new Date('2027-01-01T10:00:00.000Z');

describe('OrganizationDeletion', () => {
  it('stops the runs at a scheduling and starts them again at its cancellation', () => {
    const [scheduled, stopped] = OrganizationDeletion.initial(atelierNord).schedule(
      1,
      new Date('2027-01-01T10:00:00.000Z'),
    );
    const [cancelled, resumed] = stopped.cancel(2);

    expect(scheduled).toBe('applied');
    expect(stopped.snapshot).toMatchObject({ appliedSequence: 1, runsStopped: true });
    expect(cancelled).toBe('applied');
    expect(resumed.snapshot).toMatchObject({ appliedSequence: 2, runsStopped: false });
  });

  it('ignores a scheduling that arrives after its own cancellation', () => {
    const [, cancelled] = OrganizationDeletion.initial(atelierNord).cancel(2);
    const [outcome, state] = cancelled.schedule(1, new Date('2027-01-01T10:00:00.000Z'));

    expect(outcome).toBe('stale');
    expect(state.snapshot).toMatchObject({ appliedSequence: 2, runsStopped: false });
  });

  it('ignores the cancellation of an older deletion after the scheduling of a newer one', () => {
    const [, scheduled] = OrganizationDeletion.initial(atelierNord).schedule(
      3,
      new Date('2027-01-01T10:00:00.000Z'),
    );
    const [outcome, state] = scheduled.cancel(2);

    expect(outcome).toBe('stale');
    expect(state.snapshot.runsStopped).toBe(true);
  });

  it('applies the final deletion whatever the sequence applied and drops every later event', () => {
    const [, scheduled] = OrganizationDeletion.initial(atelierNord).schedule(
      7,
      new Date('2027-01-01T10:00:00.000Z'),
    );
    const [outcome, deleted] = scheduled.delete(4, deletedAt);

    expect(outcome).toBe('applied');
    expect(deleted.snapshot).toMatchObject({
      appliedSequence: 7,
      runsStopped: true,
      deletedAt,
      erasedAt: null,
    });
    expect(deleted.awaitsErasure()).toBe(true);
    expect(deleted.cancel(9)).toEqual(['dropped', deleted]);
    expect(deleted.schedule(10, new Date('2027-01-01T10:00:00.000Z'))).toEqual([
      'dropped',
      deleted,
    ]);
    expect(deleted.delete(11, new Date())).toEqual(['dropped', deleted]);
  });

  it('records a tombstone of the export, which carries no sequence', () => {
    const [outcome, deleted] = OrganizationDeletion.initial(atelierNord).delete(null, deletedAt);

    expect(outcome).toBe('applied');
    expect(deleted.snapshot).toMatchObject({ appliedSequence: 0, runsStopped: true, deletedAt });
  });

  it('finishes the erasure once, and only of a deleted organization', () => {
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    const erasedAt = new Date('2027-01-01T10:05:00.000Z');
    const erased = deleted.finishErasure(erasedAt);

    expect(erased.snapshot.erasedAt).toEqual(erasedAt);
    expect(erased.awaitsErasure()).toBe(false);
    expect(erased.finishErasure(new Date())).toBe(erased);
    expect(() => OrganizationDeletion.initial(atelierNord).finishErasure(erasedAt)).toThrow(
      OrganizationDeletionError,
    );
  });

  it('refuses a sequence below one and a stored state that breaks an invariant', () => {
    expect(() =>
      OrganizationDeletion.initial(atelierNord).schedule(0, new Date('2027-01-01T10:00:00.000Z')),
    ).toThrow(OrganizationDeletionError);
    expect(() => OrganizationDeletion.initial(atelierNord).cancel(1.5)).toThrow(
      OrganizationDeletionError,
    );
    expect(() => OrganizationDeletion.initial(atelierNord).delete(0, deletedAt)).toThrow(
      OrganizationDeletionError,
    );
    expect(() =>
      OrganizationDeletion.restore({
        organizationId: atelierNord,
        appliedSequence: -1,
        runsStopped: false,
        stopDeleteAt: null,
        finalDeletionObserved: false,
        finalDeletionSequence: null,
        deletedAt: null,
        erasedAt: null,
        erasureAttempts: 0,
        nextErasureAt: null,
      }),
    ).toThrow(OrganizationDeletionError);
    expect(() =>
      OrganizationDeletion.restore({
        organizationId: atelierNord,
        appliedSequence: 3,
        runsStopped: false,
        stopDeleteAt: null,
        finalDeletionObserved: false,
        finalDeletionSequence: null,
        deletedAt,
        erasedAt: null,
        erasureAttempts: 0,
        nextErasureAt: deletedAt,
      }),
    ).toThrow(OrganizationDeletionError);
    expect(() =>
      OrganizationDeletion.restore({
        organizationId: atelierNord,
        appliedSequence: 3,
        runsStopped: true,
        stopDeleteAt: null,
        finalDeletionObserved: false,
        finalDeletionSequence: null,
        deletedAt,
        erasedAt: null,
        erasureAttempts: -1,
        nextErasureAt: null,
      }),
    ).toThrow(OrganizationDeletionError);
    expect(() =>
      OrganizationDeletion.restore({
        organizationId: atelierNord,
        appliedSequence: 3,
        runsStopped: true,
        stopDeleteAt: null,
        finalDeletionObserved: false,
        finalDeletionSequence: null,
        deletedAt: null,
        erasedAt: deletedAt,
        erasureAttempts: 0,
        nextErasureAt: null,
      }),
    ).toThrow(OrganizationDeletionError);
  });

  it('pushes each erasure attempt back further, and only for an unfinished erasure', () => {
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    expect(deleted.snapshot).toMatchObject({ erasureAttempts: 0, nextErasureAt: deletedAt });
    const now = new Date('2027-01-01T11:00:00.000Z');

    const first = deleted.startErasureAttempt(now);
    const second = first.startErasureAttempt(now);
    const many = Array.from({ length: 20 }).reduce<OrganizationDeletion>(
      (state) => state.startErasureAttempt(now),
      second,
    );

    expect(first.snapshot).toMatchObject({
      erasureAttempts: 1,
      nextErasureAt: new Date('2027-01-01T11:05:00.000Z'),
    });
    expect(second.snapshot.nextErasureAt).toEqual(new Date('2027-01-01T11:10:00.000Z'));
    expect(many.snapshot.nextErasureAt).toEqual(new Date('2027-01-01T17:00:00.000Z'));
    expect(() => OrganizationDeletion.initial(atelierNord).startErasureAttempt(now)).toThrow(
      OrganizationDeletionError,
    );
    expect(() => first.finishErasure(now).startErasureAttempt(now)).toThrow(
      OrganizationDeletionError,
    );
  });

  describe('reconciliation of a stop', () => {
    const deleteAt = new Date('2027-01-01T10:00:00.000Z');
    const laterDeleteAt = new Date('2027-01-04T09:00:00.000Z');
    const [, stopped] = OrganizationDeletion.initial(atelierNord).schedule(3, deleteAt);

    it('keeps the deleteAt of the stop until a cancellation releases it', () => {
      expect(stopped.snapshot).toMatchObject({ runsStopped: true, stopDeleteAt: deleteAt });
      const [, cancelled] = stopped.cancel(4);
      expect(cancelled.snapshot).toMatchObject({ runsStopped: false, stopDeleteAt: null });
    });

    it.each([3, 4])(
      'releases the stop on an active answer with sequence %i, at least the applied one',
      (sequence) => {
        const [outcome, released] = stopped.reconcile({
          status: 'active',
          deletionSequence: sequence,
        });

        expect(outcome).toBe('released');
        expect(released.snapshot).toMatchObject({
          appliedSequence: sequence,
          runsStopped: false,
          stopDeleteAt: null,
        });
        expect(released.cancel(sequence)).toEqual(['stale', released]);
      },
    );

    it('keeps the stop on an active answer older than the applied sequence', () => {
      expect(stopped.reconcile({ status: 'active', deletionSequence: 2 })).toEqual([
        'kept',
        stopped,
      ]);
    });

    it('records nothing on an active answer equal to the applied cancellation', () => {
      const [, cancelled] = stopped.cancel(4);
      expect(cancelled.reconcile({ status: 'active', deletionSequence: 4 })).toEqual([
        'kept',
        cancelled,
      ]);
    });

    it('applies a newer pending deletion as its scheduling, so an older cancellation is stale', () => {
      const [outcome, scheduled] = stopped.reconcile({
        status: 'pending-deletion',
        deletionSequence: 5,
        deleteAt: laterDeleteAt,
      });

      expect(outcome).toBe('scheduled');
      expect(scheduled.snapshot).toMatchObject({
        appliedSequence: 5,
        runsStopped: true,
        stopDeleteAt: laterDeleteAt,
      });
      expect(scheduled.cancel(4)).toEqual(['stale', scheduled]);
    });

    it.each([2, 3])(
      'keeps the stop and records nothing on a pending deletion with sequence %i, not newer',
      (sequence) => {
        expect(
          stopped.reconcile({
            status: 'pending-deletion',
            deletionSequence: sequence,
            deleteAt: laterDeleteAt,
          }),
        ).toEqual(['kept', stopped]);
      },
    );

    it.each([null, 6])(
      'records the terminal fence of a deleted answer with sequence %s, without tombstone',
      (sequence) => {
        const [outcome, fenced] = stopped.reconcile({
          status: 'deleted',
          deletionSequence: sequence,
        });

        expect(outcome).toBe('fenced');
        expect(fenced.snapshot).toMatchObject({
          appliedSequence: 3,
          runsStopped: true,
          stopDeleteAt: deleteAt,
          finalDeletionObserved: true,
          finalDeletionSequence: sequence,
          deletedAt: null,
          nextErasureAt: null,
        });
        expect(fenced.isFenced()).toBe(true);
        expect(fenced.awaitsErasure()).toBe(false);
      },
    );

    it('drops every later scheduling or cancellation after the fence, whatever its sequence', () => {
      const [, fenced] = stopped.reconcile({ status: 'deleted', deletionSequence: null });

      expect(fenced.cancel(99)).toEqual(['dropped', fenced]);
      expect(fenced.cancel(1)).toEqual(['dropped', fenced]);
      expect(fenced.schedule(100, laterDeleteAt)).toEqual(['dropped', fenced]);
      expect(fenced.reconcile({ status: 'active', deletionSequence: 99 })).toEqual([
        'kept',
        fenced,
      ]);
    });

    it('still applies the tombstone and its erasure after the fence', () => {
      const [, fenced] = stopped.reconcile({ status: 'deleted', deletionSequence: 6 });
      const [outcome, deleted] = fenced.delete(6, deletedAt);

      expect(outcome).toBe('applied');
      expect(deleted.snapshot).toMatchObject({
        appliedSequence: 6,
        runsStopped: true,
        stopDeleteAt: null,
        deletedAt,
        nextErasureAt: deletedAt,
      });
      expect(deleted.awaitsErasure()).toBe(true);
    });

    it('fences runs a cancellation released meanwhile, stopping them without a deleteAt', () => {
      const [, cancelled] = stopped.cancel(4);
      const [outcome, fenced] = cancelled.reconcile({ status: 'deleted', deletionSequence: 5 });

      expect(outcome).toBe('fenced');
      expect(fenced.snapshot).toMatchObject({ runsStopped: true, stopDeleteAt: null });
    });

    it('reconciles a stop without recorded deleteAt the same way', () => {
      const legacy = OrganizationDeletion.restore({ ...stopped.snapshot, stopDeleteAt: null });

      expect(legacy.reconcile({ status: 'active', deletionSequence: 4 })[1].snapshot).toMatchObject(
        { runsStopped: false, appliedSequence: 4 },
      );
      expect(
        legacy.reconcile({ status: 'pending-deletion', deletionSequence: 4, deleteAt })[1].snapshot,
      ).toMatchObject({ runsStopped: true, stopDeleteAt: deleteAt });
    });

    it('records nothing after the tombstone', () => {
      const [, deleted] = stopped.delete(4, deletedAt);
      expect(deleted.reconcile({ status: 'deleted', deletionSequence: 4 })).toEqual([
        'kept',
        deleted,
      ]);
    });

    it('refuses an invalid sequence and a fence that breaks an invariant', () => {
      expect(() => stopped.reconcile({ status: 'active', deletionSequence: -1 })).toThrow(
        OrganizationDeletionError,
      );
      expect(() => stopped.reconcile({ status: 'deleted', deletionSequence: 0 })).toThrow(
        OrganizationDeletionError,
      );
      expect(() =>
        OrganizationDeletion.restore({
          ...OrganizationDeletion.initial(atelierNord).snapshot,
          finalDeletionObserved: true,
        }),
      ).toThrow(OrganizationDeletionError);
      expect(() =>
        OrganizationDeletion.restore({ ...stopped.snapshot, finalDeletionSequence: 4 }),
      ).toThrow(OrganizationDeletionError);
    });
  });
});
