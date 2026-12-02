import type { TransactionDatabase } from '@cadenway/nest-common/database';
import { sql } from 'drizzle-orm';

import type { DeletionRecoveryPosition } from '../../../../../application/models/recovery/deletion-recovery-position.model.js';
import type { DeletionRecoveryCursor } from '../../../../../application/ports/outbound/persistence/recovery/deletion-recovery-cursor.port.js';
import { organizationDeletionRecovery } from '../../schemas/recovery/organization-deletion-recovery.schema.js';

/** `DeletionRecoveryCursor` on the singleton row of `organization_deletion_recovery`. */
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
        reconciliationDue: organizationDeletionRecovery.reconciliationDue,
      })
      .from(organizationDeletionRecovery);
    return row ?? null;
  }

  /** Stores the position, inserting the row the first time. */
  public async save(position: DeletionRecoveryPosition): Promise<void> {
    const { cursor, fullScanStartedAt, lastFullScanAt, reconciliationDue } = position;
    await this.db
      .insert(organizationDeletionRecovery)
      .values({ singleton: true, cursor, fullScanStartedAt, lastFullScanAt, reconciliationDue })
      .onConflictDoUpdate({
        target: organizationDeletionRecovery.singleton,
        set: {
          cursor,
          fullScanStartedAt,
          lastFullScanAt,
          reconciliationDue,
          updatedAt: sql`now()`,
        },
      });
  }
  // #endregion
}
