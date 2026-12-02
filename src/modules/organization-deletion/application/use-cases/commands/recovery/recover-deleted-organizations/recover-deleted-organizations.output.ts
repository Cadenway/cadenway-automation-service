/**
 * What a run of the recovery did: it read `pages` pages, recorded `recorded` new tombstones and, at
 * the end of a full scan, started again the runs of `released` organizations whose stop outlived its
 * deletion (`OrganizationDeletion.releaseExpiredStop`).
 */
export interface RecoverDeletedOrganizationsOutput {
  // #region Properties
  /** Pages of the export read. */
  readonly pages: number;

  /** Tombstones recorded that no event had recorded before. */
  readonly recorded: number;

  /** Organizations whose runs started again. */
  readonly released: number;
  // #endregion
}
