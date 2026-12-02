import type { TenantTransactionRunner, TransactionDatabase } from '@cadenway/nest-common/database';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import type { OrganizationErasureBatch } from '../../../../../application/models/erasure/organization-erasure-batch.model.js';
import type { OrganizationDataEraser } from '../../../../../application/ports/outbound/persistence/erasure/organization-data-eraser.port.js';

/**
 * Constant BATCH_ROWS
 *
 * @description
 * Rows or jobs one batch removes from one table at most.
 *
 * @type {number}
 */
const BATCH_ROWS: number = 500;

/**
 * Interface ErasedQueue
 *
 * @description
 * A queue whose jobs of a deleted organization the erasure removes.
 */
export interface ErasedQueue {
  // #region Properties
  /** The name of the queue. */
  readonly name: string;

  /**
   * Whether the queue groups its jobs by organization (`organizationConcurrency`): their `group_id`
   * is the organization in lower case, which bounds the scans to the tenant through the index of
   * pg-boss on running grouped jobs. The jobs of another queue are found by the organization of
   * their envelope.
   */
  readonly grouped: boolean;
  // #endregion
}

/**
 * Class SqlOrganizationDataEraser
 *
 * @description
 * `OrganizationDataEraser` in SQL over every tenant table of the service, the outbox rows and the
 * jobs of the organization. The erasure of a deleted organization is the one write that spans the
 * tables of the automations module and of the kit: a wholesale removal of a tenant, with no rule of a
 * module to apply and no event to emit, so it runs here as plain statements.
 *
 * Each batch is one tenant transaction of the organization of the job context, where row-level
 * security keeps every statement in that organization besides its explicit filter. It first removes
 * the jobs of the organization that do not run (waiting, retried, finished or dead-lettered) in the
 * queues it was given, then takes the first table that still holds rows of the organization and
 * removes up to 500 of them. When a table still holds rows but the statement removed none (a
 * concurrent erasure held and removed them meanwhile), the batch reports zero rows and the next one
 * looks again.
 *
 * When nothing is left, a final pass looks first for open work of the organization: a running job,
 * or an outbox row the relay has not settled (`pending` or `leased`). While one is left the batch
 * answers `busy`: a running job may still write a run, and the erasure must not finish before the
 * relay settles its outbox. It then looks again at the jobs that do not run, every table and the
 * settled outbox rows, in that order, so a job that finished or a row settled during the pass is
 * still erased. Only a batch that finds nothing anywhere answers `none-left`.
 */
export class SqlOrganizationDataEraser implements OrganizationDataEraser {
  // #region Properties
  /**
   * Every table holding an `organization_id` the erasure empties: the runs with their execution
   * claims and action snapshots, the rules, the trigger budget, then the kit's `idempotency_keys`
   * and `event_versions`. `outbox_events` is erased once the relay settled its rows
   * (`SqlOrganizationDataEraser.settled`), and `organization_deletions`, the tombstone, stays for
   * good. `tests/organization-deletion.int-spec.ts` checks that this list and these two cover every
   * table of the database with an `organization_id`: a new tenant table must be added here.
   */
  public static readonly tables: readonly string[] = [
    'automation_runs',
    'automation_rules',
    'automation_trigger_budget',
    'idempotency_keys',
    'event_versions',
  ];

  /**
   * The outbox rows of the organization the relay settled: `sent`, or `failed`, the status the
   * relay of `@cadenway/nest-messaging` parks a row in after its last attempt. The relay never reads
   * them again.
   */
  public static readonly settled: { readonly table: string; readonly where: SQL } = {
    table: 'outbox_events',
    where: sql`status in ('sent', 'failed')`,
  };

  /** The outbox rows of the organization the relay may still publish, which keep the erasure open. */
  public static readonly open: SQL = sql`status in ('pending', 'leased')`;
  // #endregion

  // #region Constructor
  /** Binds the eraser to the tenant runner and to the job queues it clears. */
  public constructor(
    private readonly tenant: TenantTransactionRunner,
    private readonly queues: readonly ErasedQueue[],
  ) {}
  // #endregion

