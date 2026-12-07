/*
 * XPAY first-boot seed (clean install).
 *
 * Creates, idempotently:
 *   1. The admin merchant (SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD)
 *   2. The main store (SEED_STORE_CODE, default "main")
 *   3. A EUR wallet for the merchant
 *   4. The platform Stripe vault (encrypted) from STRIPE_* env vars
 *
 * Safe to re-run: every step upserts or skips when the record exists.
 * Never prints secrets. Run with: npm run db:seed
 */

import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { encryptCredentials } from '../src/core/utils/vault-crypto';

const prisma = new PrismaClient();

async function main() {
  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? '').trim().toLowerCase();
  const adminPassword = (process.env.SEED_ADMIN_PASSWORD ?? '').trim();
  const storeCode = (process.env.SEED_STORE_CODE ?? 'main').trim().toLowerCase();

  if (!adminEmail || !adminPassword) {
    throw new Error(
      'SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must be set (see .env.example).'
    );
  }

  if (adminPassword.length < 10) {
    throw new Error('SEED_ADMIN_PASSWORD must be at least 10 characters.');
  }

  if (!process.env.ENCRYPTION_MASTER_KEY) {
    throw new Error(
      'ENCRYPTION_MASTER_KEY must be set (openssl rand -hex 32) — vault credentials are encrypted at rest.'
    );
  }

  /*
   * 1. Admin merchant (status active — first merchant is the platform owner).
   */
  const passwordHash = await bcrypt.hash(adminPassword, 12);

  const merchant = await prisma.merchant.upsert({
    where: { email: adminEmail },
    update: {}, // never overwrite an existing merchant from a seed re-run
    create: {
      email: adminEmail,
      name: 'XPay Admin',
      passwordHash,
      status: 'active',
      tier: 'TIER_A_PLATFORM'
    }
  });

  console.log(`[seed] merchant ready: ${merchant.email}`);

  /*
   * 2. Main store.
   */
  const store = await prisma.store.upsert({
    where: { storeCode },
    update: {},
    create: {
      merchantId: merchant.id,
      storeCode,
      name: 'Main Store',
      status: 'active',
      currency: 'EUR',
      // Default routing: card payments through the platform Stripe vault
      // (the vault is only seeded when STRIPE_SECRET_KEY is set).
      routingRules: process.env.STRIPE_SECRET_KEY
        ? ({ card: 'stripe_platform' } as object)
        : undefined
    }
  });

  console.log(`[seed] store ready: ${store.storeCode}`);

  /*
   * 3. EUR wallet.
   */
  const wallet = await prisma.wallet.upsert({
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
      label: 'Main EUR wallet',
      type: 'fiat'
    }
  });

  console.log(`[seed] wallet ready: ${wallet.currency}`);

  /*
   * 4. Platform Stripe vault — encrypted at rest, credentials taken
   *      from the environment (sk_test_ or sk_live_). Optional: skipped
   *      silently when STRIPE_SECRET_KEY is not set.
   */
  const secretKey = (process.env.STRIPE_SECRET_KEY ?? '').trim();
  const publicKey = (process.env.STRIPE_PUBLIC_KEY ?? '').trim();
  const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET ?? '').trim();

  if (secretKey) {
    if (!secretKey.startsWith('sk_test_') && !secretKey.startsWith('sk_live_')) {
      throw new Error(
        'Refusing to seed an invalid Stripe key. Expected sk_test_ or sk_live_ prefix.'
      );
    }

    const existingVault = await prisma.gatewayVault.findFirst({
      where: {
        merchantId: merchant.id,
        storeId: store.id,
        provider: 'stripe_platform'
      },
      select: { id: true }
    });

    if (existingVault) {
      console.log('[seed] stripe vault already present (kept as-is)');
    } else {
      await prisma.gatewayVault.create({
        data: {
          merchantId: merchant.id,
          storeId: store.id,
          provider: 'stripe_platform',
          credentialsCipher: encryptCredentials({
            secretKey,
            publicKey,
            webhookSecret
          }),
          isActive: true
        }
      });

      console.log('[seed] stripe platform vault created (encrypted)');
    }
  } else {
    console.log('[seed] STRIPE_SECRET_KEY not set — vault seeding skipped');
  }

  console.log('[seed] done');
}

main()
  .catch(error => {
    console.error('[seed] failed:', error.message);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
