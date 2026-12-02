/** What a run of the resumption did: it started `resumed` erasure attempts and enqueued their jobs. */
export interface ResumeOrganizationErasuresOutput {
  // #region Properties
  /** Erasure attempts started. */
  readonly resumed: number;
  // #endregion
}
