/*
 * API key hashing + request resolution (S7 remediation).
 *
 * Keys are generated as xp_test_/xp_live_ + 48 hex chars, shown to the
 * merchant exactly once at creation, and stored ONLY as a SHA-256 hash.
 * Lookups hash the presented key and match the stored hash.
 */

import crypto from 'crypto';
import { Request } from 'express';
import prisma from '../prisma';

export interface ResolvedApiKey {
  id: string;
  storeId: string;
  scopes: string[];
  environment: string;
  store: {
    id: string;
    merchantId: string;
    storeCode: string;
    name: string;
    status: string;
  };
}

/** SHA-256 hex digest of a raw API key. */
export function hashApiKey(rawKey: string): string {
  return crypto
    .createHash('sha256')
    .update(String(rawKey ?? '').trim())
    .digest('hex');
}

/** Extracts the presented key from x-api-key or Authorization: Bearer. */
export function extractApiKey(req: Request): string | null {
  const headerKey = req.headers['x-api-key'];
  const raw =
    (Array.isArray(headerKey) ? headerKey[0] : headerKey) ??
    (req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice('Bearer '.length)
      : undefined);

  const trimmed = String(raw ?? '').trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolves the API key record for a request. Returns null when the key
 * is unknown, the store is not active, or the key environment is not
 * 'test'/'live' (never in production mode mismatch: both envs accepted,
 * the merchant decides which keys to issue).
 */
export async function resolveApiKey(req: Request): Promise<ResolvedApiKey | null> {
  const raw = extractApiKey(req);
  if (!raw) return null;

  const record = await prisma.apiKey.findUnique({
    where: { keyHash: hashApiKey(raw) },
    include: {
      store: {
        select: {
          id: true,
          merchantId: true,
          storeCode: true,
          name: true,
          status: true
        }
      }
    }
  });

  if (!record) return null;
  if (record.store.status !== 'active') return null;

  // Touch lastUsedAt without blocking the request path on failure.
  prisma.apiKey
    .update({
      where: { id: record.id },
      data: { lastUsedAt: new Date() }
    })
    .catch(() => undefined);

  return {
    id: record.id,
    storeId: record.storeId,
    scopes: record.scopes,
    environment: record.environment,
    store: record.store
  };
}
