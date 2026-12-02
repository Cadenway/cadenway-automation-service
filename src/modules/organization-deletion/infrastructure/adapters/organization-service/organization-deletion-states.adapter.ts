import {
  GetOrganizationDeletionStatesInternalBody,
  GetOrganizationDeletionStatesInternalResponse,
  ListPendingOrganizationDeletionsInternalResponse,
} from '@cadenway/contracts/validators/internal/organization-service';
import type { InternalTokenSigner } from '@cadenway/nest-common';
import { assertNoActiveTransaction } from '@cadenway/nest-common/database';

import type { OrganizationDeletionStates } from '../../../application/models/recovery/organization-deletion-states.model.js';
import type { PendingOrganizationDeletionPage } from '../../../application/models/recovery/pending-organization-deletion-page.model.js';
import type { OrganizationDeletionStatesSource } from '../../../application/ports/outbound/organizations/recovery/organization-deletion-states-source.port.js';
import type { ObservedOrganizationDeletionState } from '../../../domain/value-objects/deletion/observed-organization-deletion-state.value-object.js';
import { readBody } from './organization-deleted-organizations.adapter.js';

/**
 * Constant PAGE_LIMIT
 *
 * @description
 * Pending deletions asked per page: the maximum of `listPendingOrganizationDeletionsInternal`.
 *
 * @type {number}
 */
const PAGE_LIMIT: number = 100;

/**
 * Constant UNAVAILABLE
 *
 * @description
 * The one message of every failed read, which echoes no upstream data.
 *
 * @type {string}
 */
const UNAVAILABLE: string = 'The organization deletion states are unavailable.';

/** The origin of organization-service and automation-service's own signer. */
interface Connection {
  // #region Properties
  /** Operator-supplied origin of organization-service. */
  readonly origin: string;

  /** Automation's own outbound internal signer. */
  readonly signer: Pick<InternalTokenSigner, 'sign'>;
  // #endregion
}

/**
 * Class OrganizationServiceDeletionStates
 *
 * @description
 * `OrganizationDeletionStatesSource` on `GET /internal/v1/pending-organization-deletions`
 * (`listPendingOrganizationDeletionsInternal`) and
 * `POST /internal/v1/organization-deletion-states/lookup` (`getOrganizationDeletionStatesInternal`)
 * of organization-service, with an internal token of the issuer `automation-service`, the actor
 * `{ type: 'system', id: 'automation-service' }`, no organization and no scope, as both operations
 * require, like the tombstone export. Requests and responses are validated against the contract and
 * responses are capped in size; organization ids come back in lower case. Any other answer than a
 * `200` JSON body (a refused cursor, a `404` of a release that does not serve the route yet, a
 * `503`), a timeout or a signing failure rejects without echoing upstream data.
 */
export class OrganizationServiceDeletionStates implements OrganizationDeletionStatesSource {
  // #region Constructor
  /** Binds the one trusted origin, the signer and the transport. */
  public constructor(
    private readonly connection: Connection,
    private readonly transport: typeof fetch = globalThis.fetch,
  ) {}
  // #endregion

  // #region Methods
  /** Reads one page of pending deletions after the cursor. */
  public async pendingPage(cursor: string | null): Promise<PendingOrganizationDeletionPage> {
    const url = new URL('/internal/v1/pending-organization-deletions', this.connection.origin);
    url.searchParams.set('limit', String(PAGE_LIMIT));
    if (cursor !== null) url.searchParams.set('cursor', cursor);
    const parsed = ListPendingOrganizationDeletionsInternalResponse.safeParse(
      await this.read(url, null),
    );
    if (!parsed.success) throw new Error(UNAVAILABLE);
    return {
      items: parsed.data.items.map((item) => ({
        organizationId: item.organizationId.toLowerCase(),
        deletionSequence: item.deletionSequence,
        deleteAt: new Date(item.deleteAt),
      })),
      nextCursor: parsed.data.nextCursor,
    };
  }

  /** Reads the current deletion state of 1 to 100 organizations. */
  public async lookup(organizationIds: readonly string[]): Promise<OrganizationDeletionStates> {
    const body = GetOrganizationDeletionStatesInternalBody.parse({
      organizationIds: [...organizationIds],
    });
    const url = new URL('/internal/v1/organization-deletion-states/lookup', this.connection.origin);
    const parsed = GetOrganizationDeletionStatesInternalResponse.safeParse(
      await this.read(url, JSON.stringify(body)),
    );
    if (!parsed.success) throw new Error(UNAVAILABLE);
    return {
      items: parsed.data.items.map((item) => {
        let state: ObservedOrganizationDeletionState;
        switch (item.status) {
          case 'active':
            state = { status: 'active', deletionSequence: item.deletionSequence };
            break;
          case 'pending-deletion':
            state = {
              status: 'pending-deletion',
              deletionSequence: item.deletionSequence,
              deleteAt: new Date(item.pendingDeletion.deleteAt),
            };
            break;
          case 'deleted':
            state = { status: 'deleted', deletionSequence: item.deletionSequence };
            break;
        }
        return { organizationId: item.organizationId.toLowerCase(), state };
      }),
      unknown: parsed.data.unknown.map((id: string) => id.toLowerCase()),
    };
  }

  /** Sends a signed read, `GET` without body or `POST` with one, and resolves its JSON body. */
  private async read(url: URL, body: string | null): Promise<unknown> {
    assertNoActiveTransaction();
    try {
      const token = await this.connection.signer.sign('organization-service', {
        organizationId: null,
        actor: { type: 'system', id: 'automation-service' },
        scopes: [],
      });
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
      };
      if (body !== null) headers['content-type'] = 'application/json';
      const response = await this.transport(url, {
        method: body === null ? 'GET' : 'POST',
        headers,
        ...(body === null ? {} : { body }),
        signal: AbortSignal.timeout(5_000),
        redirect: 'error',
        cache: 'no-store',
      });
      const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      if (response.status === 200 && mediaType === 'application/json') {
        return await readBody(response);
      }
      void response.body?.cancel().catch(() => undefined);
    } catch {
      // Upstream and signing errors can contain credential or response data.
    }
    throw new Error(UNAVAILABLE);
  }
  // #endregion
}
