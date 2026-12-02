/**
 * What a run of the recovery did: it read `pages` pages of the tombstone export and recorded
 * `recorded` new tombstones.
 */
export interface RecoverDeletedOrganizationsOutput {
  // #region Properties
  /** Pages of the export read. */
  readonly pages: number;

  /** Tombstones recorded that no event had recorded before. */
  readonly recorded: number;
  // #endregion
}
