import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { resolve } from 'node:path';

import {
  InternalHttpClient,
  InternalTokenSigner,
  runWithOrganizationContext,
} from '@cadenway/nest-common';
import { TenantTransactionRunner } from '@cadenway/nest-common/database';
import { MessagingConnection, MessagingModule } from '@cadenway/nest-messaging';
import { outboxEvents } from '@cadenway/nest-messaging/outbox/schema';
import { OutboxWriter, OutboxWriterModule } from '@cadenway/nest-messaging/outbox/writer';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AutomationRun } from '../../../../../application/models/runs/automation-run.model.js';
import type { AutomationActionExecutor } from '../../../../../application/ports/outbound/actions/runs/automation-action-executor.port.js';
import type { AutomationRunsQuota } from '../../../../../application/ports/outbound/quotas/runs/automation-runs-quota.port.js';
import type { AutomationRunSkips } from '../../../../../application/ports/outbound/telemetry/runs/automation-run-skips.port.js';
import { ExecuteAutomationRule } from '../../../../../application/use-cases/commands/runs/execute-automation-rule/execute-automation-rule.use-case.js';
import { BillingAutomationRunsQuota } from '../../../../adapters/billing-service/billing-automation-runs-quota.adapter.js';
import { AutomationExecutedOutbox } from '../../../../messaging/outbox/runs/automation-executed-outbox.adapter.js';
import { automationRules } from '../../schemas/rules/automation-rules.schema.js';
import { automationRuns } from '../../schemas/runs/automation-runs.schema.js';
import { DrizzleAutomationRunsUnitOfWork } from './drizzle-automation-runs.unit-of-work.js';

const project = `cadenway-automation-claims-test-${String(process.pid)}`;
const atelierNord = '01938f6e-0000-7000-8000-000000000011';
const camilleMartin = '01938f6e-0000-7000-8000-000000000013';
const ruleId = '01938f6e-0000-7000-8000-000000000014';
const vocabulary = { statuses: ['todo'], priorities: ['high'] } as const;
const action = { type: 'priority', priority: 'high' } as const;
const availableActions = ['assign', 'priority'] as const;
const farFuture = new Date('2100-01-01T00:00:00Z');
const today = new Date();
/** The UTC month the database clock is in, so that the quota period is current for the tests. */
const currentMonth = {
  start: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)).toISOString(),
  end: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1)).toISOString(),
};

