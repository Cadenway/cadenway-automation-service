/**
 * One page of the tombstones of `GET /internal/v1/deleted-organizations` of organization-service,
 * reduced to what automation-service records: the organization, in lower case, and its deletion time.
 * `nextCursor` is `null` at the end of the tombstones known at the time of the read.
 */
export interface DeletedOrganizationPage {
  // #region Properties
  /** The tombstones, in the order of their deletion. */
  readonly items: readonly { readonly organizationId: string; readonly deletedAt: Date }[];

  /** The cursor of the next page, `null` at the end. */
  readonly nextCursor: string | null;
  // #endregion
}
