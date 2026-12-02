import type { InternalTokenSigner } from '@cadenway/nest-common';
import { describe, expect, it, vi } from 'vitest';

import { OrganizationServiceDeletionStates } from './organization-deletion-states.adapter.js';

const atelierNord = '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b2f';
const studioPivot = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
const ateliersReunis = '019a5f41-3c7e-7f2b-9d4a-6e8f0a2b4c61';
const maisonClaire = '019a5f42-4d8f-7a3c-8e5b-7f9a1b3c5d72';
const deletionId = '019a7a10-2b3c-7d4e-8f5a-6b7c8d9e0f11';
const origin = 'http://organization-service:3011';

function fixture(response: Response) {
  const sign = vi.fn<InternalTokenSigner['sign']>().mockResolvedValue('fixture-token');
  const transport = vi.fn<typeof fetch>().mockResolvedValue(response);
  return {
    sign,
    transport,
    source: new OrganizationServiceDeletionStates({ origin, signer: { sign } }, transport),
  };
}

/** The URL and init of the first request sent. */
function sent(transport: ReturnType<typeof fixture>['transport']): {
  readonly url: string;
  readonly init: RequestInit | undefined;
} {
  const [input, init] = transport.mock.calls[0] ?? [];
  if (!(input instanceof URL)) throw new Error('The adapter sends a URL.');
  return { url: input.href, init };
}

describe('OrganizationServiceDeletionStates', () => {
  it('reads a page of pending deletions as the system actor and maps it to the application model', async () => {
    const { source, sign, transport } = fixture(
      Response.json({
        items: [
          {
            organizationId: atelierNord.toUpperCase(),
            deletionSequence: 3,
            deletionId,
            deleteAt: '2027-01-01T10:00:00Z',
          },
        ],
        nextCursor: 'next',
      }),
    );

    await expect(source.pendingPage('cursor')).resolves.toEqual({
      items: [
        {
          organizationId: atelierNord,
          deletionSequence: 3,
          deleteAt: new Date('2027-01-01T10:00:00.000Z'),
        },
      ],
      nextCursor: 'next',
    });
    expect(sign).toHaveBeenCalledWith('organization-service', {
      organizationId: null,
      actor: { type: 'system', id: 'automation-service' },
      scopes: [],
    });
    const { url, init } = sent(transport);
    expect(url).toBe(
      `${origin}/internal/v1/pending-organization-deletions?limit=100&cursor=cursor`,
    );
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store' });
    expect(init?.body).toBeUndefined();
  });

  it('posts the ids and maps every status of the lookup to the observed state', async () => {
    const { source, transport } = fixture(
      Response.json({
        items: [
          {
            organizationId: atelierNord,
            status: 'active',
            deletionSequence: 0,
            pendingDeletion: null,
          },
          {
            organizationId: studioPivot,
            status: 'pending-deletion',
            deletionSequence: 3,
            pendingDeletion: { deletionId, deleteAt: '2027-01-04T09:00:00Z' },
          },
          {
            organizationId: ateliersReunis.toUpperCase(),
            status: 'deleted',
            deletionSequence: null,
            pendingDeletion: null,
          },
        ],
        unknown: [maisonClaire.toUpperCase()],
      }),
    );
    const ids = [atelierNord, studioPivot, ateliersReunis, maisonClaire];

    await expect(source.lookup(ids)).resolves.toEqual({
      items: [
        { organizationId: atelierNord, state: { status: 'active', deletionSequence: 0 } },
        {
          organizationId: studioPivot,
          state: {
            status: 'pending-deletion',
            deletionSequence: 3,
            deleteAt: new Date('2027-01-04T09:00:00.000Z'),
          },
        },
        { organizationId: ateliersReunis, state: { status: 'deleted', deletionSequence: null } },
      ],
      unknown: [maisonClaire],
    });
    const { url, init } = sent(transport);
    expect(url).toBe(`${origin}/internal/v1/organization-deletion-states/lookup`);
    expect(init).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ organizationIds: ids }),
      headers: { 'content-type': 'application/json' },
    });
  });

  it('refuses to send an empty or oversized lookup', async () => {
    const { source, transport } = fixture(Response.json({ items: [], unknown: [] }));

    await expect(source.lookup([])).rejects.toThrow();
    await expect(source.lookup(Array.from({ length: 101 }, () => atelierNord))).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    ['a 404 of a release that does not serve it', new Response('', { status: 404 })],
    ['a 503', new Response('', { status: 503 })],
    [
      'a refused cursor',
      new Response('{"status":400,"code":"request.invalid"}', {
        status: 400,
        headers: { 'content-type': 'application/problem+json' },
      }),
    ],
    ['a body that breaks the contract', Response.json({ items: [], nextCursor: 4 })],
    ['a body that is not JSON', new Response('{', { headers: { 'content-type': 'text/plain' } })],
  ])('fails the pending page on %s without echoing it', async (_, response: Response) => {
    await expect(fixture(response).source.pendingPage('cursor')).rejects.toThrow(
      'The organization deletion states are unavailable.',
    );
  });

  it('fails the lookup on a 503, an invalid answer, a transport error or a signing failure', async () => {
    await expect(
      fixture(new Response('', { status: 503 })).source.lookup([atelierNord]),
    ).rejects.toThrow('unavailable');
    await expect(
      fixture(Response.json({ items: [], unknown: ['invalid'] })).source.lookup([atelierNord]),
    ).rejects.toThrow('unavailable');
    const failing = fixture(Response.json({ items: [], unknown: [] }));
    failing.transport.mockRejectedValueOnce(new Error('connect ECONNREFUSED secret-host'));
    await expect(failing.source.lookup([atelierNord])).rejects.toThrow(
      'The organization deletion states are unavailable.',
    );
    const unsigned = fixture(Response.json({ items: [], unknown: [] }));
    unsigned.sign.mockRejectedValueOnce(new Error('key material'));
    await expect(unsigned.source.lookup([atelierNord])).rejects.toThrow('unavailable');
  });
});
