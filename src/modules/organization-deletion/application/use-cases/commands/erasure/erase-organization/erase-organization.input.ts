/** The organization whose data an `automation.erase-organization` job erases. */
export interface EraseOrganizationInput {
  // #region Properties
  /** The organization of the job, in lower case. */
  readonly organizationId: string;

  /** Aborted when the attempt can no longer succeed: no batch starts after it. */
  readonly signal?: AbortSignal;
  // #endregion
}
