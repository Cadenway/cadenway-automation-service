/**
 * Outcome of an attempt to record a skip under a claim.
 *
 * - `skipped`: the skip is recorded and final.
 * - `period-ended`: the claim is still held, but the database clock has reached the end of the
 *   month the quota status described, so the status no longer decides.
 * - `not-held`: the lease was taken over or the outcome is already recorded; nothing changed.
 */
export type AutomationRunSkipResult = 'skipped' | 'period-ended' | 'not-held';
