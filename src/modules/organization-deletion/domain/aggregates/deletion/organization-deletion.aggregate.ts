import { OrganizationDeletionError } from '../../errors/deletion/organization-deletion.error.js';
import type { OrganizationDeletionOutcome } from '../../value-objects/deletion/organization-deletion-outcome.value-object.js';
import type { OrganizationDeletionSnapshot } from '../../value-objects/deletion/organization-deletion-snapshot.value-object.js';

/**
 * Class OrganizationDeletion
 *
 * @description
 * The deletion state automation-service keeps for one organization, ordered by `deletionSequence`
 * ("Ordering of the deletion events" of `asyncapi/organization-service.yaml`):
 *
 * - a scheduling or a cancellation changes the state only when its sequence is greater than the
 *   highest applied, which it then becomes; an older one is `stale` (a cancellation of deletion A
 *   after the scheduling of deletion B, or a scheduling after its own cancellation);
 * - `organization.deleted.v1` is final and wins whatever the sequence applied: it records the
 *   tombstone, and every later event of the organization is `dropped`;
 * - the only state effect of automation-service is the runs of the rules of the organization (the
 *   `x-consumers` entry of automation-service there): stopped at the scheduling and at the final
 *   deletion, started again at a cancellation;
 * - a cancellation this service missed must not stop the runs for good: once a full scan of the
 *   tombstone export that started a day or more after the `deleteAt` of the scheduling found no
 *   tombstone of the organization, the deletion was cancelled (or is no longer pending) and the runs
 *   start again (`releaseExpiredStop`); a late tombstone still applies, being final.
 *
 * Immutable: each transition returns the next state.
 */
export class OrganizationDeletion {
  // #region Properties
  /** Delay before the attempt that follows the first one, in milliseconds. */
  private static readonly firstRetryMs: number = 5 * 60 * 1_000;

  /** Time after the `deleteAt` of a scheduling from which a full scan may release its stop. */
  private static readonly stopGraceMs: number = 24 * 60 * 60 * 1_000;

  /** Longest delay between two erasure attempts, in milliseconds. */
  private static readonly lastRetryMs: number = 6 * 60 * 60 * 1_000;

  /** The state, as stored. */
  public readonly snapshot: OrganizationDeletionSnapshot;
  // #endregion

  // #region Constructor
  /** Checks the stored invariants: a tombstone stops the runs, an erasure needs a tombstone. */
  private constructor(snapshot: OrganizationDeletionSnapshot) {
    if (!Number.isInteger(snapshot.appliedSequence) || snapshot.appliedSequence < 0) {
      throw new OrganizationDeletionError('invalid-sequence');
    }
    if (snapshot.deletedAt !== null && !snapshot.runsStopped) {
      throw new OrganizationDeletionError('invalid-state');
    }
    if (snapshot.erasedAt !== null && snapshot.deletedAt === null) {
      throw new OrganizationDeletionError('invalid-state');
    }
    if (!Number.isInteger(snapshot.erasureAttempts) || snapshot.erasureAttempts < 0) {
      throw new OrganizationDeletionError('invalid-state');
    }
    if ((snapshot.nextErasureAt === null) !== (snapshot.deletedAt === null)) {
      throw new OrganizationDeletionError('invalid-state');
    }
    if (
      (snapshot.stopDeleteAt !== null) !==
      (snapshot.runsStopped && snapshot.deletedAt === null)
    ) {
      throw new OrganizationDeletionError('invalid-state');
    }
    this.snapshot = snapshot;
  }
  // #endregion

  // #region Methods
  /** The state of an organization no deletion event reached yet. */
  public static initial(organizationId: string): OrganizationDeletion {
    return new OrganizationDeletion({
      organizationId,
      appliedSequence: 0,
      runsStopped: false,
      stopDeleteAt: null,
      deletedAt: null,
      erasedAt: null,
      erasureAttempts: 0,
      nextErasureAt: null,
    });
  }

  /**
   * The latest `deleteAt` of a stop a full scan that started at `scanStartedAt` may release: a day
   * before it.
   */
  public static releasableBefore(scanStartedAt: Date): Date {
    return new Date(scanStartedAt.getTime() - OrganizationDeletion.stopGraceMs);
  }

  /** Rebuilds a stored state, refusing one that breaks an invariant. */
  public static restore(snapshot: OrganizationDeletionSnapshot): OrganizationDeletion {
    return new OrganizationDeletion(snapshot);
  }

  /** Whether the organization is deleted for good (its tombstone exists). */
  public isDeleted(): boolean {
    return this.snapshot.deletedAt !== null;
  }

