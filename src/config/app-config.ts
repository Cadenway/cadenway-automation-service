import {
  baseConfigShape,
  internalTokenSignerConfigShape,
  internalTokenVerifierConfigShape,
} from '@cadenway/nest-common';
import type {
  BaseConfig,
  InternalTokenSignerConfig,
  InternalTokenVerifierConfig,
} from '@cadenway/nest-common';
import { databaseConfigShape } from '@cadenway/nest-common/database';
import type { DatabaseConfig } from '@cadenway/nest-common/database';
import { messagingConfigShape } from '@cadenway/nest-messaging';
import type { MessagingConfig } from '@cadenway/nest-messaging';
import { z } from 'zod';

/**
 * Type AppConfig
 *
 * @description
 * Variables the running service reads, validated when the application is created: by `loadConfig`
 * in `main.ts` for the options of `createApplication`, and by `ConfigModule` for the providers that
 * inject `CONFIG`.
 *
 * - `NODE_ENV`, `PORT`, `LOG_LEVEL`, `LOG_PRETTY`: `baseConfigShape` of `@cadenway/nest-common`;
 *   `PORT` is required, the others default to `production`, `info` and `false`.
 * - `DATABASE_URL`: the application role of this service's own database (`automation_app`),
 *   subject to row-level security and holding no DDL right.
 * - `DATABASE_TRANSACTION_MAX_ATTEMPTS`: total attempts for retryable PostgreSQL transactions,
 *   defaulting to 3. Use 1 to disable retries.
 * - `NATS_URL`, `NATS_USER`, `NATS_PASSWORD`: `messagingConfigShape` of `@cadenway/nest-messaging`.
 *   `NATS_URL` is required; the user (`automation`) and its password are optional for the kit,
 *   which accepts an anonymous local broker, but every broker of Cadenway refuses a connection
 *   without them.
 * - `INTERNAL_TOKEN_AUDIENCE` and `INTERNAL_TOKEN_TRUSTED_ISSUERS`: the `aud` this service accepts
 *   and the public keys of the backends allowed to call it.
 * - `AUTOMATION_CURSOR_SIGNING_KEY`: dedicated 32-byte hexadecimal key for authenticated
 *   pagination. Continuations require this key.
 *
 * `OTEL_EXPORTER_OTLP_ENDPOINT` is read by `telemetry.ts`, before the application exists.
 * `AUTOMATION_TASK_TRIGGERS_ENABLED` enables subscriptions and new action reservations. It
 * requires the Automation signing key and `TASK_SERVICE_URL`. The worker resumes reserved
 * actions whenever that transport is configured, including during an admission pause.
 * `AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED` enables new comment reservations
 * with the Task transport, and notification reservations when `NOTIFICATION_SERVICE_URL`
 * is also configured.
 * `AUTOMATION_RUNS_QUOTA_ENFORCED` makes the worker skip new executions while Billing reports the
 * monthly automation run allowance as used up. It requires the Automation signing key and
 * `BILLING_SERVICE_URL`; when Billing cannot answer, executions run.
 * `AUTOMATION_ORGANIZATION_DELETION_ENABLED` subscribes to the deletion events of
 * organization-service, which stop and start again the runs of an organization and erase it once
 * deleted, and schedules the recovery of missed deletions from `ORGANIZATION_SERVICE_URL`. It is
 * off by default and requires the Automation signing key and `ORGANIZATION_SERVICE_URL`.
 *
 * @type {BaseConfig & DatabaseConfig & MessagingConfig & InternalTokenVerifierConfig}
 */
export type AppConfig = BaseConfig &
  DatabaseConfig &
  MessagingConfig &
  InternalTokenVerifierConfig &
  Pick<InternalTokenSignerConfig, 'INTERNAL_TOKEN_ISSUER'> & {
    readonly AUTOMATION_CURSOR_SIGNING_KEY?: string | undefined;
    readonly AUTOMATION_TASK_TRIGGERS_ENABLED: boolean;
    readonly AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED: boolean;
    readonly INTERNAL_TOKEN_PRIVATE_JWK?:
      InternalTokenSignerConfig['INTERNAL_TOKEN_PRIVATE_JWK'] | undefined;
    readonly TASK_SERVICE_URL?: string | undefined;
    readonly NOTIFICATION_SERVICE_URL?: string | undefined;
    readonly AUTOMATION_RUNS_QUOTA_ENFORCED: boolean;
    readonly BILLING_SERVICE_URL?: string | undefined;
    readonly AUTOMATION_ORGANIZATION_DELETION_ENABLED: boolean;
    readonly ORGANIZATION_SERVICE_URL?: string | undefined;
  };

