/**
 * Whether the runs of the rules of an organization may start: the organization-deletion module
 * stops them from the scheduling of the deletion of the organization until a newer cancellation,
 * and for good once it is deleted (`asyncapi/organization-service.yaml`).
 */
export interface AutomationOrganizationActivity {
  // #region Methods
  /**
   * Resolves `true` while the runs of the organization are stopped. Inside a tenant transaction of
   * the organization it joins it and holds the state until the commit.
   */
  areRunsStopped(organizationId: string): Promise<boolean>;
  // #endregion
}
