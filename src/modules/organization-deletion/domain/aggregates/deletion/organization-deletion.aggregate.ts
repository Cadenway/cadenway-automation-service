import { OrganizationDeletionError } from '../../errors/deletion/organization-deletion.error.js';
import type { ObservedOrganizationDeletionState } from '../../value-objects/deletion/observed-organization-deletion-state.value-object.js';
import type { OrganizationDeletionOutcome } from '../../value-objects/deletion/organization-deletion-outcome.value-object.js';
import type { OrganizationDeletionReconciliation } from '../../value-objects/deletion/organization-deletion-reconciliation.value-object.js';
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
 * - a missed scheduling or cancellation is reconciled from organization-service ("Reconciliation of
 *   the stops"): a listed pending deletion applies as its scheduling (`schedule`), and each answer
 *   of the deletion-state lookup for a remaining stop applies by `reconcile`, whose `deleted`
 *   answer records a terminal fence that drops every later scheduling or cancellation, while the
 *   tombstone still applies.
 *
 * Immutable: each transition returns the next state.
 */
export class OrganizationDeletion {
  // #region Properties
  /** Delay before the attempt that follows the first one, in milliseconds. */
  private static readonly firstRetryMs: number = 5 * 60 * 1_000;

  /** Longest delay between two erasure attempts, in milliseconds. */
  private static readonly lastRetryMs: number = 6 * 60 * 60 * 1_000;

  /** The state, as stored. */
  public readonly snapshot: OrganizationDeletionSnapshot;
  // #endregion

  // #region Constructor
  /**
   * Checks the stored invariants: a tombstone or a terminal fence stops the runs, a fence sequence
   * needs the fence, an erasure needs a tombstone, and every stop without tombstone, and only such a
   * stop, keeps its `deleteAt` (which the previous release also requires to load a row).
   */
  private constructor(snapshot: OrganizationDeletionSnapshot) {
    if (!Number.isInteger(snapshot.appliedSequence) || snapshot.appliedSequence < 0) {
      throw new OrganizationDeletionError('invalid-sequence');
    }
    if (
      snapshot.finalDeletionSequence !== null &&
      (!snapshot.finalDeletionObserved ||
        !Number.isInteger(snapshot.finalDeletionSequence) ||
        snapshot.finalDeletionSequence < 1)
    ) {
      throw new OrganizationDeletionError('invalid-state');
    }
    if (snapshot.finalDeletionObserved && !snapshot.runsStopped) {
      throw new OrganizationDeletionError('invalid-state');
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
      finalDeletionObserved: false,
      finalDeletionSequence: null,
      deletedAt: null,
      erasedAt: null,
      erasureAttempts: 0,
      nextErasureAt: null,
    });
  }

  /** Rebuilds a stored state, refusing one that breaks an invariant. */
  public static restore(snapshot: OrganizationDeletionSnapshot): OrganizationDeletion {
    return new OrganizationDeletion(snapshot);
  }

  /** Whether the organization is deleted for good (its tombstone exists). */
  public isDeleted(): boolean {
    return this.snapshot.deletedAt !== null;
  }

  /** Whether the lookup observed the final deletion before any tombstone (the terminal fence). */
  public isFenced(): boolean {
    return this.snapshot.finalDeletionObserved;
  }

  /** Whether the erasure of its data still has to run. */
  public awaitsErasure(): boolean {
    return this.snapshot.deletedAt !== null && this.snapshot.erasedAt === null;
  }

  /**
   * Applies `organization.deletion-scheduled.v1`, or a scheduling listed by
   * `GET /internal/v1/pending-organization-deletions`: the runs stop until a newer cancellation.
   * Dropped after the tombstone or the terminal fence, whatever its sequence.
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

  /**
   * Applies `organization.deletion-cancelled.v1`: the runs start again. Dropped after the tombstone
   * or the terminal fence, whatever its sequence.
   */
  public cancel(sequence: number): readonly [OrganizationDeletionOutcome, OrganizationDeletion] {
    return this.transition(sequence, null);
  }

  /**
   * Applies `organization.deleted.v1`, or its tombstone found in the export of organization-service:
   * final whatever the sequence applied and whatever the terminal fence; a second one changes
   * nothing.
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
   * Applies the answer of `POST /internal/v1/organization-deletion-states/lookup` for a stop the
   * pending-deletion export did not list, against the state held in the transaction that applies it
   * (step 2 of "Reconciliation of the stops" of `asyncapi/organization-service.yaml`):
   *
   * - `active` with a sequence at least the applied one starts the runs again and records that
   *   sequence as the cancellation (`released`);
   * - `pending-deletion` with a greater sequence applies as its scheduling: the runs stay stopped and
   *   its `deleteAt` and sequence are recorded (`scheduled`); an older one records nothing;
   * - `deleted` keeps the runs stopped and records the terminal fence with its sequence when known
   *   (`fenced`), without the tombstone, which only `organization.deleted.v1` or the tombstone export
   *   bring; when an event applied meanwhile started the runs again, there is no stop left to keep
   *   and that event wins: nothing is recorded, and the tombstone stops the runs when it comes;
   * - any other answer, and any answer after the tombstone or the fence, records nothing (`kept`).
   */
  public reconcile(
    observed: ObservedOrganizationDeletionState,
  ): readonly [OrganizationDeletionReconciliation, OrganizationDeletion] {
    if (this.isDeleted() || this.isFenced()) return ['kept', this];
    switch (observed.status) {
      case 'active': {
        const sequence: number = observed.deletionSequence;
        if (!Number.isInteger(sequence) || sequence < 0) {
          throw new OrganizationDeletionError('invalid-sequence');
        }
        const { appliedSequence, runsStopped } = this.snapshot;
        if (sequence < appliedSequence || (sequence === appliedSequence && !runsStopped)) {
          return ['kept', this];
        }
        return [
          'released',
          new OrganizationDeletion({
            ...this.snapshot,
            appliedSequence: sequence,
            runsStopped: false,
            stopDeleteAt: null,
          }),
        ];
      }
      case 'pending-deletion': {
        const [outcome, scheduled] = this.schedule(observed.deletionSequence, observed.deleteAt);
        return outcome === 'applied' ? ['scheduled', scheduled] : ['kept', this];
      }
      case 'deleted': {
        const sequence: number | null = observed.deletionSequence;
        if (sequence !== null) OrganizationDeletion.check(sequence);
        if (!this.snapshot.runsStopped) return ['kept', this];
        return [
          'fenced',
          new OrganizationDeletion({
            ...this.snapshot,
            finalDeletionObserved: true,
            finalDeletionSequence: sequence,
          }),
        ];
      }
    }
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

  /** Records the end of the erasure; it needs the tombstone. */
  public finishErasure(at: Date): OrganizationDeletion {
    if (!this.isDeleted()) throw new OrganizationDeletionError('not-deleted');
    if (this.snapshot.erasedAt !== null) return this;
    return new OrganizationDeletion({ ...this.snapshot, erasedAt: at });
  }

  /**
   * Applies a scheduling (with its `deleteAt`) or a cancellation (`null`) by its sequence; both are
   * dropped after the tombstone or the terminal fence.
   */
  private transition(
    sequence: number,
    stopDeleteAt: Date | null,
  ): readonly [OrganizationDeletionOutcome, OrganizationDeletion] {
    OrganizationDeletion.check(sequence);
    if (this.isDeleted() || this.isFenced()) return ['dropped', this];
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
