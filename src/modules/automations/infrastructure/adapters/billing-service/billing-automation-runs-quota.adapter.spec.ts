import {
  InternalHttpClient,
  InternalTokenSigner,
  InternalTokenVerifier,
} from '@cadenway/nest-common';
import { generateKeyPairSync } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { BillingAutomationRunsQuota } from './billing-automation-runs-quota.adapter.js';

const atelierNord = '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b31';
const otherOrganization = '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b32';
const december = { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' };
const startOfReads = Date.parse('2026-12-02T09:00:00Z');

interface BillingCall {
  // #region Properties
  /** Path and token received by the Billing fixture. */
  readonly path: string;
  readonly authorization: string;
  // #endregion
}

function status(
  automationRunsExceeded: boolean,
  cacheControl = 'private, max-age=60',
  period = december,
): Response {
  return new Response(
    JSON.stringify({
      period,
      apiCalls: { exceeded: false },
      automationRuns: { exceeded: automationRunsExceeded },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': cacheControl } },
  );
}

function unavailable(): Response {
  return new Response(
    JSON.stringify({
      type: 'about:blank',
      title: 'Billing unavailable',
      status: 503,
      code: 'billing.unavailable',
    }),
    { status: 503, headers: { 'Content-Type': 'application/problem+json' } },
  );
}

describe('BillingAutomationRunsQuota', () => {
  let signer: InternalTokenSigner;
  let verifier: InternalTokenVerifier;

  beforeAll(async () => {
    const issuer = 'automation-service';
    const { x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    if (x === undefined || d === undefined) throw new Error('Could not generate a test key.');
    const publicJwk = { kid: 'automation-billing-test', kty: 'OKP', crv: 'Ed25519', x } as const;
    signer = await InternalTokenSigner.create({ issuer, privateJwk: { ...publicJwk, d } });
    verifier = await InternalTokenVerifier.create({
      audience: 'billing-service',
      trustedIssuers: { [issuer]: [publicJwk] },
    });
  });

  function setup(replies: readonly (() => Response | Promise<Response>)[]): {
    readonly quota: BillingAutomationRunsQuota;
    readonly calls: BillingCall[];
    readonly clock: { now: number };
  } {
    const calls: BillingCall[] = [];
    const clock = { now: startOfReads };
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      calls.push({
        path: url.pathname + url.search,
        authorization: new Headers(init?.headers).get('Authorization') ?? '',
      });
      const reply = replies[Math.min(calls.length, replies.length) - 1];
      if (reply === undefined) throw new Error('Unexpected Billing call.');
      return reply();
    });
    const client = new InternalHttpClient({
      service: 'billing-service',
      baseUrl: 'http://billing-service:3012',
      signer,
      fetch,
      breakerThreshold: 100,
    });
    return {
      quota: new BillingAutomationRunsQuota(client, { now: () => clock.now }),
      calls,
      clock,
    };
  }

  it('reads the status as the automation-service system actor for the claimed organization', async () => {
    const { quota, calls } = setup([() => status(true)]);

    await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'exceeded' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/internal/v1/billing/quota-status');
    const token = calls[0]?.authorization.replace(/^Bearer /u, '') ?? '';
    await expect(verifier.verify(token)).resolves.toMatchObject({
      issuer: 'automation-service',
      organizationId: atelierNord,
      actor: { type: 'system', id: 'automation-service' },
    });
  });

  it('carries the end of the month with an exceeded status and reads again when asked fresh', async () => {
    const { quota, calls } = setup([() => status(true), () => status(false)]);

    await expect(quota.status(atelierNord)).resolves.toEqual({
      kind: 'exceeded',
      periodEnd: new Date(december.end),
    });
    await expect(quota.status(atelierNord, undefined, true)).resolves.toEqual({
      kind: 'available',
    });
    expect(calls).toHaveLength(2);
    await expect(quota.status(atelierNord)).resolves.toEqual({ kind: 'available' });
    expect(calls).toHaveLength(2);
  });
  it('keeps a status for its max-age per organization, then reads it again', async () => {
    const { quota, calls, clock } = setup([() => status(false), () => status(true)]);

    await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'available' });
    clock.now += 59_999;
    await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'available' });
    expect(calls).toHaveLength(1);
    await expect(quota.status(otherOrganization)).resolves.toMatchObject({ kind: 'exceeded' });
    expect(calls).toHaveLength(2);
    clock.now += 1;
    await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'exceeded' });
    expect(calls).toHaveLength(3);
  });

  it.each([
    ['private, max-age=5', 30_000],
    ['private, max-age=600', 60_000],
    ['private, no-store', 60_000],
  ])('keeps a status with %s between 30 and 60 seconds', async (cacheControl, keptMs) => {
    const { quota, calls, clock } = setup([() => status(true, cacheControl)]);

    await quota.status(atelierNord);
    clock.now += keptMs - 1;
    await quota.status(atelierNord);
    expect(calls).toHaveLength(1);
    clock.now += 1;
    await quota.status(atelierNord);
    expect(calls).toHaveLength(2);
  });

  it('reads the status again once the month it describes has ended', async () => {
    const january = { start: '2027-01-01T00:00:00Z', end: '2027-02-01T00:00:00Z' };
    const { quota, calls, clock } = setup([
      () => status(true),
      () => status(false, 'private, max-age=60', january),
    ]);
    clock.now = Date.parse(december.end) - 10_000;

    await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'exceeded' });
    clock.now = Date.parse(december.end);
    await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'available' });
    expect(calls).toHaveLength(2);
  });

  it('shares one call between concurrent reads of an organization', async () => {
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { quota, calls } = setup([() => pending]);

    const reads = Promise.all([1, 2, 3].map(() => quota.status(atelierNord)));
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    release(status(true));
    await expect(reads).resolves.toEqual(
      [1, 2, 3].map(() => ({ kind: 'exceeded', periodEnd: new Date(december.end) })),
    );
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['503 billing.unavailable', unavailable],
    ['an invalid status', () => new Response('{"automationRuns":{}}', { status: 200 })],
    [
      'a network failure',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
  ])('fails open on %s without keeping the failure', async (_label, failure) => {
    let recovered = false;
    const { quota } = setup([() => (recovered ? status(true) : failure())]);

    await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'unavailable' });
    recovered = true;
    await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'exceeded' });
  });

  describe('around midnight UTC on the first day of a month', () => {
    const january = { start: '2027-01-01T00:00:00Z', end: '2027-02-01T00:00:00Z' };
    const justAfterMidnight = Date.parse(january.start) + 500;

    it('reads again when the answer describes the month that has just ended', async () => {
      const { quota, calls, clock } = setup([
        () => status(true, 'private, max-age=60', december),
        () => status(false, 'private, max-age=60', january),
      ]);
      clock.now = justAfterMidnight;

      await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'available' });
      expect(calls).toHaveLength(2);
      await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'available' });
      expect(calls).toHaveLength(2);
    });

    it('fails open without keeping anything when the second answer is not current either', async () => {
      const { quota, calls, clock } = setup([
        () => status(true, 'private, max-age=60', december),
        () => status(true, 'private, max-age=60', december),
        () => status(true, 'private, max-age=60', january),
      ]);
      clock.now = justAfterMidnight;

      await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'unavailable' });
      expect(calls).toHaveLength(2);
      await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'exceeded' });
      expect(calls).toHaveLength(3);
    });

    it('fails open when the second read fails', async () => {
      const { quota, clock } = setup([
        () => status(true, 'private, max-age=60', december),
        () => new Response('{}', { status: 200 }),
      ]);
      clock.now = justAfterMidnight;

      await expect(quota.status(atelierNord)).resolves.toMatchObject({ kind: 'unavailable' });
    });
  });

  it('bounds the organizations it keeps', async () => {
    const calls: string[] = [];
    const client = new InternalHttpClient({
      service: 'billing-service',
      baseUrl: 'http://billing-service:3012',
      signer,
      fetch: (_input, init) => {
        calls.push(new Headers(init?.headers).get('Authorization') ?? '');
        return Promise.resolve(status(false));
      },
    });
    const quota = new BillingAutomationRunsQuota(client, {
      now: () => startOfReads,
      maxEntries: 1,
    });

    await quota.status(atelierNord);
    await quota.status(otherOrganization);
    await quota.status(otherOrganization);
    expect(calls).toHaveLength(2);
    await quota.status(atelierNord);
    expect(calls).toHaveLength(3);
  });

  it('rejects a cancelled read before calling Billing', async () => {
    const { quota, calls } = setup([() => status(true)]);
    const controller = new AbortController();
    controller.abort();

    await expect(quota.status(atelierNord, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(calls).toHaveLength(0);
  });
});
