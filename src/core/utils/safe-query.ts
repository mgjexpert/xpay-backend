/*
 * Safe raw-query helper for the clean-install schema.
 *
 * Some read-models (treasury physical wallets, payout statements) were
 * built against legacy production tables that are NOT part of the clean
 * 11-model schema. Until those features are re-implemented, the queries
 * degrade to an empty result instead of crashing the endpoint — the
 * dashboard renders empty states and everything else keeps working.
 */

import { Prisma, PrismaClient } from '@prisma/client';
import { logger } from './logger';

const prisma = new PrismaClient();

export async function safeQueryRaw<T = Record<string, unknown>>(
  query: Prisma.Sql,
  fallback: T[] = []
): Promise<T[]> {
  try {
    return await prisma.$queryRaw<T[]>(query);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    // Missing table/column on the clean schema -> graceful empty result.
    if (/relation .* does not exist|column .* does not exist/i.test(message)) {
      logger.warn('legacy_read_model_unavailable', {
        hint: 'Query targets a legacy table not present in the clean schema.',
        tables: extractTables(query)
      });
      return fallback;
    }

    throw error;
  }
}

function extractTables(query: Prisma.Sql): string[] {
  const sql = String(query.sql ?? '');
  const matches = sql.match(/FROM\s+([a-zA-Z_][a-zA-Z0-9_.]*)/gi) ?? [];
  return matches.map(m => m.replace(/FROM\s+/i, ''));
}
