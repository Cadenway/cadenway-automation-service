import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

import { ConfigError, loadConfig } from '@cadenway/nest-common';
import { describe, expect, it } from 'vitest';

import { appConfigSchema, migrationConfigSchema } from './app-config.js';

describe('appConfigSchema', () => {
  const trustedIssuers: string =
    '{"api-gateway":[{"kty":"OKP","crv":"Ed25519","x":"MVZQc5h6AXxnMpaBTaYw5kI-yWWawl6zp8Srhuf5NK0","kid":"local-placeholder"}]}';
  const complete: Readonly<Record<string, string>> = {
    PORT: '3017',
    DATABASE_URL: 'postgres://automation_app:automation_app@localhost:5432/automation',
    NATS_URL: 'nats://localhost:4222',
    NATS_USER: 'automation',
    NATS_PASSWORD: 'automation',
    INTERNAL_TOKEN_AUDIENCE: 'automation-service',
    INTERNAL_TOKEN_TRUSTED_ISSUERS: trustedIssuers,
  };

  it('reads the variables of the service with the defaults of the kit', () => {
    expect(loadConfig(appConfigSchema, complete)).toEqual({
      NODE_ENV: 'production',
      PORT: 3017,
      LOG_LEVEL: 'info',
      LOG_PRETTY: false,
      DATABASE_URL: 'postgres://automation_app:automation_app@localhost:5432/automation',
      DATABASE_TRANSACTION_MAX_ATTEMPTS: 3,
      NATS_URL: 'nats://localhost:4222',
      NATS_USER: 'automation',
      NATS_PASSWORD: 'automation',
      INTERNAL_TOKEN_AUDIENCE: 'automation-service',
      INTERNAL_TOKEN_ISSUER: 'automation-service',
      AUTOMATION_TASK_TRIGGERS_ENABLED: false,
      AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED: false,
      AUTOMATION_RUNS_QUOTA_ENFORCED: false,
      AUTOMATION_ORGANIZATION_DELETION_ENABLED: false,
      INTERNAL_TOKEN_TRUSTED_ISSUERS: {
        'api-gateway': [
          {
            kty: 'OKP',
            crv: 'Ed25519',
            x: 'MVZQc5h6AXxnMpaBTaYw5kI-yWWawl6zp8Srhuf5NK0',
            kid: 'local-placeholder',
          },
        ],
      },
    });
  });

  it('accepts the committed .env.example as it is', () => {
    const example: NodeJS.Dict<string> = parseEnv(
      readFileSync(new URL('../../.env.example', import.meta.url), 'utf8'),
    );

    expect(() => loadConfig(appConfigSchema, example)).not.toThrow();
    expect(() => loadConfig(migrationConfigSchema, example)).not.toThrow();
  });

  it('requires a signed Task transport only when its triggers are enabled', () => {
    const config = appConfigSchema.safeParse({
      ...complete,
      AUTOMATION_TASK_TRIGGERS_ENABLED: 'true',
    });
    expect(config.success).toBe(false);
    if (config.success) throw new Error('Expected config validation to fail.');
    expect(config.error.issues.map((issue) => issue.path[0])).toEqual([
      'INTERNAL_TOKEN_PRIVATE_JWK',
      'TASK_SERVICE_URL',
    ]);
  });

  it('requires the signed Billing transport only when the automation run quota is enforced', () => {
    const config = appConfigSchema.safeParse({
      ...complete,
      AUTOMATION_RUNS_QUOTA_ENFORCED: 'true',
      BILLING_SERVICE_URL: '',
    });
    if (config.success) throw new Error('Expected config validation to fail.');
    expect(config.error.issues.map((issue) => issue.path[0])).toEqual([
      'INTERNAL_TOKEN_PRIVATE_JWK',
      'BILLING_SERVICE_URL',
    ]);
    const disabled = loadConfig(appConfigSchema, { ...complete, BILLING_SERVICE_URL: '' });
    expect(disabled.AUTOMATION_RUNS_QUOTA_ENFORCED).toBe(false);
    expect(disabled.BILLING_SERVICE_URL).toBeUndefined();
  });

  it('requires the signing key and the Organization URL only when the organization deletion is enabled', () => {
    const config = appConfigSchema.safeParse({
      ...complete,
      AUTOMATION_ORGANIZATION_DELETION_ENABLED: 'true',
      ORGANIZATION_SERVICE_URL: '',
    });
    if (config.success) throw new Error('Expected config validation to fail.');
    expect(config.error.issues.map((issue) => issue.path[0])).toEqual([
      'INTERNAL_TOKEN_PRIVATE_JWK',
      'ORGANIZATION_SERVICE_URL',
    ]);
    const privateJwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    const enabled = loadConfig(appConfigSchema, {
      ...complete,
      AUTOMATION_ORGANIZATION_DELETION_ENABLED: 'true',
      INTERNAL_TOKEN_PRIVATE_JWK: JSON.stringify({ ...privateJwk, kid: 'test-automation' }),
      ORGANIZATION_SERVICE_URL: 'http://localhost:3011',
    });
    expect(enabled.AUTOMATION_ORGANIZATION_DELETION_ENABLED).toBe(true);
    expect(enabled.ORGANIZATION_SERVICE_URL).toBe('http://localhost:3011');
  });

  it('enforces the automation run quota with the signing key and the Billing URL', () => {
    const privateJwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    const config = loadConfig(appConfigSchema, {
      ...complete,
      AUTOMATION_RUNS_QUOTA_ENFORCED: 'true',
      INTERNAL_TOKEN_PRIVATE_JWK: JSON.stringify({ ...privateJwk, kid: 'test-automation' }),
      BILLING_SERVICE_URL: 'http://localhost:3012',
    });

    expect(config.AUTOMATION_RUNS_QUOTA_ENFORCED).toBe(true);
    expect(config.BILLING_SERVICE_URL).toBe('http://localhost:3012');
  });

  it('keeps comment and notification dispatch disabled with an unset optional URL', () => {
    const config = loadConfig(appConfigSchema, { ...complete, NOTIFICATION_SERVICE_URL: '' });
    expect(config.AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED).toBe(false);
    expect(config.NOTIFICATION_SERVICE_URL).toBeUndefined();
  });

  it('requires the signed Task transport for comment admission', () => {
    const config = appConfigSchema.safeParse({
      ...complete,
      AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED: 'true',
      NOTIFICATION_SERVICE_URL: '',
    });
    if (config.success) throw new Error('Expected config validation to fail.');
    expect(config.error.issues.map((issue) => issue.path[0])).toEqual([
      'INTERNAL_TOKEN_PRIVATE_JWK',
      'TASK_SERVICE_URL',
    ]);
  });

  it('accepts Task comments with notification transport absent and trigger admission paused', () => {
    const privateJwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    const config = loadConfig(appConfigSchema, {
      ...complete,
      AUTOMATION_TASK_TRIGGERS_ENABLED: 'false',
      AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED: 'true',
      INTERNAL_TOKEN_PRIVATE_JWK: JSON.stringify({ ...privateJwk, kid: 'test-automation' }),
      TASK_SERVICE_URL: 'http://localhost:3013',
    });

    expect(config.AUTOMATION_TASK_TRIGGERS_ENABLED).toBe(false);
    expect(config.AUTOMATION_COMMENT_AND_NOTIFICATION_ACTIONS_ENABLED).toBe(true);
    expect(config.NOTIFICATION_SERVICE_URL).toBeUndefined();
  });

  it('refuses to start without the database, the broker, the audience or the trusted issuers', () => {
    expect(() => loadConfig(appConfigSchema, { PORT: '3017' })).toThrow(ConfigError);
    try {
      loadConfig(appConfigSchema, { PORT: '3017' });
    } catch (error) {
      const issues: readonly string[] = (error as ConfigError).issues;
      expect(issues.map((issue) => issue.split(':')[0])).toEqual(
        expect.arrayContaining([
          'DATABASE_URL',
          'NATS_URL',
          'INTERNAL_TOKEN_AUDIENCE',
          'INTERNAL_TOKEN_TRUSTED_ISSUERS',
        ]),
      );
    }
  });

  it('refuses a database URL that is not PostgreSQL, without printing it', () => {
    const secret: string = 'mysql://automation_app:s3cret@localhost/automation';

    expect(() => loadConfig(appConfigSchema, { ...complete, DATABASE_URL: secret })).toThrow(
      /DATABASE_URL/u,
    );
    expect(() => loadConfig(appConfigSchema, { ...complete, DATABASE_URL: secret })).not.toThrow(
      /s3cret/u,
    );
  });

  it('refuses a broker URL that is not NATS, without printing it', () => {
    const secret: string = 'http://automation:s3cret@localhost:4222';

    expect(() => loadConfig(appConfigSchema, { ...complete, NATS_URL: secret })).toThrow(
      /NATS_URL/u,
    );
    expect(() => loadConfig(appConfigSchema, { ...complete, NATS_URL: secret })).not.toThrow(
      /s3cret/u,
    );
  });

  it('refuses a private key listed as a verification key', () => {
    const withPrivateKey: string = trustedIssuers.replace('"kid"', `"d":"${'A'.repeat(43)}","kid"`);

    expect(() =>
      loadConfig(appConfigSchema, { ...complete, INTERNAL_TOKEN_TRUSTED_ISSUERS: withPrivateKey }),
    ).toThrow(/INTERNAL_TOKEN_TRUSTED_ISSUERS/u);
  });

  it('does not read the migrator URL: the running service never needs it', () => {
    expect(loadConfig(appConfigSchema, complete)).not.toHaveProperty('MIGRATION_DATABASE_URL');
  });
});

