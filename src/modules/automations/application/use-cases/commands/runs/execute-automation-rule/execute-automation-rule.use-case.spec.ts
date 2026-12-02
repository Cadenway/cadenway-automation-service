import { describe, expect, it, vi } from 'vitest';

import { AutomationRule } from '../../../../../domain/aggregates/rules/automation-rule.aggregate.js';
import type { AutomationRunClaim } from '../../../../models/runs/automation-run-claim.model.js';
import type { AutomationRun } from '../../../../models/runs/automation-run.model.js';
import type { AutomationRunsQuotaStatus } from '../../../../models/runs/automation-runs-quota-status.model.js';
import type { AutomationActionExecutor } from '../../../../ports/outbound/actions/runs/automation-action-executor.port.js';
import type { AutomationRunsQuota } from '../../../../ports/outbound/quotas/runs/automation-runs-quota.port.js';
import type { AutomationRunSkips } from '../../../../ports/outbound/telemetry/runs/automation-run-skips.port.js';
import type { AutomationRunsTransaction } from '../../../../ports/outbound/transactions/runs/automation-runs-transaction.port.js';
import type { AutomationRunsUnitOfWork } from '../../../../ports/outbound/transactions/runs/automation-runs-unit-of-work.port.js';
import { ExecuteAutomationRule } from './execute-automation-rule.use-case.js';

const organizationId = '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b31';
const ruleId = '019a700b-1a2b-7c3d-8e4f-5a6b7c8d9e01';
const authorId = '019a5f3c-a0b1-7c2d-9e3f-5a6b7c8d9e32';
const sourceEventId = '019a700b-1a2b-7c3d-8e4f-5a6b7c8d9e02';
const runId = '019a700b-1a2b-7c3d-8e4f-5a6b7c8d9e03';
const time = new Date('2026-11-20T08:05:00Z');
const action = { type: 'assign', userId: authorId } as const;
const baseActions = ['assign', 'priority'] as const;
const input = {
  organizationId,
  ruleId,
  sourceEventId,
  taskKey: 'CAD-482',
  allowNewReservation: true,
  fact: { organizationId, actorType: 'user', type: 'created' } as const,
};
const pending: AutomationRun = {
  organizationId,
  id: runId,
  ruleId,
  sourceEventId,
  taskKey: input.taskKey,
  ruleAuthorUserId: authorId,
  action,
  status: 'pending',
  createdAt: time,
  updatedAt: time,
  executedAt: null,
  executionDecided: true,
};
const leaseToken = '019a700b-1a2b-7c3d-8e4f-5a6b7c8d9e04';
const claimOf = (run: AutomationRun): AutomationRunClaim => ({ run, leaseToken });
const claimed = claimOf(pending);
const rule = AutomationRule.create(
  {
    organizationId,
    ruleId,
    ruleAuthorUserId: authorId,
    createdAt: time,
    trigger: { type: 'created' },
    action,
  },
  { statuses: ['todo'], priorities: ['high'] },
);

function setup(): {
  readonly transaction: AutomationRunsTransaction;
  readonly work: AutomationRunsUnitOfWork;
  readonly actions: AutomationActionExecutor;
} {
  const transaction: AutomationRunsTransaction = {
    findBySource: vi.fn().mockResolvedValue(null),
    lockRule: vi.fn().mockResolvedValue(rule),
    reserve: vi.fn().mockResolvedValue(claimed),
    // Leases whatever pending run the latest lookup returned, as an expired or absent lease would.
    claim: vi.fn(async () => {
      const lookups = vi.mocked(transaction.findBySource).mock.results;
      const last = await (lookups.at(-1)?.value as Promise<AutomationRun | null> | undefined);
      return last?.status === 'pending' ? claimOf(last) : null;
    }),
    decideExecution: vi.fn().mockResolvedValue(true),
    release: vi.fn().mockResolvedValue(true),
    skip: vi.fn().mockResolvedValue('skipped'),
    settle: vi.fn().mockResolvedValue(true),
    appendExecuted: vi.fn().mockResolvedValue(undefined),
  };
  const work: AutomationRunsUnitOfWork = {
    run: async <T>(tenant: string, callback: (tx: AutomationRunsTransaction) => Promise<T>) => {
      expect(tenant).toBe(organizationId);
      return callback(transaction);
    },
  };
  const actions: AutomationActionExecutor = { execute: vi.fn().mockResolvedValue('applied') };
  return { transaction, work, actions };
}

