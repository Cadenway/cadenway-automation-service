import type { TransactionDatabase } from '@cadenway/nest-common/database';
import { eq, isNull, lt, or, sql } from 'drizzle-orm';

import type { DeletionRecoveryPosition } from '../../../../../application/models/recovery/deletion-recovery-position.model.js';
import type { StopReconciliationPosition } from '../../../../../application/models/recovery/stop-reconciliation-position.model.js';
import type { DeletionRecoveryCursor } from '../../../../../application/ports/outbound/persistence/recovery/deletion-recovery-cursor.port.js';
import { organizationDeletionRecovery } from '../../schemas/recovery/organization-deletion-recovery.schema.js';

/**
 * `DeletionRecoveryCursor` on the singleton row of `organization_deletion_recovery`. The tombstone
 * position and the reconciliation are written by separate statements, each touching its own
 * columns, and every reconciliation write is conditional on the scan that identifies it.
 */
export class DrizzleDeletionRecoveryCursor implements DeletionRecoveryCursor {
  // #region Constructor
  /** Binds the cursor to the query builders of the transaction. */
  public constructor(private readonly db: TransactionDatabase) {}
  // #endregion

  // #region Methods
  /** Reads the stored position, `null` before the first stored page. */
  public async read(): Promise<DeletionRecoveryPosition | null> {
    const [row] = await this.db
      .select({
        cursor: organizationDeletionRecovery.cursor,
        fullScanStartedAt: organizationDeletionRecovery.fullScanStartedAt,
        lastFullScanAt: organizationDeletionRecovery.lastFullScanAt,
      })
      .from(organizationDeletionRecovery);
    return row ?? null;
  }

  /** Stores the position, inserting the row the first time. */
  public async save(position: DeletionRecoveryPosition): Promise<void> {
    const { cursor, fullScanStartedAt, lastFullScanAt } = position;
    await this.db
      .insert(organizationDeletionRecovery)
      .values({ singleton: true, cursor, fullScanStartedAt, lastFullScanAt })
      .onConflictDoUpdate({
        target: organizationDeletionRecovery.singleton,
        set: { cursor, fullScanStartedAt, lastFullScanAt, updatedAt: sql`now()` },
      });
  }

  /** Starts a reconciliation of the scan unless one of a scan as recent or newer is due. */
  public async markReconciliationDue(scanStartedAt: Date): Promise<void> {
    await this.db
      .update(organizationDeletionRecovery)
      .set({
        reconciliationScanAt: scanStartedAt,
        reconciliationCursor: null,
        reconciliationExported: false,
        reconciliationConfirmedAfter: null,
        updatedAt: sql`now()`,
      })
      .where(
        or(
          isNull(organizationDeletionRecovery.reconciliationScanAt),
          lt(organizationDeletionRecovery.reconciliationScanAt, scanStartedAt),
        ),
      );
  }

  /** Reads the reconciliation due, `null` when none is. */
  public async readReconciliation(): Promise<StopReconciliationPosition | null> {
    const [row] = await this.db
      .select({
        scanStartedAt: organizationDeletionRecovery.reconciliationScanAt,
        cursor: organizationDeletionRecovery.reconciliationCursor,
        exported: organizationDeletionRecovery.reconciliationExported,
        confirmedAfter: organizationDeletionRecovery.reconciliationConfirmedAfter,
      })
      .from(organizationDeletionRecovery);
    if (row === undefined || row.scanStartedAt === null) return null;
    return {
      scanStartedAt: row.scanStartedAt,
      cursor: row.cursor,
      exported: row.exported,
      confirmedAfter: row.confirmedAfter,
    };
  }

  /** Stores the progress while the same reconciliation is due. */
  public async advanceReconciliation(position: StopReconciliationPosition): Promise<boolean> {
    const written = await this.db
      .update(organizationDeletionRecovery)
      .set({
        reconciliationCursor: position.cursor,
        reconciliationExported: position.exported,
        reconciliationConfirmedAfter: position.confirmedAfter,
        updatedAt: sql`now()`,
      })
      .where(eq(organizationDeletionRecovery.reconciliationScanAt, position.scanStartedAt))
      .returning({ singleton: organizationDeletionRecovery.singleton });
    return written.length === 1;
  }

  /** Clears the reconciliation while it is the one due. */
  public async finishReconciliation(scanStartedAt: Date): Promise<boolean> {
    const written = await this.db
      .update(organizationDeletionRecovery)
      .set({
        reconciliationScanAt: null,
        reconciliationCursor: null,
        reconciliationExported: false,
        reconciliationConfirmedAfter: null,
        updatedAt: sql`now()`,
      })
      .where(eq(organizationDeletionRecovery.reconciliationScanAt, scanStartedAt))
      .returning({ singleton: organizationDeletionRecovery.singleton });
    return written.length === 1;
  }
  // #endregion
}
