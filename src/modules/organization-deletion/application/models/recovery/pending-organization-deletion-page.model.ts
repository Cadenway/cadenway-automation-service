/**
 * One page of `GET /internal/v1/pending-organization-deletions` of organization-service, reduced to
 * what automation-service applies: each organization whose deletion was pending at the read of the
 * page, in lower case, with the `deletionSequence` and `deleteAt` of its scheduling. Only
 * `nextCursor: null` ends the export.
 */
export interface PendingOrganizationDeletionPage {
  // #region Properties
  /** The pending deletions, by ascending organization. */
  readonly items: readonly {
    readonly organizationId: string;
    readonly deletionSequence: number;
    readonly deleteAt: Date;
  }[];

  /** The cursor of the next page, `null` at the end of the export. */
  readonly nextCursor: string | null;
  // #endregion
}
