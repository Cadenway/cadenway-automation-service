import type { TenantTransactionRunner, TransactionDatabase } from '@cadenway/nest-common/database';
import { sql } from 'drizzle-orm';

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
 * Class SqlOrganizationDataEraser
 *
 * @description
 * `OrganizationDataEraser` in SQL over every tenant table of the service and the waiting jobs of
 * its queues. The erasure of a deleted organization is the one write that spans the tables of the
 * automations module and of the kit: a wholesale removal of a tenant, with no rule of a module to
 * apply and no event to emit, so it runs here as plain statements.
 *
 * Each batch is one tenant transaction of the organization of the job context, where row-level
 * security keeps every statement in that organization besides its explicit filter. It first removes
 * the jobs of the organization in the queues it was given (every one but the erasure's own, with
 * their dead letters, and never a running job), then takes the first table that still holds rows of
 * the organization and removes up to 500 of them. When a table still holds rows but the statement
 * removed none (a concurrent erasure held and removed them meanwhile), the batch reports zero rows
 * and the next one looks again; only a batch that finds nothing anywhere answers `none-left`.
 */
export class SqlOrganizationDataEraser implements OrganizationDataEraser {
  // #region Properties
  /**
   * Every table holding an `organization_id` the erasure empties: the runs with their execution
   * claims and action snapshots, the rules, the trigger budget, then the kit's `idempotency_keys`
   * and `event_versions`. Two tables holding an `organization_id` stay: `organization_deletions`,
   * the tombstone kept for good, and `outbox_events`, whose pending rows the relay still publishes
   * and whose sent rows the kit's retention removes. `tests/organization-deletion.int-spec.ts` checks
   * that this list and these two cover every table of the database with an `organization_id`: a new
   * tenant table must be added here.
   */
  public static readonly tables: readonly string[] = [
    'automation_runs',
    'automation_rules',
    'automation_trigger_budget',
    'idempotency_keys',
    'event_versions',
  ];
  // #endregion

  // #region Constructor
  /** Binds the eraser to the tenant runner and to the job queues it clears. */
  public constructor(
    private readonly tenant: TenantTransactionRunner,
    private readonly queues: readonly string[],
  ) {}
  // #endregion

  // #region Methods
  /** Erases one batch. */
  public eraseBatch(organizationId: string): Promise<OrganizationErasureBatch> {
    return this.tenant.run(async ({ db }): Promise<OrganizationErasureBatch> => {
      const jobs: number = await this.eraseJobs(db, organizationId);
      if (jobs > 0) return { outcome: 'erased', table: 'jobs', rows: jobs };
      for (const table of SqlOrganizationDataEraser.tables) {
        const rows: number = await this.eraseRows(db, table, organizationId);
        if (rows > 0 || (await this.holdsRows(db, table, organizationId))) {
          return { outcome: 'erased', table, rows };
        }
      }
      return { outcome: 'none-left' };
    });
  }

  /** Removes the waiting, retried, finished and dead-lettered jobs of the organization. */
  private async eraseJobs(db: TransactionDatabase, organizationId: string): Promise<number> {
    if (this.queues.length === 0) return 0;
    const queues: string = `{${this.queues.join(',')}}`;
    const result = await db.execute(sql`
      delete from pgboss.job
      where (name, id) in (
        select name, id from pgboss.job
        where name = any(${queues}::text[])
          and state <> 'active'
          and lower(data->>'organizationId') = ${organizationId}
        limit ${BATCH_ROWS}
      )
    `);
    return result.rowCount ?? 0;
  }

  /** Removes up to `BATCH_ROWS` rows of the organization from one table. */
  private async eraseRows(
    db: TransactionDatabase,
    table: string,
    organizationId: string,
  ): Promise<number> {
    const result = await db.execute(sql`
      delete from ${sql.identifier(table)}
      where organization_id = ${organizationId}::uuid
        and ctid = any(array(
          select ctid from ${sql.identifier(table)}
          where organization_id = ${organizationId}::uuid
          limit ${BATCH_ROWS}
        ))
    `);
    return result.rowCount ?? 0;
  }

  /** Whether the table still holds a row of the organization. */
  private async holdsRows(
    db: TransactionDatabase,
    table: string,
    organizationId: string,
  ): Promise<boolean> {
    const result = await db.execute<{ held: boolean }>(sql`
      select exists (
        select 1 from ${sql.identifier(table)} where organization_id = ${organizationId}::uuid
      ) as held
    `);
    return result.rows[0]?.held === true;
  }
  // #endregion
}