/**
 * Constant appConfigSchema
 *
 * @description
 * Zod schema of `AppConfig`, composed from the shapes of `@cadenway/nest-common` and
 * `@cadenway/nest-messaging` so the names, defaults and validation stay those of the kit. A missing
 * or invalid variable makes `loadConfig` throw a `ConfigError` that names it without printing its
 * value.
 *
 * @type {z.ZodType<AppConfig>}
 */
export const appConfigSchema: z.ZodType<AppConfig> = z
  .object({
    ...baseConfigShape,
    ...databaseConfigShape,
    ...messagingConfigShape,
    ...internalTokenVerifierConfigShape,
    INTERNAL_TOKEN_ISSUER: z.literal('automation-service').default('automation-service'),
    INTERNAL_TOKEN_PRIVATE_JWK:
      internalTokenSignerConfigShape.INTERNAL_TOKEN_PRIVATE_JWK.optional(),
    TASK_SERVICE_URL: z.url({ protocol: /^https?$/u }).optional(),
    NOTIFICATION_SERVICE_URL: z
      .union([z.url({ protocol: /^https?$/u }), z.literal('')])
      .transform((value) => value || undefined)
      .optional(),
    AUTOMATION_TASK_TRIGGERS_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    AUTOMATION_RUNS_QUOTA_ENFORCED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    BILLING_SERVICE_URL: z
      .union([z.url({ protocol: /^https?$/u }), z.literal('')])
      .transform((value) => value || undefined)
      .optional(),
    AUTOMATION_ORGANIZATION_DELETION_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    ORGANIZATION_SERVICE_URL: z
      .union([z.url({ protocol: /^https?$/u }), z.literal('')])
      .transform((value) => value || undefined)
      .optional(),
    AUTOMATION_CURSOR_SIGNING_KEY: z
      .string()
      .regex(/^[\da-f]{64}$/iu)
      .optional(),
  })
  .superRefine((config, ctx) => {
    if (config.AUTOMATION_ORGANIZATION_DELETION_ENABLED) {
      for (const name of ['INTERNAL_TOKEN_PRIVATE_JWK', 'ORGANIZATION_SERVICE_URL'] as const) {
        if (config[name] === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'Required while the organization deletion is enabled.',
          });
        }
      }
    }
    if (config.AUTOMATION_RUNS_QUOTA_ENFORCED) {
      for (const name of ['INTERNAL_TOKEN_PRIVATE_JWK', 'BILLING_SERVICE_URL'] as const) {
        if (config[name] === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'Required to enforce the monthly automation run allowance.',
          });
        }
      }
    }
    if (
      !config.AUTOMATION_TASK_TRIGGERS_ENABLED &&
      !config.AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED
    )
      return;
    for (const name of ['INTERNAL_TOKEN_PRIVATE_JWK', 'TASK_SERVICE_URL'] as const) {
      if (config[name] === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: 'Required for Task-triggered actions.',
        });
      }
    }
  });

/**
 * Interface MigrationConfig
 *
 * @description
 * Variable the one-off migration container reads (`node dist/migrate.js`). The running service
 * never reads it: only the migrator role may change the structure of the database.
 */
export interface MigrationConfig {
  // #region Properties
  /**
   * Property MIGRATION_DATABASE_URL
   *
   * @description
   * Connection string of the migrator role (`automation_migrator`), which owns the tables and runs
   * the DDL. A secret; cadenway-ops passes it from `AUTOMATION_SERVICE_MIGRATION_DATABASE_URL`.
   *
   * @type {string}
   * @readonly
   */
  readonly MIGRATION_DATABASE_URL: string;
  // #endregion
}

/**
 * Constant migrationConfigSchema
 *
 * @description
 * Zod schema of `MigrationConfig`: a `postgres://` or `postgresql://` URL, like `DATABASE_URL`.
 *
 * @type {z.ZodType<MigrationConfig>}
 */
export const migrationConfigSchema: z.ZodType<MigrationConfig> = z.object({
  MIGRATION_DATABASE_URL: z.url({
    protocol: /^postgres(?:ql)?$/u,
    error: 'Expected the postgres:// URL of the migrator role.',
  }),
});
