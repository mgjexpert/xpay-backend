/*
 * Clean-install seed.
 *
 * Creates the minimum entities the MVP needs to trade:
 *   1 merchant (admin) + EUR wallet
 *   1 active store with card routing
 *   1 store API key (printed once, never stored in plaintext logs afterwards)
 *   1 Stripe gateway vault when test credentials are provided
 *
 * Safe to re-run: upserts by natural keys, never destroys data.
 *
 * Usage:
 *   SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=... \
 *   STRIPE_SECRET_KEY=sk_test_... STRIPE_PUBLIC_KEY=pk_test_... \
 *   STRIPE_WEBHOOK_SECRET=whsec_... \
 *   npx tsx prisma/seed.ts
 */

import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';

const prisma = new PrismaClient();

function requiredEnv(name: string): string {
  const value = process.env[name];

  if (!value || !value.trim()) {
    console.error(
      JSON.stringify({
        level: 'fatal',
        event: 'seed_env_missing',
        variable: name
      })
    );

    process.exit(1);
  }

  return value.trim();
}

async function main() {
  const adminEmail = requiredEnv('SEED_ADMIN_EMAIL').toLowerCase();
  const adminPassword = requiredEnv('SEED_ADMIN_PASSWORD');
  const storeCode = process.env.SEED_STORE_CODE?.trim() || 'main';

  const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim() || '';
  const stripePublicKey =
    process.env.STRIPE_PUBLIC_KEY?.trim() ||
    process.env.STRIPE_PUBLISHABLE_KEY?.trim() ||
    '';
  const stripeWebhookSecret =
    process.env.STRIPE_WEBHOOK_SECRET?.trim() || '';

  /*
   * 1. Merchant (admin).
   */
  const merchant = await prisma.merchant.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      email: adminEmail,
      name: 'XPAY Admin',
      company: 'XPAY',
      status: 'active',
      kycStatus: 'approved',
      tier: 'TIER_A_ENTERPRISE',
      passwordHash: await bcrypt.hash(adminPassword, 10)
    }
  });

  /*
   * 2. EUR wallet.
   */
  await prisma.wallet.upsert({
    where: {
      merchantId_currency: {
        merchantId: merchant.id,
        currency: 'EUR'
      }
    },
    update: {},
    create: {
      merchantId: merchant.id,
      currency: 'EUR',
      label: 'Conta Principal (EUR)',
      type: 'fiat'
    }
  });

  /*
   * 3. Store.
   */
  const store = await prisma.store.upsert({
    where: { storeCode },
    update: {
      status: 'active'
    },
    create: {
      merchantId: merchant.id,
      storeCode,
      name: 'Main Store',
      status: 'active',
      currency: 'EUR'
    }
  });

  /*
   * 4. Stripe gateway vault (fresh test credentials only).
   */
  if (stripeSecretKey) {
    const existingVault = await prisma.gatewayVault.findFirst({
      where: {
        merchantId: merchant.id,
        provider: 'stripe'
      }
    });

    const credentials = {
      secretKey: stripeSecretKey,
      publicKey: stripePublicKey,
      ...(stripeWebhookSecret
        ? { webhookSecret: stripeWebhookSecret }
        : {})
    };

    if (existingVault) {
      await prisma.gatewayVault.update({
        where: { id: existingVault.id },
        data: { credentials, isActive: true }
      });
    } else {
      await prisma.gatewayVault.create({
        data: {
          merchantId: merchant.id,
          storeId: store.id,
          provider: 'stripe',
          credentials,
          isActive: true
        }
      });
    }
  }

  /*
   * 5. Routing: card -> stripe.
   */
  const routingRules: any = {
    ...(store.routingRules as object),
    card: 'stripe'
  };

  await prisma.store.update({
    where: { id: store.id },
    data: { routingRules }
  });

  /*
   * 6. API key. Regenerates only when none exists for the store.
   */
  const existingKey = await prisma.apiKey.findFirst({
    where: { storeId: store.id }
  });

  let apiKey: string;

  if (existingKey) {
    apiKey = existingKey.key;
  } else {
    apiKey = `sk_test_xpay_${crypto.randomBytes(24).toString('hex')}`;

    await prisma.apiKey.create({
      data: {
        storeId: store.id,
        name: 'Default key (seeded)',
        key: apiKey,
        scopes: ['checkout', 'payments', 'transactions'],
        environment: 'test'
      }
    });
  }

  console.log(
    JSON.stringify(
      {
        level: 'info',
        event: 'seed_completed',
        merchantId: merchant.id,
        storeId: store.id,
        storeCode: store.storeCode,
        stripeVaultConfigured: Boolean(stripeSecretKey),
        apiKey
      },
      null,
      2
    )
  );

  console.log(
    '\nStore this API key now — it is shown once per seed run:\n' + apiKey
  );
}

main()
  .catch(error => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