const periodEnd = new Date('2027-01-01T00:00:00Z');

function statusOf(kind: AutomationRunsQuotaStatus['kind']): AutomationRunsQuotaStatus {
  return kind === 'exceeded' ? { kind, periodEnd } : { kind };
}

function quota(kind: AutomationRunsQuotaStatus['kind']): {
  readonly enforcement: { readonly quota: AutomationRunsQuota; readonly skips: AutomationRunSkips };
} {
  return {
    enforcement: {
      quota: { status: vi.fn().mockResolvedValue(statusOf(kind)) },
      skips: { recorded: vi.fn() },
    },
  };
}

describe('ExecuteAutomationRule', () => {
  it('reserves the current rule and author before calling its owner and records one fact', async () => {
    const { transaction, work, actions } = setup();
    const command = new ExecuteAutomationRule(work, actions, baseActions, () => time);

    await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });
    expect(transaction.reserve).toHaveBeenCalledWith({
      ruleId,
      sourceEventId,
      taskKey: 'CAD-482',
      ruleAuthorUserId: authorId,
      action,
      executionDecided: true,
    });
    expect(actions.execute).toHaveBeenCalledWith(pending, undefined);
    expect(transaction.settle).toHaveBeenCalledWith(claimed, 'applied');
    expect(transaction.appendExecuted).toHaveBeenCalledExactlyOnceWith(pending);
    expect(transaction.decideExecution).not.toHaveBeenCalled();
    expect(vi.mocked(transaction.reserve).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(actions.execute).mock.invocationCallOrder[0] ?? 0,
    );
  });

  it.each([
    ['deleted', null, input.fact],
    ['disabled', rule.setEnabled(false), input.fact],
    ['an automation actor', rule, { ...input.fact, actorType: 'automation' as const }],
  ])('ignores %s before reserving', async (_label, currentRule, fact) => {
    const { transaction, work, actions } = setup();
    vi.mocked(transaction.lockRule).mockResolvedValue(currentRule);
    await expect(
      new ExecuteAutomationRule(work, actions, baseActions, () => time).execute({ ...input, fact }),
    ).resolves.toEqual({
      status: 'ignored',
    });
    expect(transaction.reserve).not.toHaveBeenCalled();
    expect(actions.execute).not.toHaveBeenCalled();
  });

  it.each([
    { type: 'comment', body: 'Ready for review' },
    { type: 'notify', userId: authorId },
  ] as const)(
    'ignores a queued $type action when it cannot be reserved',
    async (unavailableAction) => {
      const { transaction, work, actions } = setup();
      const currentRule = AutomationRule.restore(
        { ...rule.snapshot(), action: unavailableAction },
        {
          statuses: ['todo'],
          priorities: ['high'],
        },
      );
      vi.mocked(transaction.lockRule).mockResolvedValue(currentRule);

      await expect(
        new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(input),
      ).resolves.toEqual({ status: 'ignored' });
      expect(transaction.reserve).not.toHaveBeenCalled();
      expect(actions.execute).not.toHaveBeenCalled();
    },
  );

  it('resumes the same decision after a lost downstream response even when the rule is gone', async () => {
    const { transaction, work, actions } = setup();
    vi.mocked(transaction.findBySource).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    vi.mocked(actions.execute).mockRejectedValueOnce(new Error('response lost'));
    const command = new ExecuteAutomationRule(work, actions, baseActions, () => time);
    await expect(command.execute(input)).rejects.toThrow('response lost');
    expect(transaction.settle).not.toHaveBeenCalled();

    vi.mocked(transaction.findBySource).mockResolvedValue(pending);
    vi.mocked(transaction.lockRule).mockResolvedValue(null);
    await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });
    expect(actions.execute).toHaveBeenLastCalledWith(pending, undefined);
    expect(transaction.reserve).toHaveBeenCalledOnce();
    expect(transaction.appendExecuted).toHaveBeenCalledOnce();
  });

  it.each([
    { type: 'comment', body: 'Le sprint est prêt pour la revue.' },
    { type: 'notify', userId: authorId },
  ] as const)(
    'retries a reserved $type with the original action and execution identity after a lost response',
    async (reservedAction) => {
      const { transaction, work, actions } = setup();
      const reserved: AutomationRun = { ...pending, action: reservedAction };
      vi.mocked(transaction.findBySource).mockResolvedValue(reserved);
      vi.mocked(actions.execute).mockRejectedValueOnce(new Error('response lost'));
      const command = new ExecuteAutomationRule(work, actions, baseActions, () => time);

      await expect(command.execute(input)).rejects.toThrow('response lost');
      expect(transaction.settle).not.toHaveBeenCalled();
      await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });

      expect(actions.execute).toHaveBeenCalledTimes(2);
      expect(actions.execute).toHaveBeenNthCalledWith(1, reserved, undefined);
      expect(actions.execute).toHaveBeenNthCalledWith(2, reserved, undefined);
      expect(transaction.reserve).not.toHaveBeenCalled();
      expect(transaction.appendExecuted).toHaveBeenCalledOnce();
    },
  );

  it('finds a concurrent reservation after acquiring a rule lock', async () => {
    const { transaction, work, actions } = setup();
    vi.mocked(transaction.findBySource).mockResolvedValueOnce(null).mockResolvedValueOnce(pending);
    vi.mocked(transaction.lockRule).mockResolvedValue(null);
    await expect(
      new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(input),
    ).resolves.toEqual({
      status: 'applied',
      runId,
    });
    expect(transaction.reserve).not.toHaveBeenCalled();
  });

  it('settles an existing reservation during a pause and ignores an unreserved action', async () => {
    const { transaction, work, actions } = setup();
    const command = new ExecuteAutomationRule(work, actions, baseActions, () => time);
    const recovery = { ...input, allowNewReservation: false };

    await expect(command.execute(recovery)).resolves.toEqual({ status: 'ignored' });
    expect(actions.execute).not.toHaveBeenCalled();
    expect(transaction.lockRule).not.toHaveBeenCalled();

    const reserved: AutomationRun = {
      ...pending,
      action: { type: 'comment', body: 'Ready for review' },
    };
    vi.mocked(transaction.findBySource).mockResolvedValue(reserved);
    await expect(command.execute(recovery)).resolves.toEqual({ status: 'applied', runId });

    expect(transaction.reserve).not.toHaveBeenCalled();
    expect(actions.execute).toHaveBeenCalledExactlyOnceWith(reserved, undefined);
    expect(transaction.settle).toHaveBeenCalledExactlyOnceWith(claimOf(reserved), 'applied');
    expect(transaction.appendExecuted).toHaveBeenCalledExactlyOnceWith(reserved);
  });

  it('does not execute or emit again for an already completed run', async () => {
    const { transaction, work, actions } = setup();
    vi.mocked(transaction.findBySource).mockResolvedValue({ ...pending, status: 'applied' });
    await expect(
      new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(input),
    ).resolves.toEqual({
      status: 'applied',
      runId,
    });
    expect(actions.execute).not.toHaveBeenCalled();
    expect(transaction.appendExecuted).not.toHaveBeenCalled();
    expect(transaction.claim).not.toHaveBeenCalled();
  });

  it('does not resend a pending action beyond the downstream receipt window', async () => {
    const { transaction, work, actions } = setup();
    vi.mocked(transaction.findBySource).mockResolvedValue(pending);
    const command = new ExecuteAutomationRule(
      work,
      actions,
      baseActions,
      () => new Date(time.getTime() + 23 * 60 * 60 * 1_000),
    );
    await expect(command.execute(input)).rejects.toThrow('outside its downstream retry window');
    expect(actions.execute).not.toHaveBeenCalled();
    expect(transaction.settle).not.toHaveBeenCalled();
    expect(transaction.appendExecuted).not.toHaveBeenCalled();
  });

  it('resumes a pending action within the downstream receipt window', async () => {
    const { transaction, work, actions } = setup();
    vi.mocked(transaction.findBySource).mockResolvedValue(pending);
    const command = new ExecuteAutomationRule(
      work,
      actions,
      baseActions,
      () => new Date(time.getTime() + 23 * 60 * 60 * 1_000 - 1),
    );
    await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });
    expect(actions.execute).toHaveBeenCalledOnce();
  });

  it('forwards cancellation to the downstream action', async () => {
    const { work, actions } = setup();
    const controller = new AbortController();
    await new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(
      input,
      controller.signal,
    );
    expect(actions.execute).toHaveBeenCalledWith(pending, controller.signal);
  });

  it('does not start a downstream action after cancellation', async () => {
    const { transaction, work, actions } = setup();
    const controller = new AbortController();
    vi.mocked(transaction.reserve).mockImplementation(() => {
      controller.abort();
      return Promise.resolve(claimed);
    });
    await expect(
      new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(
        input,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(actions.execute).not.toHaveBeenCalled();
    expect(transaction.settle).not.toHaveBeenCalled();
  });

  it('refuses a reservation whose timestamp is significantly in the future', async () => {
    const { transaction, work, actions } = setup();
    vi.mocked(transaction.findBySource).mockResolvedValue({
      ...pending,
      createdAt: new Date(time.getTime() + 60_001),
    });
    await expect(
      new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(input),
    ).rejects.toThrow('outside its downstream retry window');
    expect(actions.execute).not.toHaveBeenCalled();
  });

  it('does not emit for a no-op and commits nothing once its lease was taken over', async () => {
    const { transaction, work, actions } = setup();
    vi.mocked(actions.execute).mockResolvedValueOnce('no_op').mockResolvedValueOnce('applied');
    const command = new ExecuteAutomationRule(work, actions, baseActions, () => time);
    await expect(command.execute(input)).resolves.toEqual({ status: 'no_op', runId });
    vi.mocked(transaction.settle).mockResolvedValue(false);
    await expect(command.execute(input)).rejects.toThrow('Another delivery holds');
    expect(transaction.appendExecuted).not.toHaveBeenCalled();
  });

  it('propagates an outbox failure to roll back the settlement', async () => {
    const { transaction, work, actions } = setup();
    vi.mocked(transaction.appendExecuted).mockRejectedValue(new Error('outbox unavailable'));
    await expect(
      new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(input),
    ).rejects.toThrow('outbox unavailable');
    expect(transaction.settle).toHaveBeenCalledWith(claimed, 'applied');
  });

  it('rejects mismatched tenants and source identities', async () => {
    const { transaction, work, actions } = setup();
    const command = new ExecuteAutomationRule(work, actions, baseActions, () => time);
    await expect(
      command.execute({ ...input, fact: { ...input.fact, organizationId: authorId } }),
    ).rejects.toThrow('organization');
    vi.mocked(transaction.findBySource).mockResolvedValue({ ...pending, taskKey: 'CAD-483' });
    await expect(command.execute(input)).rejects.toThrow('changed task');
    expect(actions.execute).not.toHaveBeenCalled();
  });

  describe('one decision per execution key', () => {
    it.each(['applied', 'no_op', 'skipped'] as const)(
      'ends on a recorded %s outcome without claiming, reading the quota or acting',
      async (status) => {
        const { transaction, work, actions } = setup();
        const { enforcement } = quota('available');
        vi.mocked(transaction.findBySource).mockResolvedValue({ ...pending, status });
        const command = new ExecuteAutomationRule(
          work,
          actions,
          baseActions,
          () => time,
          enforcement,
        );

        await expect(command.execute(input)).resolves.toEqual({ status, runId });
        expect(transaction.claim).not.toHaveBeenCalled();
        expect(enforcement.quota.status).not.toHaveBeenCalled();
        expect(actions.execute).not.toHaveBeenCalled();
        expect(transaction.settle).not.toHaveBeenCalled();
      },
    );

    it('fails for redelivery while another delivery holds a live claim', async () => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota('available');
      vi.mocked(transaction.findBySource).mockResolvedValue(pending);
      vi.mocked(transaction.claim).mockResolvedValue(null);
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).rejects.toThrow('Another delivery holds');
      expect(enforcement.quota.status).not.toHaveBeenCalled();
      expect(actions.execute).not.toHaveBeenCalled();
      expect(transaction.settle).not.toHaveBeenCalled();
    });

    it('fails for redelivery when a concurrent delivery created the execution first', async () => {
      const { transaction, work, actions } = setup();
      vi.mocked(transaction.reserve).mockResolvedValue(null);

      await expect(
        new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(input),
      ).rejects.toThrow('Another delivery holds');
      expect(actions.execute).not.toHaveBeenCalled();
    });

    it('returns the outcome another delivery recorded while this one tried to claim', async () => {
      const { transaction, work, actions } = setup();
      vi.mocked(transaction.findBySource)
        .mockResolvedValueOnce(pending)
        .mockResolvedValueOnce({ ...pending, status: 'skipped' });
      vi.mocked(transaction.claim).mockResolvedValue(null);

      await expect(
        new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(input),
      ).resolves.toEqual({ status: 'skipped', runId });
      expect(actions.execute).not.toHaveBeenCalled();
    });

    it('takes over an expired claim and resumes a decided execution without a quota read', async () => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota('exceeded');
      vi.mocked(transaction.findBySource).mockResolvedValue(pending);
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });
      expect(transaction.claim).toHaveBeenCalledExactlyOnceWith(runId);
      expect(enforcement.quota.status).not.toHaveBeenCalled();
      expect(transaction.skip).not.toHaveBeenCalled();
      expect(actions.execute).toHaveBeenCalledExactlyOnceWith(pending, undefined);
      expect(transaction.settle).toHaveBeenCalledExactlyOnceWith(claimed, 'applied');
    });

    it('releases its lease when the action fails so that the retry claims it at once', async () => {
      const { transaction, work, actions } = setup();
      vi.mocked(actions.execute).mockRejectedValueOnce(new Error('response lost'));
      const command = new ExecuteAutomationRule(work, actions, baseActions, () => time);

      await expect(command.execute(input)).rejects.toThrow('response lost');
      expect(transaction.release).toHaveBeenCalledExactlyOnceWith(claimed);
      expect(transaction.settle).not.toHaveBeenCalled();
    });

    it('reports the action failure even when the release fails', async () => {
      const { transaction, work, actions } = setup();
      vi.mocked(actions.execute).mockRejectedValueOnce(new Error('response lost'));
      vi.mocked(transaction.release).mockRejectedValueOnce(new Error('database unavailable'));

      await expect(
        new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(input),
      ).rejects.toThrow('response lost');
    });
    it('does not act when its lease is taken over before the decision is recorded', async () => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota('available');
      vi.mocked(transaction.reserve).mockResolvedValue(
        claimOf({ ...pending, executionDecided: false }),
      );
      vi.mocked(transaction.decideExecution).mockResolvedValue(false);
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).rejects.toThrow('Another delivery holds');
      expect(actions.execute).not.toHaveBeenCalled();
      expect(transaction.settle).not.toHaveBeenCalled();
    });
  });

  describe('monthly automation run allowance', () => {
    const undecided: AutomationRun = { ...pending, executionDecided: false };

    it('reserves an undecided execution and skips it once the allowance is used up', async () => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota('exceeded');
      vi.mocked(transaction.reserve).mockResolvedValue(claimOf(undecided));
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).resolves.toEqual({ status: 'skipped', runId });
      expect(transaction.reserve).toHaveBeenCalledWith(
        expect.objectContaining({ executionDecided: false }),
      );
      expect(enforcement.quota.status).toHaveBeenCalledExactlyOnceWith(
        organizationId,
        undefined,
        false,
      );
      expect(transaction.skip).toHaveBeenCalledExactlyOnceWith(
        claimOf(undecided),
        'quota.automation-runs-exceeded',
        periodEnd,
      );
      expect(enforcement.skips.recorded).toHaveBeenCalledExactlyOnceWith(
        undecided,
        'quota.automation-runs-exceeded',
      );
      expect(actions.execute).not.toHaveBeenCalled();
      expect(transaction.decideExecution).not.toHaveBeenCalled();
      expect(transaction.settle).not.toHaveBeenCalled();
      expect(transaction.appendExecuted).not.toHaveBeenCalled();
    });

    it('does not skip when the month ends between the read and the write, and reads again', async () => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota('available');
      vi.mocked(enforcement.quota.status)
        .mockResolvedValueOnce(statusOf('exceeded'))
        .mockResolvedValueOnce(statusOf('available'));
      vi.mocked(transaction.reserve).mockResolvedValue(claimOf(undecided));
      vi.mocked(transaction.skip).mockResolvedValue('period-ended');
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });
      expect(enforcement.quota.status).toHaveBeenNthCalledWith(2, organizationId, undefined, true);
      expect(transaction.skip).toHaveBeenCalledOnce();
      expect(enforcement.skips.recorded).not.toHaveBeenCalled();
      expect(transaction.decideExecution).toHaveBeenCalledOnce();
    });

    it('skips with the new month when the second read is still exceeded', async () => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota('exceeded');
      const february = new Date('2027-02-01T00:00:00Z');
      vi.mocked(enforcement.quota.status)
        .mockResolvedValueOnce(statusOf('exceeded'))
        .mockResolvedValueOnce({ kind: 'exceeded', periodEnd: february });
      vi.mocked(transaction.reserve).mockResolvedValue(claimOf(undecided));
      vi.mocked(transaction.skip)
        .mockResolvedValueOnce('period-ended')
        .mockResolvedValueOnce('skipped');
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).resolves.toEqual({ status: 'skipped', runId });
      expect(transaction.skip).toHaveBeenLastCalledWith(
        claimOf(undecided),
        'quota.automation-runs-exceeded',
        february,
      );
      expect(actions.execute).not.toHaveBeenCalled();
    });

    it('fails open when the month has ended for both reads', async () => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota('exceeded');
      vi.mocked(transaction.reserve).mockResolvedValue(claimOf(undecided));
      vi.mocked(transaction.skip).mockResolvedValue('period-ended');
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });
      expect(transaction.skip).toHaveBeenCalledTimes(2);
      expect(actions.execute).toHaveBeenCalledOnce();
    });

    it.each([
      ['the decision', 'decideExecution'],
      ['the skip', 'skip'],
      ['the settlement', 'settle'],
    ] as const)('releases its claim when %s fails', async (_label, step) => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota(step === 'skip' ? 'exceeded' : 'available');
      vi.mocked(transaction.reserve).mockResolvedValue(claimOf(undecided));
      vi.mocked(transaction[step]).mockRejectedValueOnce(new Error('database unavailable'));
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).rejects.toThrow('database unavailable');
      expect(transaction.release).toHaveBeenCalledExactlyOnceWith(claimOf(undecided));
    });
    it('records nothing when its lease is taken over before the skip commits', async () => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota('exceeded');
      vi.mocked(transaction.reserve).mockResolvedValue(claimOf(undecided));
      vi.mocked(transaction.skip).mockResolvedValue('not-held');
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).rejects.toThrow('Another delivery holds');
      expect(enforcement.skips.recorded).not.toHaveBeenCalled();
      expect(actions.execute).not.toHaveBeenCalled();
    });

    it.each(['available', 'unavailable'] as const)(
      'records the decision before acting when the status is %s',
      async (status) => {
        const { transaction, work, actions } = setup();
        const { enforcement } = quota(status);
        vi.mocked(transaction.reserve).mockResolvedValue(claimOf(undecided));
        const command = new ExecuteAutomationRule(
          work,
          actions,
          baseActions,
          () => time,
          enforcement,
        );

        await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });
        expect(transaction.decideExecution).toHaveBeenCalledExactlyOnceWith(claimOf(undecided));
        expect(vi.mocked(transaction.decideExecution).mock.invocationCallOrder[0]).toBeLessThan(
          vi.mocked(actions.execute).mock.invocationCallOrder[0] ?? 0,
        );
        expect(transaction.skip).not.toHaveBeenCalled();
        expect(transaction.appendExecuted).toHaveBeenCalledOnce();
      },
    );

    it('fails open when the quota reader rejects unexpectedly', async () => {
      const { transaction, work, actions } = setup();
      const { enforcement } = quota('exceeded');
      vi.mocked(enforcement.quota.status).mockRejectedValue(new Error('billing exploded'));
      vi.mocked(transaction.reserve).mockResolvedValue(claimOf(undecided));
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });
      expect(transaction.skip).not.toHaveBeenCalled();
    });

    it('does not act when cancelled while reading the quota', async () => {
      const { transaction, work, actions } = setup();
      const controller = new AbortController();
      const { enforcement } = quota('available');
      vi.mocked(enforcement.quota.status).mockImplementation(() => {
        controller.abort();
        return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
      });
      vi.mocked(transaction.reserve).mockResolvedValue(claimOf(undecided));
      const command = new ExecuteAutomationRule(
        work,
        actions,
        baseActions,
        () => time,
        enforcement,
      );

      await expect(command.execute(input, controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(transaction.decideExecution).not.toHaveBeenCalled();
      expect(actions.execute).not.toHaveBeenCalled();
    });

    it('records the decision of an undecided execution when enforcement is turned off', async () => {
      const { transaction, work, actions } = setup();
      vi.mocked(transaction.findBySource).mockResolvedValue(undecided);

      await expect(
        new ExecuteAutomationRule(work, actions, baseActions, () => time).execute(input),
      ).resolves.toEqual({ status: 'applied', runId });
      expect(transaction.decideExecution).toHaveBeenCalledExactlyOnceWith(claimOf(undecided));
      expect(transaction.skip).not.toHaveBeenCalled();
    });
  });

  it('claims nothing and acts on nothing while the deletion of the organization stops its runs', async () => {
    const { transaction, work, actions } = setup();
    vi.mocked(transaction.findBySource).mockResolvedValue(pending);
    const activity = { areRunsStopped: vi.fn().mockResolvedValue(true) };
    const command = new ExecuteAutomationRule(
      work,
      actions,
      baseActions,
      () => time,
      null,
      activity,
    );

    await expect(command.execute(input)).resolves.toEqual({ status: 'ignored' });
    expect(activity.areRunsStopped).toHaveBeenCalledWith(organizationId);
    expect(transaction.findBySource).not.toHaveBeenCalled();
    expect(transaction.reserve).not.toHaveBeenCalled();
    expect(transaction.claim).not.toHaveBeenCalled();
    expect(actions.execute).not.toHaveBeenCalled();
  });

  it('gives its lease up without acting when the runs stop between the claim and the action', async () => {
    const { transaction, work, actions } = setup();
    const activity = {
      areRunsStopped: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    };
    const command = new ExecuteAutomationRule(
      work,
      actions,
      baseActions,
      () => time,
      null,
      activity,
    );

    await expect(command.execute(input)).resolves.toEqual({ status: 'ignored' });
    expect(transaction.reserve).toHaveBeenCalledOnce();
    expect(transaction.release).toHaveBeenCalledExactlyOnceWith(claimed);
    expect(actions.execute).not.toHaveBeenCalled();
    expect(transaction.settle).not.toHaveBeenCalled();
  });

  it('runs as before once a newer cancellation started the runs again', async () => {
    const { work, actions } = setup();
    const activity = { areRunsStopped: vi.fn().mockResolvedValue(false) };
    const command = new ExecuteAutomationRule(
      work,
      actions,
      baseActions,
      () => time,
      null,
      activity,
    );

    await expect(command.execute(input)).resolves.toEqual({ status: 'applied', runId });
    expect(activity.areRunsStopped).toHaveBeenCalledTimes(2);
  });
});
