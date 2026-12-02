/**
 * What a run of the erasure did: `not-deleted` erased nothing because the organization has no
 * tombstone; `erased` committed `batches` batches removing `rows` rows, then recorded the end.
 */
export type EraseOrganizationOutput =
  | { readonly outcome: 'not-deleted' }
  | { readonly outcome: 'erased'; readonly batches: number; readonly rows: number };
