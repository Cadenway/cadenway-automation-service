import { ListDeletedOrganizationsInternalResponse } from '@cadenway/contracts/validators/internal/organization-service';
import type { InternalTokenSigner } from '@cadenway/nest-common';
import { assertNoActiveTransaction } from '@cadenway/nest-common/database';

import type { DeletedOrganizationsRead } from '../../../application/models/recovery/deleted-organizations-read.model.js';
import type { DeletedOrganizationsSource } from '../../../application/ports/outbound/organizations/recovery/deleted-organizations-source.port.js';

/**
 * Constant PAGE_LIMIT
 *
 * @description
 * Tombstones asked per page: the maximum of `listDeletedOrganizationsInternal`.
 *
 * @type {number}
 */
const PAGE_LIMIT: number = 100;

/**
 * Constant MAX_BODY_BYTES
 *
 * @description
 * Largest response read: a full page of tombstones holds well under 64 KiB.
 *
 * @type {number}
 */
const MAX_BODY_BYTES: number = 256 * 1024;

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
 * Class OrganizationDeletedOrganizations
 *
 * @description
 * `DeletedOrganizationsSource` on `GET /internal/v1/deleted-organizations` of organization-service
 * (`listDeletedOrganizationsInternal`), with an internal token of the issuer `automation-service`,
 * the actor `{ type: 'system', id: 'automation-service' }`, no organization and no scope, as the
 * operation requires. The response is validated against the contract and capped in size. A `400`
 * to a page asked with a cursor resolves `cursor-rejected`; any other
 * answer, a timeout or a signing failure fails the read without echoing upstream data, and the
 * recovery tries again at its next run.
 */
export class OrganizationDeletedOrganizations implements DeletedOrganizationsSource {
  // #region Constructor
  /** Binds the one trusted origin, the signer and the transport. */
  public constructor(
    private readonly connection: Connection,
    private readonly transport: typeof fetch = globalThis.fetch,
  ) {}
  // #endregion

  // #region Methods
  /** Reads one page of tombstones after the cursor. */
  public async page(cursor: string | null): Promise<DeletedOrganizationsRead> {
    assertNoActiveTransaction();
    const { origin, signer } = this.connection;
    let cursorRejected: boolean = false;
    try {
      const token = await signer.sign('organization-service', {
        organizationId: null,
        actor: { type: 'system', id: 'automation-service' },
        scopes: [],
      });
      const url = new URL('/internal/v1/deleted-organizations', origin);
      url.searchParams.set('limit', String(PAGE_LIMIT));
      if (cursor !== null) url.searchParams.set('cursor', cursor);
      const response = await this.transport(url, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(5_000),
        redirect: 'error',
        cache: 'no-store',
      });
      const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      if (response.status === 200 && mediaType === 'application/json') {
        const page = ListDeletedOrganizationsInternalResponse.parse(await readBody(response));
        return {
          outcome: 'page',
          page: {
            items: page.items.map((item) => ({
              organizationId: item.organizationId.toLowerCase(),
              deletedAt: new Date(item.deletedAt),
            })),
            nextCursor: page.nextCursor,
          },
        };
      }
      // `400 request.invalid` is the answer to a cursor organization-service no longer accepts.
      cursorRejected = cursor !== null && response.status === 400;
      void response.body?.cancel().catch(() => undefined);
    } catch {
      // Upstream and signing errors can contain credential or response data.
    }
    if (cursorRejected) return { outcome: 'cursor-rejected' };
    throw new Error('The deleted organizations export is unavailable.');
  }
  // #endregion
}

/** Reads the body as JSON, refusing one larger than `MAX_BODY_BYTES`. */
export async function readBody(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error('Missing export response.');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) {
        return JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
        ) as unknown;
      }
      length += result.value.byteLength;
      if (length > MAX_BODY_BYTES) throw new Error('Export response is too large.');
      chunks.push(result.value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
