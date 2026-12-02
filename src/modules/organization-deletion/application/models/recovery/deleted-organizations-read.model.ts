import type { DeletedOrganizationPage } from './deleted-organization-page.model.js';

/**
 * What one read of the tombstone export returned: a `page`, or `cursor-rejected` when
 * organization-service refused the cursor asked (`400 request.invalid`), for example after the
 * rotation of the key that authenticates it.
 */
export type DeletedOrganizationsRead =
  | { readonly outcome: 'page'; readonly page: DeletedOrganizationPage }
  | { readonly outcome: 'cursor-rejected' };
