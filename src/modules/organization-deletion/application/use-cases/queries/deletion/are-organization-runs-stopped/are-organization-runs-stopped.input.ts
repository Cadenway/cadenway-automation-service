/** The organization whose runs a delivery or a job is about to start. */
export interface AreOrganizationRunsStoppedInput {
  // #region Properties
  /** The organization, in lower case: the one of the tenant transaction. */
  readonly organizationId: string;
  // #endregion
}
