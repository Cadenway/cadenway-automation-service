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

  it('keeps the deleteAt of the stop and releases it only after a full scan a day after it', () => {
    const deleteAt = new Date('2027-01-01T10:00:00.000Z');
    const [, stopped] = OrganizationDeletion.initial(atelierNord).schedule(1, deleteAt);
    expect(stopped.snapshot).toMatchObject({ runsStopped: true, stopDeleteAt: deleteAt });

    expect(stopped.releaseExpiredStop(new Date('2027-01-02T09:59:59.000Z'))).toBe(stopped);
    const released = stopped.releaseExpiredStop(new Date('2027-01-02T10:00:00.000Z'));
    expect(released.snapshot).toMatchObject({
      appliedSequence: 1,
      runsStopped: false,
      stopDeleteAt: null,
    });

    const [, deleted] = stopped.delete(2, deleteAt);
    expect(deleted.snapshot.stopDeleteAt).toBeNull();
    expect(deleted.releaseExpiredStop(new Date('2027-02-01T00:00:00.000Z'))).toBe(deleted);
    const [, cancelled] = stopped.cancel(2);
    expect(cancelled.snapshot).toMatchObject({ runsStopped: false, stopDeleteAt: null });
    expect(() => OrganizationDeletion.restore({ ...stopped.snapshot, stopDeleteAt: null })).toThrow(
      OrganizationDeletionError,
    );
  });
});
