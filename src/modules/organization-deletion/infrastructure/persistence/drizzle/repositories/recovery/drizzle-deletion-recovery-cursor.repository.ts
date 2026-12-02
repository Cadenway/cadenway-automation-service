import type { TransactionDatabase } from '@cadenway/nest-common/database';
import { sql } from 'drizzle-orm';

import type { DeletionRecoveryCursor } from '../../../../../application/ports/outbound/persistence/recovery/deletion-recovery-cursor.port.js';
import { organizationDeletionRecovery } from '../../schemas/recovery/organization-deletion-recovery.schema.js';

/** `DeletionRecoveryCursor` on the singleton row of `organization_deletion_recovery`. */
export class DrizzleDeletionRecoveryCursor implements DeletionRecoveryCursor {
  // #region Constructor
  /** Binds the cursor to the query builders of the transaction. */
  public constructor(private readonly db: TransactionDatabase) {}
  // #endregion

  // #region Methods
  /** Reads the stored cursor, `null` before the first stored page. */
  public async read(): Promise<string | null> {
    const [row] = await this.db
      .select({ cursor: organizationDeletionRecovery.cursor })
      .from(organizationDeletionRecovery);
    return row?.cursor ?? null;
  }

  /** Stores the cursor, inserting the row the first time. */
  public async save(cursor: string): Promise<void> {
    await this.db
      .insert(organizationDeletionRecovery)
      .values({ singleton: true, cursor })
      .onConflictDoUpdate({
        target: organizationDeletionRecovery.singleton,
        set: { cursor, updatedAt: sql`now()` },
      });
  }
  // #endregion
}
