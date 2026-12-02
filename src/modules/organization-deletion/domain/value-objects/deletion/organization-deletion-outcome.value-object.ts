/**
 * What a deletion event did to the state: `applied` changed it, `stale` was older than the applied
 * sequence and changed nothing, `dropped` arrived after the tombstone and changed nothing.
 */
export type OrganizationDeletionOutcome = 'applied' | 'stale' | 'dropped';
