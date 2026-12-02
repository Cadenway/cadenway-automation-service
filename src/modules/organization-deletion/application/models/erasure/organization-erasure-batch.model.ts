/**
 * What one batch of the erasure of an organization did: `erased` removed `rows` rows of `table`
 * (or its waiting jobs, `table: 'jobs'`) in one committed tenant transaction (`0` when the rows left
 * were held by a concurrent erasure, so the next batch looks again); `busy` found nothing left but
 * trigger jobs of the organization still running, so the erasure must not finish yet; `none-left`
 * found nothing of the organization left in any tenant table or queue.
 */
export type OrganizationErasureBatch =
  | { readonly outcome: 'none-left' }
  | { readonly outcome: 'busy' }
  | { readonly outcome: 'erased'; readonly table: string; readonly rows: number };
