import { PRIORITY_KEYS, STATUS_KEYS } from '@cadenway/contracts';
import {
  CONFIG,
  getOrganizationContext,
  InternalHttpClient,
  InternalTokenSigner,
} from '@cadenway/nest-common';
import { TenantTransactionRunner, type DatabaseSchema } from '@cadenway/nest-common/database';
import { JobProducer, JobWorkerRegistry } from '@cadenway/nest-jobs/runtime';
import { EventConsumers } from '@cadenway/nest-messaging';
import { OutboxWriter } from '@cadenway/nest-messaging/outbox';
import { Module } from '@nestjs/common';

import type { AppConfig } from '../../config/app-config.js';
import { OrganizationDeletionModule } from '../organization-deletion/organization-deletion.module.js';
import { AreOrganizationRunsStopped } from '../organization-deletion/public/deletion/are-organization-runs-stopped.js';
import { AUTOMATION_TASK_TRIGGER_QUEUE } from '../../config/job-queues.js';
import { availableAutomationActionTypes } from './application/models/rules/automation-action-availability.model.js';
import { AdmitAutomationTaskTrigger } from './application/use-cases/commands/runs/admit-automation-task-trigger/admit-automation-task-trigger.use-case.js';
import { DispatchAutomationTaskTrigger } from './application/use-cases/commands/runs/dispatch-automation-task-trigger/dispatch-automation-task-trigger.use-case.js';
import { ExecuteAutomationRule } from './application/use-cases/commands/runs/execute-automation-rule/execute-automation-rule.use-case.js';
import { CreateAutomationRule } from './application/use-cases/commands/rules/create-automation-rule/create-automation-rule.use-case.js';
import { DeleteAutomationRule } from './application/use-cases/commands/rules/delete-automation-rule/delete-automation-rule.use-case.js';
import { SetAutomationRuleEnabled } from './application/use-cases/commands/rules/set-automation-rule-enabled/set-automation-rule-enabled.use-case.js';
import { ListAutomationRules } from './application/use-cases/queries/rules/list-automation-rules/list-automation-rules.use-case.js';
import { ListAutomationRunCandidates } from './application/use-cases/queries/runs/list-automation-run-candidates/list-automation-run-candidates.use-case.js';
import { AutomationActionHttpAdapter } from './infrastructure/adapters/actions/automation-action-http.adapter.js';
import { OrganizationDeletionActivityAdapter } from './infrastructure/adapters/organization-deletion/organization-deletion-activity.adapter.js';
import { BillingAutomationRunsQuota } from './infrastructure/adapters/billing-service/billing-automation-runs-quota.adapter.js';
import { AutomationCursorAuthentication } from './infrastructure/adapters/cursors/automation-cursor-authentication.adapter.js';
import { AutomationRunSkipsTelemetry } from './infrastructure/adapters/telemetry/automation-run-skips-telemetry.adapter.js';
import { PgBossAutomationTriggerJobs } from './infrastructure/jobs/pg-boss/runs/pg-boss-automation-trigger-jobs.adapter.js';
import { AutomationExecutedOutbox } from './infrastructure/messaging/outbox/runs/automation-executed-outbox.adapter.js';
import { DrizzleAutomationRulesReader } from './infrastructure/persistence/drizzle/repositories/rules/drizzle-automation-rules.repository.js';
import { DrizzleAutomationRunsReader } from './infrastructure/persistence/drizzle/repositories/runs/drizzle-automation-runs.repository.js';
import { DrizzleAutomationRulesUnitOfWork } from './infrastructure/persistence/drizzle/transactions/rules/drizzle-automation-rules.unit-of-work.js';
import { DrizzleAutomationRunsUnitOfWork } from './infrastructure/persistence/drizzle/transactions/runs/drizzle-automation-runs.unit-of-work.js';
import { AutomationRunsController } from './presentation/http/controllers/automations/automation-runs.controller.js';
import { AutomationsController } from './presentation/http/controllers/automations/automations.controller.js';
import { AutomationRecipientGuard } from './presentation/http/guards/automations/automation-recipient.guard.js';
import { AUTOMATION_CURSOR_AUTHENTICATION } from './presentation/http/mappers/automations/automation-cursor.mapper.js';
import { AutomationTriggerJobHandler } from './presentation/jobs/handlers/runs/automation-trigger.handler.js';
import { TaskAutomationTriggerHandler } from './presentation/messaging/handlers/task/task-automation-trigger.handler.js';

const vocabulary = { statuses: STATUS_KEYS, priorities: PRIORITY_KEYS };

function configuredActions(config: AppConfig): ReturnType<typeof availableAutomationActionTypes> {
  return availableAutomationActionTypes(
    config.AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED,
    config.NOTIFICATION_SERVICE_URL !== undefined,
  );
}

