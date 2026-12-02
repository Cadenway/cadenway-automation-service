import { GetBillingQuotaStatusInternalResponse } from '@cadenway/contracts/validators/internal/billing-service';
import type { InternalHttpClient, InternalRequestInit } from '@cadenway/nest-common';
import { Logger } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';

import type { AutomationRunsQuotaStatus } from '../../../application/models/runs/automation-runs-quota-status.model.js';
import type { AutomationRunsQuota } from '../../../application/ports/outbound/quotas/runs/automation-runs-quota.port.js';
import { getBillingServiceInternalRoutes } from './generated/billing-service.js';

/** The contract allows keeping a status for 30 to 60 seconds per organization. */
const minimumKeepMs = 30_000;
const maximumKeepMs = 60_000;
const defaultMaxEntries = 10_000;
/** Longest time for both reads of one status together, in milliseconds. */
const readBudgetMs = 5_000;
const quotaStatus = GetBillingQuotaStatusInternalResponse.strict();
const unavailableReads = metrics
  .getMeter('automation-service')
  .createCounter('automation.quota.status.unavailable', {
    description: 'Billing quota status reads that failed open.',
  });

interface CachedStatus {
  // #region Properties
  /** The status as returned to callers. */
  readonly status: AutomationRunsQuotaStatus;

  /** Epoch milliseconds after which the status is read again. */
  readonly expiresAt: number;
  // #endregion
}

/** Options of the adapter; meant for tests. */
interface BillingAutomationRunsQuotaOptions {
  // #region Properties
  /** Current epoch milliseconds. */
  readonly now?: () => number;

  /** Most organizations whose status is kept at once. */
  readonly maxEntries?: number;
  // #endregion
}

function keepMs(cacheControl: string | null): number {
  const maxAge = /(?:^|,)\s*max-age=(\d+)\s*(?:,|$)/iu.exec(cacheControl ?? '')?.[1];
  const requested = maxAge === undefined ? maximumKeepMs : Number(maxAge) * 1_000;
  return Math.min(maximumKeepMs, Math.max(minimumKeepMs, requested));
}

/**
 * Reads `getBillingQuotaStatusInternal` as the system actor `automation-service`, for the
 * organization in the token claim, and keeps each status for 30 to 60 seconds per organization
 * (from `Cache-Control: max-age`), never past the `period.end` of the month it describes.
 * Concurrent reads for one organization share a single call. A status of an already ended month
 * is read once more and never decides alone. Any failure (`503
 * billing.unavailable`, timeout, open circuit, refused token, invalid answer) resolves
 * `unavailable` and is not kept, so the caller fails open.
 */
export class BillingAutomationRunsQuota implements AutomationRunsQuota {
  // #region Properties
  /** The generated Billing operation using the shared internal HTTP transport. */
  private readonly routes: ReturnType<typeof getBillingServiceInternalRoutes>;

  /** Kept statuses, oldest insertion first. */
  private readonly statuses = new Map<string, CachedStatus>();

  /** Reads in flight, one per organization. */
  private readonly reads = new Map<string, Promise<AutomationRunsQuotaStatus>>();

  /** Logs failed reads without details from Billing. */
  private readonly logger = new Logger(BillingAutomationRunsQuota.name);

  /** Clock in epoch milliseconds. */
  private readonly now: () => number;

  /** Bound of the kept statuses. */
  private readonly maxEntries: number;
  // #endregion

  // #region Constructor
  /** Binds the signed Billing transport. */
  public constructor(billing: InternalHttpClient, options: BillingAutomationRunsQuotaOptions = {}) {
    this.routes = getBillingServiceInternalRoutes((path, init) => {
      if (typeof path !== 'string') throw new Error('Expected a generated Billing request path.');
      return billing.fetch(path, init);
    });
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? defaultMaxEntries;
  }
  // #endregion

  // #region Methods
  /**
   * Returns the kept status, unless `fresh` asks Billing again, or reads it once for all
   * concurrent callers of the organization.
   */
  public async status(
    organizationId: string,
    signal?: AbortSignal,
    fresh = false,
  ): Promise<AutomationRunsQuotaStatus> {
    signal?.throwIfAborted();
    const key = organizationId.toLowerCase();
    const kept = this.statuses.get(key);
    if (!fresh && kept !== undefined && this.now() < kept.expiresAt) return kept.status;
    let read = this.reads.get(key);
    if (read === undefined) {
      read = this.read(key).finally(() => this.reads.delete(key));
      this.reads.set(key, read);
    }
    const status = await read;
    signal?.throwIfAborted();
    return status;
  }

  /**
   * Calls Billing outside any caller's cancellation so that a shared read is not cut short. A
   * status whose month has already ended when it arrives, as around midnight UTC on the first
   * day of a month, decides nothing: it is read once more within the read budget, and the
   * execution fails open when the second answer is not current either.
   */
  private async read(organizationId: string): Promise<AutomationRunsQuotaStatus> {
    const options: InternalRequestInit = {
      claims: { organizationId, actor: { type: 'system', id: 'automation-service' } },
      signal: AbortSignal.timeout(readBudgetMs),
    };
    try {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const response = await this.routes.getBillingQuotaStatusInternal(options);
        const parsed = response.status === 200 ? quotaStatus.safeParse(response.data) : undefined;
        if (parsed?.success !== true) throw new Error('Billing returned an invalid quota status.');
        const { period, automationRuns } = parsed.data;
        const readAt = this.now();
        const periodEnd = Date.parse(period.end);
        if (periodEnd <= readAt) continue;
        const expiresAt = Math.min(
          readAt + keepMs(response.headers.get('Cache-Control')),
          periodEnd,
        );
        const status: AutomationRunsQuotaStatus = automationRuns.exceeded
          ? { kind: 'exceeded', periodEnd: new Date(periodEnd) }
          : { kind: 'available' };
        this.keep(organizationId, { status, expiresAt });
        return status;
      }
      throw new Error('Billing returned the status of a month that has ended.');
    } catch {
      unavailableReads.add(1);
      this.logger.warn('Billing quota status unavailable; the automation run is not limited.');
      return { kind: 'unavailable' };
    }
  }

  /** Keeps a status and bounds the memory used by expired and least recent entries. */
  private keep(organizationId: string, status: CachedStatus): void {
    this.statuses.delete(organizationId);
    this.statuses.set(organizationId, status);
    if (this.statuses.size <= this.maxEntries) return;
    const now = this.now();
    for (const [key, entry] of this.statuses) {
      if (entry.expiresAt <= now) this.statuses.delete(key);
    }
    for (const key of this.statuses.keys()) {
      if (this.statuses.size <= this.maxEntries) break;
      this.statuses.delete(key);
    }
  }
  // #endregion
}