  /** Whether the erasure of its data still has to run. */
  public awaitsErasure(): boolean {
    return this.snapshot.deletedAt !== null && this.snapshot.erasedAt === null;
  }

  /**
   * Applies `organization.deletion-scheduled.v1`: the runs stop, until a newer cancellation or the
   * release of a stop whose deletion never came (`releaseExpiredStop`).
   *
   * @param sequence - Its `deletionSequence`.
   * @param deleteAt - Its `deleteAt`, when the organization was to be deleted.
   */
  public schedule(
    sequence: number,
    deleteAt: Date,
  ): readonly [OrganizationDeletionOutcome, OrganizationDeletion] {
    return this.transition(sequence, deleteAt);
  }

  /** Applies `organization.deletion-cancelled.v1`: the runs start again. */
  public cancel(sequence: number): readonly [OrganizationDeletionOutcome, OrganizationDeletion] {
    return this.transition(sequence, null);
  }

  /**
   * Applies `organization.deleted.v1`, or its tombstone found in the export of organization-service:
   * final whatever the sequence applied; a second one changes nothing.
   *
   * @param sequence - Its `deletionSequence`, or `null` for a tombstone of the export, which has
   * none.
   * @param at - When it was deleted.
   */
  public delete(
    sequence: number | null,
    at: Date,
  ): readonly [OrganizationDeletionOutcome, OrganizationDeletion] {
    if (sequence !== null) OrganizationDeletion.check(sequence);
    if (this.isDeleted()) return ['dropped', this];
    return [
      'applied',
      new OrganizationDeletion({
        ...this.snapshot,
        appliedSequence: Math.max(this.snapshot.appliedSequence, sequence ?? 0),
        runsStopped: true,
        stopDeleteAt: null,
        deletedAt: at,
        nextErasureAt: at,
      }),
    ];
  }

  /**
   * Starts an erasure attempt at `now`: counts it and pushes the next attempt back by a delay that
   * doubles with each attempt (5 minutes, then 10, 20 and so on, at most 6 hours), so an erasure that
   * keeps failing never holds up the others. It needs the tombstone and an unfinished erasure.
   */
  public startErasureAttempt(now: Date): OrganizationDeletion {
    if (!this.awaitsErasure()) throw new OrganizationDeletionError('not-deleted');
    const { erasureAttempts } = this.snapshot;
    const delayMs: number = Math.min(
      OrganizationDeletion.firstRetryMs * 2 ** Math.min(erasureAttempts, 16),
      OrganizationDeletion.lastRetryMs,
    );
    return new OrganizationDeletion({
      ...this.snapshot,
      erasureAttempts: erasureAttempts + 1,
      nextErasureAt: new Date(now.getTime() + delayMs),
    });
  }

  /**
   * Starts the runs again when they are stopped by a scheduling whose `deleteAt` is a day or more
   * before `scanStartedAt`, the start of a full scan of the tombstone export that found no tombstone
   * of the organization: its cancellation was missed, or the deletion is no longer pending. Returns
   * the state unchanged otherwise.
   */
  public releaseExpiredStop(scanStartedAt: Date): OrganizationDeletion {
    const { stopDeleteAt } = this.snapshot;
    if (stopDeleteAt === null) return this;
    if (stopDeleteAt > OrganizationDeletion.releasableBefore(scanStartedAt)) return this;
    return new OrganizationDeletion({ ...this.snapshot, runsStopped: false, stopDeleteAt: null });
  }

  /** Records the end of the erasure; it needs the tombstone. */
  public finishErasure(at: Date): OrganizationDeletion {
    if (!this.isDeleted()) throw new OrganizationDeletionError('not-deleted');
    if (this.snapshot.erasedAt !== null) return this;
    return new OrganizationDeletion({ ...this.snapshot, erasedAt: at });
  }

  /**
   * Applies a scheduling (with its `deleteAt`) or a cancellation (`null`) by its sequence.
   */
  private transition(
    sequence: number,
    stopDeleteAt: Date | null,
  ): readonly [OrganizationDeletionOutcome, OrganizationDeletion] {
    OrganizationDeletion.check(sequence);
    if (this.isDeleted()) return ['dropped', this];
    if (sequence <= this.snapshot.appliedSequence) return ['stale', this];
    return [
      'applied',
      new OrganizationDeletion({
        ...this.snapshot,
        appliedSequence: sequence,
        runsStopped: stopDeleteAt !== null,
        stopDeleteAt,
      }),
    ];
  }

  /** A `deletionSequence` is a positive integer (`minimum: 1` in the contract). */
  private static check(sequence: number): void {
    if (!Number.isInteger(sequence) || sequence < 1) {
      throw new OrganizationDeletionError('invalid-sequence');
    }
  }
  // #endregion
}