/** Composition boundary for organization-scoped automation rules and their execution history. */
@Module({
  imports: [OrganizationDeletionModule],
  controllers: [AutomationsController, AutomationRunsController],
  providers: [
    AutomationRecipientGuard,
    {
      provide: AUTOMATION_CURSOR_AUTHENTICATION,
      inject: [CONFIG],
      useFactory: (config: AppConfig) =>
        new AutomationCursorAuthentication(
          config.AUTOMATION_CURSOR_SIGNING_KEY === undefined
            ? undefined
            : Buffer.from(config.AUTOMATION_CURSOR_SIGNING_KEY, 'hex'),
        ),
    },
    {
      provide: DrizzleAutomationRulesUnitOfWork,
      inject: [TenantTransactionRunner],
      useFactory: (runner: TenantTransactionRunner<DatabaseSchema>) =>
        new DrizzleAutomationRulesUnitOfWork(runner, vocabulary),
    },
    {
      provide: ListAutomationRules,
      inject: [TenantTransactionRunner],
      useFactory: (runner: TenantTransactionRunner<DatabaseSchema>) =>
        new ListAutomationRules(new DrizzleAutomationRulesReader(runner, vocabulary)),
    },
    {
      provide: CreateAutomationRule,
      inject: [DrizzleAutomationRulesUnitOfWork, CONFIG],
      useFactory: (work: DrizzleAutomationRulesUnitOfWork, config: AppConfig) =>
        new CreateAutomationRule(
          work,
          vocabulary,
          {
            isActiveRecipient: (organizationId, userId) => {
              const caller = getOrganizationContext();
              return Promise.resolve(
                caller?.organizationId === organizationId &&
                  caller.actor.type === 'user' &&
                  caller.scopes.includes(`automation:recipient:${userId.toLowerCase()}`),
              );
            },
          },
          configuredActions(config),
        ),
    },
    {
      provide: SetAutomationRuleEnabled,
      inject: [DrizzleAutomationRulesUnitOfWork, CONFIG],
      useFactory: (work: DrizzleAutomationRulesUnitOfWork, config: AppConfig) =>
        new SetAutomationRuleEnabled(work, configuredActions(config)),
    },
    {
      provide: DeleteAutomationRule,
      inject: [DrizzleAutomationRulesUnitOfWork],
      useFactory: (work: DrizzleAutomationRulesUnitOfWork) => new DeleteAutomationRule(work),
    },
    {
      provide: ListAutomationRunCandidates,
      inject: [TenantTransactionRunner],
      useFactory: (runner: TenantTransactionRunner<DatabaseSchema>) =>
        new ListAutomationRunCandidates(new DrizzleAutomationRunsReader(runner)),
    },
    {
      provide: PgBossAutomationTriggerJobs,
      inject: [TenantTransactionRunner, JobProducer, AreOrganizationRunsStopped],
      useFactory: (
        runner: TenantTransactionRunner<DatabaseSchema>,
        producer: JobProducer,
        runsStopped: AreOrganizationRunsStopped,
      ) =>
        new PgBossAutomationTriggerJobs(
          runner,
          producer,
          new OrganizationDeletionActivityAdapter(runsStopped),
        ),
    },
    {
      provide: TaskAutomationTriggerHandler,
      inject: [CONFIG, EventConsumers, PgBossAutomationTriggerJobs, AreOrganizationRunsStopped],
      useFactory: (
        config: AppConfig,
        consumers: EventConsumers,
        jobs: PgBossAutomationTriggerJobs,
        runsStopped: AreOrganizationRunsStopped,
      ) =>
        config.AUTOMATION_TASK_TRIGGERS_ENABLED
          ? new TaskAutomationTriggerHandler(
              consumers,
              new AdmitAutomationTaskTrigger(
                jobs,
                new OrganizationDeletionActivityAdapter(runsStopped),
              ),
            )
          : null,
    },
    {
      provide: AutomationTriggerJobHandler,
      inject: [
        CONFIG,
        JobWorkerRegistry,
        TenantTransactionRunner,
        OutboxWriter,
        PgBossAutomationTriggerJobs,
        AreOrganizationRunsStopped,
      ],
      useFactory: async (
        config: AppConfig,
        workers: JobWorkerRegistry,
        runner: TenantTransactionRunner<DatabaseSchema>,
        outboxWriter: OutboxWriter,
        jobs: PgBossAutomationTriggerJobs,
        runsStopped: AreOrganizationRunsStopped,
      ) => {
        const privateJwk = config.INTERNAL_TOKEN_PRIVATE_JWK;
        const baseUrl = config.TASK_SERVICE_URL;
        if (privateJwk === undefined || baseUrl === undefined) return null;
        const signer = await InternalTokenSigner.create({
          issuer: config.INTERNAL_TOKEN_ISSUER,
          privateJwk,
        });
        const availableActions = configuredActions(config);
        const notificationUrl = config.NOTIFICATION_SERVICE_URL;
        const actions = new AutomationActionHttpAdapter(
          new InternalHttpClient({
            service: 'task-service',
            baseUrl,
            signer,
            allowedUnavailableProblemCodes: ['task.action-unavailable'],
          }),
          notificationUrl === undefined
            ? undefined
            : new InternalHttpClient({
                service: 'notification-service',
                baseUrl: notificationUrl,
                signer,
                allowedUnavailableProblemCodes: ['upstream.unavailable'],
              }),
        );
        const billingUrl = config.BILLING_SERVICE_URL;
        const enforcement =
          config.AUTOMATION_RUNS_QUOTA_ENFORCED && billingUrl !== undefined
            ? {
                quota: new BillingAutomationRunsQuota(
                  new InternalHttpClient({
                    service: 'billing-service',
                    baseUrl: billingUrl,
                    signer,
                  }),
                ),
                skips: new AutomationRunSkipsTelemetry(),
              }
            : null;
        const outbox = new AutomationExecutedOutbox(outboxWriter);
        const work = new DrizzleAutomationRunsUnitOfWork(runner, vocabulary, (scope, run) =>
          outbox.append(scope, run),
        );
        const activity = new OrganizationDeletionActivityAdapter(runsStopped);
        const dispatch = new DispatchAutomationTaskTrigger(
          new DrizzleAutomationRulesReader(runner, vocabulary),
          jobs,
          new ExecuteAutomationRule(
            work,
            actions,
            availableActions,
            undefined,
            enforcement,
            activity,
          ),
          availableActions,
          config.AUTOMATION_TASK_TRIGGERS_ENABLED,
          activity,
        );
        return new AutomationTriggerJobHandler(
          workers,
          dispatch,
          AUTOMATION_TASK_TRIGGER_QUEUE.name,
        );
      },
    },
  ],
})
export class AutomationsModule {}
