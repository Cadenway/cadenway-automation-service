/**
 * What one batch of the erasure of an organization did: `erased` removed `rows` rows of `table` in
 * one committed tenant transaction (`0` when the rows left were held by a concurrent erasure, so the
 * next batch looks again); `none-left` found nothing of the organization left in any tenant table.
 */
export type OrganizationErasureBatch =
  | { readonly outcome: 'none-left' }
  | { readonly outcome: 'erased'; readonly table: string; readonly rows: number };
