/** Where the recovery of missed deletions resumes the tombstone export of organization-service. */
export interface DeletionRecoveryCursor {
  // #region Methods
  /** Reads the stored cursor; `null` starts from the first tombstone. */
  read(): Promise<string | null>;

  /** Stores the cursor of the next page. */
  save(cursor: string): Promise<void>;
  // #endregion
}
