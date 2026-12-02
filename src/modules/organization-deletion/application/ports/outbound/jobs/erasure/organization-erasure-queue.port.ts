/** The erasure jobs of the deleted organizations, bound to the transaction of a unit of work. */
export interface OrganizationErasureQueue {
  // #region Methods
  /**
   * Enqueues the erasure attempt `attempt` of the organization in the transaction, once per
   * organization and attempt while its job is kept. Resolves `false` when the job already existed.
   */
  enqueue(organizationId: string, attempt: number): Promise<boolean>;
  // #endregion
}