  // #region Methods
  /** Erases one batch. */
  public eraseBatch(organizationId: string): Promise<OrganizationErasureBatch> {
    return this.tenant.run(async ({ db }): Promise<OrganizationErasureBatch> => {
      const jobs: number = await this.eraseJobs(db, organizationId);
      if (jobs > 0) return { outcome: 'erased', table: 'jobs', rows: jobs };
      const { settled, open } = SqlOrganizationDataEraser;
      const targets: readonly { readonly table: string; readonly where: SQL }[] = [
        ...SqlOrganizationDataEraser.tables.map((table: string) => ({ table, where: sql`true` })),
        settled,
      ];
      for (const { table, where } of targets) {
        const rows: number = await this.eraseRows(db, table, organizationId, where);
        if (rows > 0 || (await this.holdsRows(db, table, organizationId, where))) {
          return { outcome: 'erased', table, rows };
        }
      }
      if (
        (await this.holdsJobs(db, organizationId, sql`state = 'active'`)) ||
        (await this.holdsRows(db, settled.table, organizationId, open))
      ) {
        return { outcome: 'busy' };
      }
      if (await this.holdsJobs(db, organizationId, sql`state <> 'active'`)) {
        return { outcome: 'erased', table: 'jobs', rows: 0 };
      }
      for (const { table, where } of targets) {
        if (await this.holdsRows(db, table, organizationId, where)) {
          return { outcome: 'erased', table, rows: 0 };
        }
      }
      return { outcome: 'none-left' };
    });
  }

  /**
   * The jobs of the organization in the queues of the erasure: by their `group_id` in the grouped
   * queues, by the organization of their envelope in the others. `null` without a queue.
   */
  private jobsOf(organizationId: string): SQL | null {
    const grouped: string[] = this.queues
      .filter((queue) => queue.grouped)
      .map((queue) => queue.name);
    const other: string[] = this.queues
      .filter((queue) => !queue.grouped)
      .map((queue) => queue.name);
    const parts: SQL[] = [];
    if (grouped.length > 0) {
      parts.push(
        sql`(name = any(${`{${grouped.join(',')}}`}::text[]) and group_id = ${organizationId})`,
      );
    }
    if (other.length > 0) {
      parts.push(
        sql`(name = any(${`{${other.join(',')}}`}::text[]) and lower(data->>'organizationId') = ${organizationId})`,
      );
    }
    return parts.length === 0 ? null : sql`(${sql.join(parts, sql` or `)})`;
  }

  /** Removes up to `BATCH_ROWS` jobs of the organization that do not run. */
  private async eraseJobs(db: TransactionDatabase, organizationId: string): Promise<number> {
    const jobs: SQL | null = this.jobsOf(organizationId);
    if (jobs === null) return 0;
    const result = await db.execute(sql`
      delete from pgboss.job
      where (name, id) in (
        select name, id from pgboss.job
        where ${jobs} and state <> 'active'
        limit ${BATCH_ROWS}
      )
    `);
    return result.rowCount ?? 0;
  }

  /** Whether a job of the organization in the queues of the erasure matches `state`. */
  private async holdsJobs(
    db: TransactionDatabase,
    organizationId: string,
    state: SQL,
  ): Promise<boolean> {
    const jobs: SQL | null = this.jobsOf(organizationId);
    if (jobs === null) return false;
    const result = await db.execute<{ held: boolean }>(sql`
      select exists (select 1 from pgboss.job where ${jobs} and ${state}) as held
    `);
    return result.rows[0]?.held === true;
  }

  /** Removes up to `BATCH_ROWS` rows of the organization from one table that match `where`. */
  private async eraseRows(
    db: TransactionDatabase,
    table: string,
    organizationId: string,
    where: SQL,
  ): Promise<number> {
    const result = await db.execute(sql`
      delete from ${sql.identifier(table)}
      where organization_id = ${organizationId}::uuid and ${where}
        and ctid = any(array(
          select ctid from ${sql.identifier(table)}
          where organization_id = ${organizationId}::uuid and ${where}
          limit ${BATCH_ROWS}
        ))
    `);
    return result.rowCount ?? 0;
  }

  /** Whether the table still holds a row of the organization that matches `where`. */
  private async holdsRows(
    db: TransactionDatabase,
    table: string,
    organizationId: string,
    where: SQL,
  ): Promise<boolean> {
    const result = await db.execute<{ held: boolean }>(sql`
      select exists (
        select 1 from ${sql.identifier(table)}
        where organization_id = ${organizationId}::uuid and ${where}
      ) as held
    `);
    return result.rows[0]?.held === true;
  }
  // #endregion
}
