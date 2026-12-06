/*
 * Central environment configuration.
 *
 * Fails fast at boot when a variable that the payment engine
 * cannot safely operate without is missing. No insecure fallbacks
 * for secrets.
 */

import dotenv from 'dotenv';

dotenv.config();

const production = process.env.NODE_ENV === 'production';

function required(name: string): string {
  const value = process.env[name];

  if (!value || !value.trim()) {
    console.error(
      JSON.stringify({
        level: 'fatal',
        event: 'env_missing_required',
        variable: name,
        hint: 'Set it in the environment or in the .env file (see .env.example).'
      })
    );

    process.exit(1);
  }

  return value.trim();
}

function optional(name: string, fallback?: string): string | undefined {
  const value = process.env[name];

  if (!value || !value.trim()) {
    return fallback;
  }

  return value.trim();
}

function int(name: string, fallback: number): number {
  const parsed = Number.parseInt(optional(name) ?? '', 10);

  return Number.isFinite(parsed) ? parsed : fallback;
}

function list(name: string): string[] {
  const raw = optional(name);

  if (!raw) return [];

  return raw
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

export const env = {
  nodeEnv: optional('NODE_ENV', 'development') as string,
  isProduction: production,

  port: int('PORT', 8084),

  databaseUrl: required('DATABASE_URL'),
  directUrl: optional('DIRECT_URL', process.env.DATABASE_URL as string) as string,

  jwtSecret: (() => {
    const secret = required('JWT_SECRET');

    if (secret.length < 32) {
      console.error(
        JSON.stringify({
          level: 'fatal',
          event: 'env_invalid_jwt_secret',
          hint: 'JWT_SECRET must be at least 32 characters. Generate one with: openssl rand -hex 32'
        })
      );

      process.exit(1);
    }

    return secret;
  })(),

  /*
   * Public base URL of the checkout application, e.g.
   * https://checkout.xpay.example.com — used to build payment links.
   */
  checkoutBaseUrl: optional('CHECKOUT_BASE_URL', '') as string,

  /*
   * AES-256-GCM master key (64 hex chars / 32 bytes) used to encrypt
   * gateway vault credentials at rest. Required in production.
   * Generate with: openssl rand -hex 32
   */
  encryptionMasterKey: (() => {
    const key = optional('ENCRYPTION_MASTER_KEY', '') as string;

    if (key && !/^[0-9a-fA-F]{64}$/.test(key)) {
      console.error(
        JSON.stringify({
          level: 'fatal',
          event: 'env_invalid_encryption_key',
          hint: 'ENCRYPTION_MASTER_KEY must be 64 hex characters. Generate one with: openssl rand -hex 32'
        })
      );

      process.exit(1);
    }

    if (production && !key) {
      console.error(
        JSON.stringify({
          level: 'fatal',
          event: 'env_missing_required',
          variable: 'ENCRYPTION_MASTER_KEY',
          hint: 'Gateway vault credentials cannot be stored safely without it. Generate with: openssl rand -hex 32'
        })
      );

      process.exit(1);
    }

    return key;
  })(),

  /*
   * Comma-separated CORS origin whitelist. Empty means allow all
   * (development convenience — a warning is logged in production).
   */
  corsOrigins: list('CORS_ORIGINS'),

  /*
   * Platform-level Stripe webhook signing secret (whsec_...).
   * Vault-level secrets (credentials.webhookSecret) are also accepted
   * by the webhook verifier. Required in production.
   */
  stripeWebhookSecret: optional('STRIPE_WEBHOOK_SECRET', '') as string,

  appUrl: optional('XPAYMENTS_APP_URL', '') as string,

  logLevel: optional('LOG_LEVEL', production ? 'info' : 'debug') as string
} as const;

if (production && !env.stripeWebhookSecret) {
  console.warn(
    JSON.stringify({
      level: 'warn',
      event: 'env_stripe_webhook_secret_missing',
      hint: 'Stripe webhooks will be REJECTED in production without STRIPE_WEBHOOK_SECRET.'
    })
  );
}