function compose(...args: readonly string[]): string {
  return execFileSync(
    'docker',
    ['compose', '--project-name', project, '--file', resolve('compose.dev.yaml'), ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, DEV_POSTGRES_PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

function inAtelierNord<T>(work: () => Promise<T>): Promise<T> {
  return runWithOrganizationContext(
    {
      organizationId: atelierNord,
      actor: { type: 'system', id: 'automation-service' },
      role: null,
      scopes: [],
    },
    work,
  );
}

function trigger(sourceEventId: string): Parameters<ExecuteAutomationRule['execute']>[0] {
  return {
    organizationId: atelierNord,
    ruleId,
    sourceEventId,
    taskKey: 'CAD-482',
    allowNewReservation: true,
    fact: { organizationId: atelierNord, actorType: 'user', type: 'created' },
  };
}

function quotaStatus(automationRunsExceeded: boolean, period = currentMonth): Response {
  return new Response(
    JSON.stringify({
      period,
      apiCalls: { exceeded: false },
      automationRuns: { exceeded: automationRunsExceeded },
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60' },
    },
  );
}

describe('automation execution claims', () => {
  let pool: pg.Pool | undefined;
  let messaging: TestingModule | undefined;
  let runner: TenantTransactionRunner;
  let unit: DrizzleAutomationRunsUnitOfWork;
  let signer: InternalTokenSigner;
  let outbox: AutomationExecutedOutbox;

  beforeAll(async () => {
    compose('up', '--detach', '--wait', '--wait-timeout', '120', 'postgres');
    const port = compose('port', 'postgres', '5432').trim().split(':').at(-1);
    if (port === undefined) throw new Error('PostgreSQL port is unavailable.');
    const migrator = new pg.Pool({
      connectionString: `postgres://automation_migrator:automation_migrator@127.0.0.1:${port}/automation`,
    });
    try {
      await migrate(drizzle({ client: migrator }), { migrationsFolder: resolve('migrations') });
    } finally {
      await migrator.end();
    }
    pool = new pg.Pool({
      connectionString: `postgres://automation_app:automation_app@127.0.0.1:${port}/automation`,
    });
    runner = new TenantTransactionRunner(pool);
    messaging = await Test.createTestingModule({
      imports: [
        MessagingModule.forRoot({
          service: 'automation-service',
          servers: 'nats://127.0.0.1:4222',
          manageStreams: false,
          deadLetterWorker: false,
        }),
        OutboxWriterModule.forRoot(),
      ],
    })
      .overrideProvider(MessagingConnection)
      .useValue({ stopDeliveryAvailability: (): void => undefined })
      .compile();
    outbox = new AutomationExecutedOutbox(messaging.get(OutboxWriter));
    unit = new DrizzleAutomationRunsUnitOfWork(runner, vocabulary, (scope, run) =>
      outbox.append(scope, run),
    );
    await inAtelierNord(() =>
      runner.run(async (scope) => {
        await scope.db.insert(automationRules).values({
          organizationId: atelierNord,
          id: ruleId,
          ruleAuthorUserId: camilleMartin,
          trigger: { type: 'created' },
          action,
          createdAt: new Date('2026-11-20T08:00:00.000Z'),
        });
      }),
    );
    const { x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    if (x === undefined || d === undefined) throw new Error('Could not generate a test key.');
    signer = await InternalTokenSigner.create({
      issuer: 'automation-service',
      privateJwk: { kid: 'automation-claims-test', kty: 'OKP', crv: 'Ed25519', x, d },
    });
  });

  afterAll(async () => {
    await messaging?.close();
    await pool?.end();
    compose('down', '--volumes', '--remove-orphans');
  });

  function owner(delayMs = 0): AutomationActionExecutor & {
    readonly execute: ReturnType<typeof vi.fn<AutomationActionExecutor['execute']>>;
  } {
    return {
      execute: vi.fn<AutomationActionExecutor['execute']>(async () => {
        await new Promise((done) => setTimeout(done, delayMs));
        return 'applied';
      }),
    };
  }

  function skips(): AutomationRunSkips & {
    readonly recorded: ReturnType<typeof vi.fn<AutomationRunSkips['recorded']>>;
  } {
    return { recorded: vi.fn<AutomationRunSkips['recorded']>() };
  }

  function billing(
    reply: () => Response,
    now: () => number,
  ): {
    readonly quota: AutomationRunsQuota;
    readonly calls: () => number;
  } {
    let calls = 0;
    const client = new InternalHttpClient({
      service: 'billing-service',
      baseUrl: 'http://billing-service:3012',
      signer,
      fetch: () => {
        calls += 1;
        return Promise.resolve(reply());
      },
    });
    return { quota: new BillingAutomationRunsQuota(client, { now }), calls: () => calls };
  }

  async function stored(sourceEventId: string): Promise<{
    readonly runs: readonly (typeof automationRuns.$inferSelect)[];
    readonly events: number;
  }> {
    return inAtelierNord(() =>
      runner.run(async (scope) => {
        const runs = await scope.db
          .select()
          .from(automationRuns)
          .where(
            and(
              eq(automationRuns.organizationId, atelierNord),
              eq(automationRuns.sourceEventId, sourceEventId),
            ),
          );
        const events = await scope.db
          .select({ id: outboxEvents.id })
          .from(outboxEvents)
          .where(
            and(
              eq(outboxEvents.organizationId, atelierNord),
              sql`${outboxEvents.payload}->>'triggerEventId' = ${sourceEventId}`,
            ),
          );
        return { runs, events: events.length };
      }),
    );
  }

  it('makes exactly one decision and one action across concurrent redeliveries of a trigger', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-000000000001';
    const actions = owner(200);
    const command = new ExecuteAutomationRule(unit, actions, availableActions);

    const outcomes = await Promise.allSettled(
      [1, 2, 3].map(() => inAtelierNord(() => command.execute(trigger(sourceEventId)))),
    );
    const applied = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    expect(applied).toHaveLength(1);
    expect(applied[0]?.value).toMatchObject({ status: 'applied' });
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toBeInstanceOf(Error);
        expect((outcome.reason as Error).message).toMatch(/Another delivery/u);
      }
    }
    expect(actions.execute).toHaveBeenCalledOnce();

    await expect(
      inAtelierNord(() => command.execute(trigger(sourceEventId))),
    ).resolves.toMatchObject({ status: 'applied' });
    expect(actions.execute).toHaveBeenCalledOnce();
    const { runs, events } = await stored(sourceEventId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'applied', leaseToken: null, leaseExpiresAt: null });
    expect(events).toBe(1);
  });

  it('takes over the expired claim of a crashed delivery and fences its later writes', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-000000000002';
    const crashed = await inAtelierNord(() =>
      unit.run(atelierNord, (transaction) =>
        transaction.reserve({
          ruleId,
          sourceEventId,
          taskKey: 'CAD-482',
          ruleAuthorUserId: camilleMartin,
          action,
          executionDecided: true,
        }),
      ),
    );
    if (crashed === null) throw new Error('The crashed delivery did not claim the execution.');
    const actions = owner();
    const command = new ExecuteAutomationRule(unit, actions, availableActions);

    await expect(inAtelierNord(() => command.execute(trigger(sourceEventId)))).rejects.toThrow(
      'Another delivery holds',
    );
    expect(actions.execute).not.toHaveBeenCalled();

    await inAtelierNord(() =>
      runner.run((scope) =>
        scope.db
          .update(automationRuns)
          .set({ leaseExpiresAt: sql`statement_timestamp() - interval '1 second'` })
          .where(eq(automationRuns.id, crashed.run.id)),
      ),
    );
    await expect(inAtelierNord(() => command.execute(trigger(sourceEventId)))).resolves.toEqual({
      status: 'applied',
      runId: crashed.run.id,
    });
    expect(actions.execute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: crashed.run.id }),
      undefined,
    );

    const late = await inAtelierNord(() =>
      unit.run(atelierNord, async (transaction) => ({
        settled: await transaction.settle(crashed, 'no_op'),
        decided: await transaction.decideExecution(crashed),
        skipped: await transaction.skip(crashed, 'quota.automation-runs-exceeded', farFuture),
        claimed: await transaction.claim(crashed.run.id),
      })),
    );
    expect(late).toEqual({ settled: false, decided: false, skipped: 'not-held', claimed: null });
    const { runs, events } = await stored(sourceEventId);
    expect(runs[0]?.status).toBe('applied');
    expect(events).toBe(1);
  });

  it('skips an execution once the allowance is used up, without an action or an outbox event', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-000000000003';
    const actions = owner();
    const recorder = skips();
    const { quota } = billing(() => quotaStatus(true), Date.now);
    const command = new ExecuteAutomationRule(unit, actions, availableActions, undefined, {
      quota,
      skips: recorder,
    });

    const outcome = await inAtelierNord(() => command.execute(trigger(sourceEventId)));
    expect(outcome).toMatchObject({ status: 'skipped' });
    expect(actions.execute).not.toHaveBeenCalled();
    expect(recorder.recorded).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sourceEventId }),
      'quota.automation-runs-exceeded',
    );
    const { runs, events } = await stored(sourceEventId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: 'skipped',
      skipReason: 'quota.automation-runs-exceeded',
      executionDecided: false,
      executedAt: null,
      leaseToken: null,
    });
    expect(events).toBe(0);
  });

  it('never runs a skipped trigger redelivered after the month rolls over', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-000000000004';
    const clock = { now: Date.parse(currentMonth.end) - 30_000 };
    let exceeded = true;
    const { quota, calls } = billing(
      () => quotaStatus(exceeded),
      () => clock.now,
    );
    const actions = owner();
    const command = new ExecuteAutomationRule(unit, actions, availableActions, undefined, {
      quota,
      skips: skips(),
    });

    await expect(
      inAtelierNord(() => command.execute(trigger(sourceEventId))),
    ).resolves.toMatchObject({ status: 'skipped' });
    clock.now = Date.parse(currentMonth.end) + 1_000;
    exceeded = false;

    await expect(
      inAtelierNord(() => command.execute(trigger(sourceEventId))),
    ).resolves.toMatchObject({ status: 'skipped' });
    expect(calls()).toBe(1);
    expect(actions.execute).not.toHaveBeenCalled();
    expect((await stored(sourceEventId)).events).toBe(0);
  });

  it('executes and publishes the execution when Billing cannot answer', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-000000000005';
    const actions = owner();
    const recorder = skips();
    const { quota, calls } = billing(
      () =>
        new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'Billing unavailable',
            status: 503,
            code: 'billing.unavailable',
          }),
          { status: 503, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      Date.now,
    );
    const command = new ExecuteAutomationRule(unit, actions, availableActions, undefined, {
      quota,
      skips: recorder,
    });

    await expect(
      inAtelierNord(() => command.execute(trigger(sourceEventId))),
    ).resolves.toMatchObject({ status: 'applied' });
    expect(calls()).toBeGreaterThanOrEqual(1);
    expect(actions.execute).toHaveBeenCalledOnce();
    expect(recorder.recorded).not.toHaveBeenCalled();
    const { runs, events } = await stored(sourceEventId);
    expect(runs[0]).toMatchObject({ status: 'applied', executionDecided: true, skipReason: null });
    expect(events).toBe(1);
  });

  it('releases the claim after a failed action and lets the retry resume the same execution', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-000000000007';
    const actions = owner();
    actions.execute.mockRejectedValueOnce(new Error('response lost'));
    const { quota } = billing(() => quotaStatus(false), Date.now);
    const command = new ExecuteAutomationRule(unit, actions, availableActions, undefined, {
      quota,
      skips: skips(),
    });

    await expect(inAtelierNord(() => command.execute(trigger(sourceEventId)))).rejects.toThrow(
      'response lost',
    );
    const released = await stored(sourceEventId);
    expect(released.runs[0]).toMatchObject({
      status: 'pending',
      executionDecided: true,
      leaseToken: null,
      leaseExpiresAt: null,
    });

    await expect(inAtelierNord(() => command.execute(trigger(sourceEventId)))).resolves.toEqual({
      status: 'applied',
      runId: released.runs[0]?.id,
    });
    expect(actions.execute).toHaveBeenCalledTimes(2);
    expect(actions.execute.mock.calls[1]?.[0].id).toBe(released.runs[0]?.id);
    expect((await stored(sourceEventId)).events).toBe(1);
  });
  it('does not skip when the month ends between the quota read and the skip write', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-000000000008';
    const ended = new Date(Date.now() - 1_000).toISOString();
    const nextMonth = {
      start: ended,
      end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1_000).toISOString(),
    };
    let reads = 0;
    const { quota, calls } = billing(
      () => {
        reads += 1;
        return reads === 1
          ? quotaStatus(true, { start: currentMonth.start, end: ended })
          : quotaStatus(false, nextMonth);
      },
      // The worker reads the status ten seconds before midnight by its own clock.
      () => Date.parse(ended) - 10_000,
    );
    const actions = owner();
    const recorder = skips();
    const command = new ExecuteAutomationRule(unit, actions, availableActions, undefined, {
      quota,
      skips: recorder,
    });

    await expect(
      inAtelierNord(() => command.execute(trigger(sourceEventId))),
    ).resolves.toMatchObject({ status: 'applied' });
    expect(calls()).toBe(2);
    expect(recorder.recorded).not.toHaveBeenCalled();
    expect(actions.execute).toHaveBeenCalledOnce();
    const { runs, events } = await stored(sourceEventId);
    expect(runs[0]).toMatchObject({ status: 'applied', executionDecided: true, skipReason: null });
    expect(events).toBe(1);
  });

  it('records a skip only before the end of the month the status described', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-000000000009';
    const outcomes = await inAtelierNord(() =>
      unit.run(atelierNord, async (transaction) => {
        const claim = await transaction.reserve({
          ruleId,
          sourceEventId,
          taskKey: 'CAD-482',
          ruleAuthorUserId: camilleMartin,
          action,
          executionDecided: false,
        });
        if (claim === null) throw new Error('Expected a claim.');
        const reason = 'quota.automation-runs-exceeded';
        const late = await transaction.skip(claim, reason, new Date(Date.now() - 1_000));
        const stranger = { ...claim, leaseToken: '01938f6e-0000-7000-8000-0000000000ff' };
        const notHeld = await transaction.skip(stranger, reason, farFuture);
        const inTime = await transaction.skip(claim, reason, farFuture);
        return { late, notHeld, inTime };
      }),
    );
    expect(outcomes).toEqual({ late: 'period-ended', notHeld: 'not-held', inTime: 'skipped' });
  });

  it('releases the claim after a failed settlement so that the retry reclaims it at once', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-00000000000a';
    let failures = 1;
    const flaky = new DrizzleAutomationRunsUnitOfWork(runner, vocabulary, (scope, run) => {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('outbox unavailable'));
      }
      return outbox.append(scope, run);
    });
    const actions = owner();
    const command = new ExecuteAutomationRule(flaky, actions, availableActions);

    await expect(inAtelierNord(() => command.execute(trigger(sourceEventId)))).rejects.toThrow(
      'outbox unavailable',
    );
    const released = await stored(sourceEventId);
    expect(released.runs[0]).toMatchObject({
      status: 'pending',
      executionDecided: true,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(released.events).toBe(0);

    await expect(inAtelierNord(() => command.execute(trigger(sourceEventId)))).resolves.toEqual({
      status: 'applied',
      runId: released.runs[0]?.id,
    });
    expect(actions.execute).toHaveBeenCalledTimes(2);
    expect(actions.execute.mock.calls[1]?.[0].id).toBe(released.runs[0]?.id);
    expect((await stored(sourceEventId)).events).toBe(1);
  });
  it('refuses a skip once the execution was decided and keeps every outcome final', async () => {
    const sourceEventId = '01938f6e-0000-7100-8000-000000000006';
    const result = await inAtelierNord(() =>
      unit.run(atelierNord, async (transaction) => {
        const claim = await transaction.reserve({
          ruleId,
          sourceEventId,
          taskKey: 'CAD-482',
          ruleAuthorUserId: camilleMartin,
          action,
          executionDecided: false,
        });
        if (claim === null) throw new Error('Expected a claim.');
        const decided = await transaction.decideExecution(claim);
        const skipped = await transaction.skip(claim, 'quota.automation-runs-exceeded', farFuture);
        const settled = await transaction.settle(claim, 'no_op');
        const reclaimed = await transaction.claim(claim.run.id);
        const stale: AutomationRun | null = await transaction.findBySource(ruleId, sourceEventId);
        return { decided, skipped, settled, reclaimed, status: stale?.status };
      }),
    );
    expect(result).toEqual({
      decided: true,
      skipped: 'not-held',
      settled: true,
      reclaimed: null,
      status: 'no_op',
    });
  });
});
