import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { createApplication, loadConfig, runWithOrganizationContext } from '@cadenway/nest-common';
import type { OrganizationContext } from '@cadenway/nest-common';
import { TenantTransactionRunner } from '@cadenway/nest-common/database';
import { JobProducer } from '@cadenway/nest-jobs/runtime';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { appConfigSchema } from '../src/config/app-config.js';
import { AUTOMATION_TASK_TRIGGER_QUEUE } from '../src/config/job-queues.js';
import { ResumeOrganizationErasures } from '../src/modules/organization-deletion/application/use-cases/commands/erasure/resume-organization-erasures/resume-organization-erasures.use-case.js';
import { AreOrganizationRunsStopped } from '../src/modules/organization-deletion/public/deletion/are-organization-runs-stopped.js';
import { EraseOrganization } from '../src/modules/organization-deletion/application/use-cases/commands/erasure/erase-organization/erase-organization.use-case.js';
import { RecoverDeletedOrganizations } from '../src/modules/organization-deletion/application/use-cases/commands/recovery/recover-deleted-organizations/recover-deleted-organizations.use-case.js';
import { SqlOrganizationDataEraser } from '../src/modules/organization-deletion/infrastructure/persistence/drizzle/repositories/erasure/sql-organization-data-eraser.repository.js';

// The deletion of an organization by organization-service, on a disposable PostgreSQL and NATS
// started from compose.dev.yaml, with `AUTOMATION_ORGANIZATION_DELETION_ENABLED` and the Task
// triggers on. The deletion and Task events are published to `EVENTS` with the `admin` user of the
// `nats-streams` container; local HTTP servers play the Task action endpoint and the tombstone
// export of organization-service.

const composeFile = fileURLToPath(new URL('../compose.dev.yaml', import.meta.url));
const project = `cadenway-automation-orgdel-${String(process.pid)}`;
const waitOptions = { timeout: 60_000, interval: 250 } as const;

/** Atelier Nord, whose deletion is scheduled, cancelled, scheduled again, then carried out. */
const atelierNord = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e10';
/** Studio Pivot, which nobody deletes: its rules and runs must stay. */
const studioPivot = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e20';
/** An organization whose erasure is interrupted, then resumed. */
const resumedOrganization = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e30';
/** An organization whose deletion only the tombstone export reports. */
const recoveredOrganization = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e40';
/** An organization whose erasure waits for a running trigger job. */
const busyOrganization = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e50';
/** An organization whose cancellation of deletion was missed. */
const missedCancellation = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e70';
/** An organization whose erasure job was given up, then resumed. */
const abandonedOrganization = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e60';
/** Camille Martin (CM), author of every rule of the spec. */
const camille = '01938f6e-8a42-7d5b-b2c9-5e1f3a6d9c24';
const deletionId = '019a7a10-2b3c-7d4e-8f5a-6b7c8d9e0f11';

/** Tables with an `organization_id` the erasure keeps. */
const keptTables = ['organization_deletions'];