describe('migrationConfigSchema', () => {
  it('reads the URL of the migrator role', () => {
    expect(
      loadConfig(migrationConfigSchema, {
        MIGRATION_DATABASE_URL:
          'postgres://automation_migrator:automation_migrator@localhost:5432/automation',
      }),
    ).toEqual({
      MIGRATION_DATABASE_URL:
        'postgres://automation_migrator:automation_migrator@localhost:5432/automation',
    });
  });

  it('names MIGRATION_DATABASE_URL when it is missing', () => {
    expect(() =>
      loadConfig(migrationConfigSchema, {
        DATABASE_URL: 'postgres://automation_app:automation_app@localhost:5432/automation',
      }),
    ).toThrow(/MIGRATION_DATABASE_URL: required, not set/u);
  });

  it('names MIGRATION_DATABASE_URL when it is not a PostgreSQL URL, without printing it', () => {
    const secret: string = 'mysql://automation_migrator:s3cret@localhost/automation';

    expect(() => loadConfig(migrationConfigSchema, { MIGRATION_DATABASE_URL: secret })).toThrow(
      /MIGRATION_DATABASE_URL: Expected the postgres:\/\/ URL of the migrator role/u,
    );
    expect(() => loadConfig(migrationConfigSchema, { MIGRATION_DATABASE_URL: secret })).not.toThrow(
      /s3cret/u,
    );
  });
});