function compose(...args: readonly string[]): string {
  return execFileSync(
    'docker',
    ['compose', '--project-name', project, '--file', composeFile, ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, DEV_POSTGRES_PORT: '0', DEV_NATS_PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

/** What the test reads of a durable consumer. */
interface ConsumerInfo {
  // #region Properties
  readonly delivered: { readonly consumer_seq: number };
  readonly ack_floor: { readonly consumer_seq: number };
  readonly num_ack_pending: number;
  readonly num_pending: number;
  // #endregion
}

function consumerInfo(handler: string): ConsumerInfo {
  return JSON.parse(
    compose(
      'exec',
      '-T',
      'nats-streams',
      'nats',
      'consumer',
      'info',
      'EVENTS',
      `automation-service__${handler}`,
      '--json',
    ),
  ) as ConsumerInfo;
}

/** Publishes an event and waits until its consumer acknowledged it. */
async function deliver(handler: string, event: string, payload: object): Promise<void> {
  const before = consumerInfo(handler).delivered.consumer_seq;
  compose(
    'exec',
    '-T',
    'nats-streams',
    'nats',
    'pub',
    '--jetstream',
    '--header',
    `Nats-Msg-Id:${randomUUID()}`,
    `evt.${event}`,
    JSON.stringify(payload),
  );
  await vi.waitFor(() => {
    const info = consumerInfo(handler);
    expect(info.delivered.consumer_seq).toBeGreaterThan(before);
    expect(info.ack_floor.consumer_seq).toBe(info.delivered.consumer_seq);
    expect(info.num_ack_pending).toBe(0);
    expect(info.num_pending).toBe(0);
  }, waitOptions);
}

function deletionEvent(
  kind: 'scheduled' | 'cancelled' | 'deleted',
  organizationId: string,
  deletionSequence: number,
): readonly [string, string, object] {
  const common = {
    id: randomUUID(),
    occurredAt: new Date().toISOString(),
    organizationId,
    version: deletionSequence + 4,
    deletionId,
    deletionSequence,
  };
  switch (kind) {
    case 'scheduled':
      return [
        'organization-deletion-scheduled',
        'organization.deletion-scheduled.v1',
        {
          ...common,
          actor: { type: 'user', id: camille },
          deleteAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          organization: { name: 'Atelier Nord' },
        },
      ];
    case 'cancelled':
      return [
        'organization-deletion-cancelled',
        'organization.deletion-cancelled.v1',
        { ...common, actor: { type: 'user', id: camille } },
      ];
    case 'deleted':
      return [
        'organization-deleted',
        'organization.deleted.v1',
        {
          ...common,
          actor: { type: 'system', id: 'organization-service' },
          ownerUserId: camille,
          organization: { name: 'Atelier Nord' },
        },
      ];
  }
}

/** A `task.created.v1` of the organization, by Camille Martin. */
function taskCreated(organizationId: string): { readonly id: string } & Record<string, unknown> {
  return {
    id: randomUUID(),
    occurredAt: new Date().toISOString(),
    organizationId,
    actor: { type: 'user', id: camille },
    version: 1,
    key: 'CAD-482',
    spaceId: '01938f6e-0000-7000-8000-000000000076',
    listId: '01938f6e-0000-7000-8000-000000000077',
    parentKey: null,
    name: 'Refondre l’écran de connexion SSO',
    status: 'progress',
    cancelReason: null,
    priority: 'moyenne',
    assigneeIds: [],
    dueDate: null,
    startDate: null,
    estimateMinutes: null,
    labels: [],
    completedAt: null,
  };
}

function systemContext(organizationId: string): OrganizationContext {
  return {
    organizationId,
    actor: { type: 'system', id: 'automation-service' },
    role: null,
    scopes: [],
  };
}

describe('organization deletion with PostgreSQL and NATS', () => {
  let app: NestExpressApplication | undefined;
  let db: pg.Pool | undefined;
  let exportServer: Server | undefined;
  let taskServer: Server | undefined;
  /** Pages of the tombstone export, by cursor (`''` for the first). */
  const exportPages = new Map<string, object>();
  /** The cursors and tokens the export was read with. */
  const exportCalls: { cursor: string | null; authorization: string | undefined }[] = [];
  /** The paths of the Task actions called. */
  const taskCalls: string[] = [];
  /** The rule of Atelier Nord: on creation, set the priority. */
  let ruleId = '';

  function service(): NestExpressApplication {
    if (app === undefined) throw new Error('Application did not start.');
    return app;
  }

  async function query<T extends pg.QueryResultRow>(
    text: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    if (db === undefined) throw new Error('Database did not start.');
    const client = await db.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.system_access', 'on', true)");
      const result = await client.query<T>(text, params);
      await client.query('commit');
      return result.rows;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Seeds rules, one applied run per rule, a budget window and a version claim. */
  async function seed(organizationId: string, rules: number): Promise<string> {
    const inserted = await query<{ id: string }>(
      `insert into automation_rules (organization_id, rule_author_user_id, trigger, action, created_at)
       select $1, $2, '{"type":"created"}', '{"type":"priority","priority":"haute"}',
              now() - interval '1 hour'
         from generate_series(1, $3::int)
       returning id`,
      [organizationId, camille, rules],
    );
    await query(
      `insert into automation_runs (organization_id, rule_id, rule_author_user_id, source_event_id,
         task_key, action, status, executed_at)
       select organization_id, id, rule_author_user_id, gen_random_uuid(), 'CAD-482', action,
              'applied', now()
         from automation_rules where organization_id = $1`,
      [organizationId],
    );
    await query(
      `insert into automation_trigger_budget (organization_id, window_start, queued_count)
       values ($1, date_trunc('minute', now()) - interval '1 minute', 1)`,
      [organizationId],
    );
    await query(
      `insert into event_versions (consumer, organization_id, aggregate_key, version)
       values ('automation-service__probe', $1, 'probe', 1)`,
      [organizationId],
    );
    return inserted[0]?.id ?? '';
  }

  /** Counts the rows of an organization in every public table with an `organization_id`. */
  async function rowsOf(organizationId: string): Promise<Record<string, number>> {
    const tables = await query<{ table_name: string }>(
      `select table_name from information_schema.columns
        where table_schema = 'public' and column_name = 'organization_id' order by table_name`,
    );
    const counts: Record<string, number> = {};
    for (const { table_name: table } of tables) {
      const [row] = await query<{ count: number }>(
        `select count(*)::int as count from "${table}" where organization_id = $1`,
        [organizationId],
      );
      counts[table] = row?.count ?? 0;
    }
    return counts;
  }

  async function expectErased(organizationId: string): Promise<void> {
    const after = await rowsOf(organizationId);
    for (const [table, count] of Object.entries(after)) {
      if (!keptTables.includes(table)) expect({ table, count }).toEqual({ table, count: 0 });
    }
    expect(after.organization_deletions).toBe(1);
    const jobs = await query<{ count: number }>(
      `select count(*)::int as count from pgboss.job
        where name like 'automation.dispatch-task-trigger%' and data->>'organizationId' = $1`,
      [organizationId],
    );
    expect(jobs).toEqual([{ count: 0 }]);
  }

  async function erased(organizationId: string): Promise<void> {
    await vi.waitFor(async () => {
      const [state] = await query<{ erased_at: Date | null }>(
        'select erased_at from organization_deletions where organization_id = $1',
        [organizationId],
      );
      expect(state?.erased_at).toBeInstanceOf(Date);
    }, waitOptions);
  }

  /** Adds an outbox row of the organization in a status: `failed` rows were parked for good. */
  async function outbox(
    organizationId: string,
    status: 'failed' | 'sent' | 'pending',
  ): Promise<string> {
    const [row] = await query<{ id: string }>(
      `insert into outbox_events
         (id, event_name, subject, stream, organization_id, payload, status, sent_at, next_attempt_at)
       values (gen_random_uuid(), 'automation.executed.v1', 'evt.automation.executed.v1', 'EVENTS',
               $1, '{}', $2, case when $2 = 'sent' then now() end, now() + interval '1 day')
       returning id`,
      [organizationId, status],
    );
    return row?.id ?? '';
  }

  async function state(organizationId: string): Promise<unknown[]> {
    return query(
      `select applied_sequence, runs_stopped, deleted_at is not null as deleted
         from organization_deletions where organization_id = $1`,
      [organizationId],
    );
  }

  /** Publishes a Task creation and waits until its admission acknowledged it. */
  async function trigger(organizationId: string): Promise<string> {
    const event = taskCreated(organizationId);
    await deliver('run-task-created-rules', 'task.created.v1', event);
    return event.id;
  }

  async function runsOf(sourceEventId: string): Promise<unknown[]> {
    return query('select status from automation_runs where source_event_id = $1', [sourceEventId]);
  }

  async function jobsOf(sourceEventId: string): Promise<{ state: string }[]> {
    return query<{ state: string }>(
      `select state from pgboss.job where data #>> '{payload,source,id}' = $1`,
      [sourceEventId],
    );
  }

  beforeAll(async () => {
    compose(
      'up',
      '--detach',
      '--wait',
      '--wait-timeout',
      '120',
      'postgres',
      'nats',
      'nats-streams',
    );
    const postgresPort = compose('port', 'postgres', '5432').trim().split(':').at(-1) ?? '';
    const natsPort = compose('port', 'nats', '4222').trim().split(':').at(-1) ?? '';
    const migrationUrl = `postgres://automation_migrator:automation_migrator@127.0.0.1:${postgresPort}/automation`;
    vi.stubEnv('MIGRATION_DATABASE_URL', migrationUrl);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await import('../src/migrate.js');
    } finally {
      log.mockRestore();
    }
    db = new pg.Pool({ connectionString: migrationUrl });
    ruleId = await seed(atelierNord, 1);
    await seed(studioPivot, 2);

    exportServer = createServer((incoming: IncomingMessage, response: ServerResponse) => {
      const url = new URL(incoming.url ?? '/', 'http://localhost');
      if (url.pathname !== '/internal/v1/deleted-organizations') {
        response.writeHead(404).end();
        return;
      }
      const cursor = url.searchParams.get('cursor');
      exportCalls.push({ cursor, authorization: incoming.headers.authorization });
      if (cursor === 'stale') {
        response
          .writeHead(400, { 'content-type': 'application/problem+json' })
          .end(JSON.stringify({ status: 400, code: 'request.invalid' }));
        return;
      }
      const page = exportPages.get(cursor ?? '') ?? { items: [], nextCursor: null };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(page));
    });
    await new Promise<void>((done) => exportServer?.listen(0, '127.0.0.1', done));
    taskServer = createServer((incoming: IncomingMessage, response: ServerResponse) => {
      incoming.resume();
      incoming.on('end', () => {
        taskCalls.push(incoming.url ?? '');
        response
          .writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'private, no-store',
          })
          .end(JSON.stringify({ disposition: 'applied' }));
      });
    });
    await new Promise<void>((done) => taskServer?.listen(0, '127.0.0.1', done));

    const { x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    if (x === undefined || d === undefined) throw new Error('Missing test key material.');
    vi.stubEnv('PORT', '3017');
    vi.stubEnv('LOG_PRETTY', 'false');
    vi.stubEnv('AUTOMATION_ORGANIZATION_DELETION_ENABLED', 'true');
    vi.stubEnv('AUTOMATION_TASK_TRIGGERS_ENABLED', 'true');
    vi.stubEnv(
      'ORGANIZATION_SERVICE_URL',
      `http://127.0.0.1:${String((exportServer.address() as AddressInfo).port)}`,
    );
    vi.stubEnv(
      'TASK_SERVICE_URL',
      `http://127.0.0.1:${String((taskServer.address() as AddressInfo).port)}`,
    );
    vi.stubEnv(
      'INTERNAL_TOKEN_PRIVATE_JWK',
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x, d, kid: 'automation-test' }),
    );
    vi.stubEnv(
      'DATABASE_URL',
      `postgres://automation_app:automation_app@127.0.0.1:${postgresPort}/automation`,
    );
    vi.stubEnv('NATS_URL', `nats://127.0.0.1:${natsPort}`);
    vi.stubEnv('NATS_USER', 'automation');
    vi.stubEnv('NATS_PASSWORD', 'automation');
    vi.stubEnv('INTERNAL_TOKEN_AUDIENCE', 'automation-service');
    vi.stubEnv(
      'INTERNAL_TOKEN_TRUSTED_ISSUERS',
      JSON.stringify({ 'api-gateway': [{ kty: 'OKP', crv: 'Ed25519', x, kid: 'gateway-test' }] }),
    );
    const config = loadConfig(appConfigSchema);
    app = await createApplication(AppModule, {
      service: 'automation-service',
      config,
      internalToken: {
        verifier: {
          audience: config.INTERNAL_TOKEN_AUDIENCE,
          trustedIssuers: config.INTERNAL_TOKEN_TRUSTED_ISSUERS,
        },
      },
      logDestination: { write: (): void => undefined },
    });
    await app.init();
  }, 300_000);

  afterAll(async () => {
    try {
      await app?.close();
      await db?.end();
      for (const server of [exportServer, taskServer]) {
        await new Promise<void>((done) => {
          if (server === undefined) done();
          else
            server.close(() => {
              done();
            });
        });
      }
    } finally {
      vi.unstubAllEnvs();
      compose('down', '--volumes', '--remove-orphans');
    }
  }, 120_000);

  describe('the runs of Atelier Nord, ordered by deletionSequence', () => {
    it('ignores a scheduling that arrives after its own cancellation and runs its rules', async () => {
      await deliver(...deletionEvent('cancelled', atelierNord, 2));
      await deliver(...deletionEvent('scheduled', atelierNord, 1));
      expect(await state(atelierNord)).toEqual([
        { applied_sequence: 2, runs_stopped: false, deleted: false },
      ]);

      const eventId = await trigger(atelierNord);
      await vi.waitFor(async () => {
        expect(await runsOf(eventId)).toEqual([{ status: 'applied' }]);
      }, waitOptions);
      expect(taskCalls).toHaveLength(1);
    });

    it('acknowledges the triggers of a newer scheduling without recording anything', async () => {
      await deliver(...deletionEvent('scheduled', atelierNord, 3));
      await deliver(...deletionEvent('cancelled', atelierNord, 2));
      expect(await state(atelierNord)).toEqual([
        { applied_sequence: 3, runs_stopped: true, deleted: false },
      ]);

      const eventId = await trigger(atelierNord);
      expect(await jobsOf(eventId)).toEqual([]);
      expect(await runsOf(eventId)).toEqual([]);
      expect(taskCalls).toHaveLength(1);
    });

    it('completes an action job queued before the scheduling without claiming or acting', async () => {
      const sourceEventId = randomUUID();
      await runWithOrganizationContext(systemContext(atelierNord), () =>
        service()
          .get(TenantTransactionRunner)
          .run((scope) =>
            service()
              .get(JobProducer)
              .enqueue(
                scope,
                AUTOMATION_TASK_TRIGGER_QUEUE.name,
                {
                  kind: 'action',
                  source: {
                    id: sourceEventId,
                    occurredAt: new Date().toISOString(),
                    taskKey: 'CAD-482',
                    trigger: { type: 'created', actorType: 'user' },
                  },
                  ruleId,
                },
                { occurrenceKey: `action:${sourceEventId}:${ruleId}` },
              ),
          ),
      );

      await vi.waitFor(async () => {
        expect(await jobsOf(sourceEventId)).toEqual([{ state: 'completed' }]);
      }, waitOptions);
      expect(await runsOf(sourceEventId)).toEqual([]);
      expect(taskCalls).toHaveLength(1);
    });

    it('runs the rules again from a newer cancellation', async () => {
      await deliver(...deletionEvent('cancelled', atelierNord, 4));

      const eventId = await trigger(atelierNord);
      await vi.waitFor(async () => {
        expect(await runsOf(eventId)).toEqual([{ status: 'applied' }]);
      }, waitOptions);
      expect(taskCalls).toHaveLength(2);
    });

    it('applies the final deletion whatever the sequence and erases every tenant row, without automation.executed.v1', async () => {
      await deliver(...deletionEvent('scheduled', atelierNord, 7));
      await outbox(atelierNord, 'failed');
      await outbox(atelierNord, 'sent');
      await outbox(studioPivot, 'failed');
      const studioBefore = await rowsOf(studioPivot);

      await deliver(...deletionEvent('deleted', atelierNord, 5));
      await erased(atelierNord);

      expect(await state(atelierNord)).toEqual([
        { applied_sequence: 7, runs_stopped: true, deleted: true },
      ]);
      await expectErased(atelierNord);
      expect(
        await query('select id from outbox_events where organization_id = $1', [atelierNord]),
      ).toEqual([]);
      expect(await rowsOf(studioPivot)).toEqual(studioBefore);
    });

    it('lists every table holding an organization, but the two it keeps', async () => {
      const tables = await query<{ table_name: string }>(
        `select table_name from information_schema.columns
          where table_schema = 'public' and column_name = 'organization_id'`,
      );
      expect(tables.map((row) => row.table_name).sort()).toEqual(
        [
          ...SqlOrganizationDataEraser.tables,
          SqlOrganizationDataEraser.settled.table,
          ...keptTables,
        ].sort(),
      );
    });

    it('drops every later event of the deleted organization and runs none of its triggers', async () => {
      await deliver(...deletionEvent('cancelled', atelierNord, 9));
      expect(await state(atelierNord)).toEqual([
        { applied_sequence: 7, runs_stopped: true, deleted: true },
      ]);

      const eventId = await trigger(atelierNord);
      expect(await jobsOf(eventId)).toEqual([]);
      expect(await rowsOf(atelierNord)).toMatchObject({ automation_rules: 0, automation_runs: 0 });
    });
  });

  describe('the erasure job', () => {
    it('resumes an interrupted erasure from what is left and changes nothing when run again', async () => {
      await seed(resumedOrganization, 600);
      await query(
        `insert into organization_deletions
           (organization_id, applied_sequence, runs_stopped, deleted_at, next_erasure_at)
         values ($1, 2, true, now(), now() + interval '1 hour')`,
        [resumedOrganization],
      );
      const eraser = new SqlOrganizationDataEraser(service().get(TenantTransactionRunner), []);
      const context = systemContext(resumedOrganization);

      await expect(
        runWithOrganizationContext(context, () => eraser.eraseBatch(resumedOrganization)),
      ).resolves.toEqual({ outcome: 'erased', table: 'automation_runs', rows: 500 });
      expect((await rowsOf(resumedOrganization)).automation_runs).toBe(100);

      const erase = service().get(EraseOrganization);
      await expect(
        runWithOrganizationContext(context, () =>
          erase.execute({ organizationId: resumedOrganization }),
        ),
      ).resolves.toEqual({ outcome: 'erased', batches: 5, rows: 702 });
      await expectErased(resumedOrganization);
      await expect(
        runWithOrganizationContext(context, () =>
          erase.execute({ organizationId: resumedOrganization }),
        ),
      ).resolves.toEqual({ outcome: 'erased', batches: 0, rows: 0 });
    });

    it('does not finish while a trigger job runs or an outbox row is unsettled', async () => {
      await seed(busyOrganization, 1);
      const pending = await outbox(busyOrganization, 'pending');
      await query(
        `insert into organization_deletions
           (organization_id, applied_sequence, runs_stopped, deleted_at, next_erasure_at)
         values ($1, 2, true, now(), now() + interval '1 hour')`,
        [busyOrganization],
      );
      const context = systemContext(busyOrganization);
      const sourceEventId = randomUUID();
      const { jobId } = await runWithOrganizationContext(context, () =>
        service()
          .get(TenantTransactionRunner)
          .run((scope) =>
            service()
              .get(JobProducer)
              .enqueue(
                scope,
                AUTOMATION_TASK_TRIGGER_QUEUE.name,
                { kind: 'page', source: { id: sourceEventId }, after: null },
                { startAfter: new Date(Date.now() + 3_600_000) },
              ),
          ),
      );
      await query("update pgboss.job set state = 'active' where id = $1", [jobId]);
      const erase = service().get(EraseOrganization);

      await expect(
        runWithOrganizationContext(context, () =>
          erase.execute({ organizationId: busyOrganization }),
        ),
      ).rejects.toThrow('running trigger jobs');
      expect(await rowsOf(busyOrganization)).toMatchObject({
        automation_rules: 0,
        automation_runs: 0,
      });
      expect(
        await query('select erased_at from organization_deletions where organization_id = $1', [
          busyOrganization,
        ]),
      ).toEqual([{ erased_at: null }]);

      // The job finishes during the wait: the outbox row the relay has not settled keeps it open.
      await query("update pgboss.job set state = 'completed' where id = $1", [jobId]);
      await expect(
        runWithOrganizationContext(context, () =>
          erase.execute({ organizationId: busyOrganization }),
        ),
      ).rejects.toThrow('unsettled outbox rows');
      expect(await query('select id from pgboss.job where id = $1', [jobId])).toEqual([]);

      await query(`update outbox_events set status = 'sent', sent_at = now() where id = $1`, [
        pending,
      ]);
      await expect(
        runWithOrganizationContext(context, () =>
          erase.execute({ organizationId: busyOrganization }),
        ),
      ).resolves.toMatchObject({ outcome: 'erased' });
      await expectErased(busyOrganization);
      expect(
        await query('select id from outbox_events where organization_id = $1', [busyOrganization]),
      ).toEqual([]);
    });

    it('resumes an erasure whose job was given up, with a new attempt and job', async () => {
      await seed(abandonedOrganization, 2);
      await query(
        `insert into organization_deletions
           (organization_id, applied_sequence, runs_stopped, deleted_at, erasure_attempts, next_erasure_at)
         values ($1, 2, true, now() - interval '1 day', 1, now() - interval '1 minute')`,
        [abandonedOrganization],
      );

      const { resumed } = await service().get(ResumeOrganizationErasures).execute();

      expect(resumed).toBeGreaterThanOrEqual(1);
      await erased(abandonedOrganization);
      await expectErased(abandonedOrganization);
      expect(
        await query(
          'select erasure_attempts from organization_deletions where organization_id = $1',
          [abandonedOrganization],
        ),
      ).toEqual([{ erasure_attempts: 2 }]);
    });

    it('erases nothing of an organization without a tombstone', async () => {
      const before = await rowsOf(studioPivot);

      await expect(
        runWithOrganizationContext(systemContext(studioPivot), () =>
          service().get(EraseOrganization).execute({ organizationId: studioPivot }),
        ),
      ).resolves.toEqual({ outcome: 'not-deleted' });
      expect(await rowsOf(studioPivot)).toEqual(before);
    });
  });

  describe('the recovery of missed deletions', () => {
    it('records the tombstones of the export as automation-service, erases them and resumes from the stored cursor', async () => {
      await seed(recoveredOrganization, 2);
      exportPages.set('', {
        items: [
          {
            organizationId: recoveredOrganization.toUpperCase(),
            deletedAt: '2026-11-20T03:00:00Z',
            ownerUserId: camille,
            organization: { name: 'Studio Pivot' },
          },
        ],
        nextCursor: 'after-first',
      });
      exportPages.set('after-first', { items: [], nextCursor: null });
      exportCalls.length = 0;
      const recover = service().get(RecoverDeletedOrganizations);

      await expect(recover.execute()).resolves.toEqual({ pages: 2, recorded: 1, released: 0 });
      await erased(recoveredOrganization);
      expect(await query('select cursor from organization_deletion_recovery')).toEqual([
        { cursor: 'after-first' },
      ]);
      await expectErased(recoveredOrganization);

      exportCalls.length = 0;
      await expect(recover.execute()).resolves.toEqual({ pages: 1, recorded: 0, released: 0 });
      expect(exportCalls.map((call) => call.cursor)).toEqual(['after-first']);
      const token = exportCalls[0]?.authorization?.replace(/^Bearer /u, '') ?? '';
      const claims = JSON.parse(
        Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      expect(claims).toMatchObject({ iss: 'automation-service', aud: 'organization-service' });
    });

    it('restarts from the first page when the stored cursor is refused, and every day', async () => {
      const recover = service().get(RecoverDeletedOrganizations);
      await query("update organization_deletion_recovery set cursor = 'stale'");
      exportCalls.length = 0;

      await expect(recover.execute()).resolves.toEqual({ pages: 2, recorded: 0, released: 0 });
      expect(exportCalls.map((call) => call.cursor)).toEqual(['stale', null, 'after-first']);

      await query(
        `update organization_deletion_recovery
            set cursor = 'after-first', last_full_scan_at = now() - interval '25 hours'`,
      );
      exportCalls.length = 0;
      await expect(recover.execute()).resolves.toEqual({ pages: 2, recorded: 0, released: 0 });
      expect(exportCalls.map((call) => call.cursor)).toEqual([null, 'after-first']);
      expect(
        await query(
          `select cursor, full_scan_started_at, last_full_scan_at > now() - interval '1 minute' as recent
             from organization_deletion_recovery`,
        ),
      ).toEqual([{ cursor: 'after-first', full_scan_started_at: null, recent: true }]);
    });

    it('starts the runs again when a full scan a day after deleteAt finds no tombstone', async () => {
      await query(
        `insert into organization_deletions (organization_id, applied_sequence, runs_stopped, stop_delete_at)
         values ($1, 1, true, now() - interval '2 days')`,
        [missedCancellation],
      );
      await query(
        `update organization_deletion_recovery
            set full_scan_started_at = null, last_full_scan_at = now() - interval '25 hours'`,
      );

      await expect(service().get(RecoverDeletedOrganizations).execute()).resolves.toEqual({
        pages: 2,
        recorded: 0,
        released: 1,
      });
      expect(await state(missedCancellation)).toEqual([
        { applied_sequence: 1, runs_stopped: false, deleted: false },
      ]);
      expect(
        await runWithOrganizationContext(systemContext(missedCancellation), () =>
          service().get(AreOrganizationRunsStopped).execute({ organizationId: missedCancellation }),
        ),
      ).toBe(false);
    });
  });
});
