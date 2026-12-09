import { Response } from 'express';
import prisma from '../../../core/prisma';
import { AuthRequest } from '../../../middleware/auth.middleware';
import { calculateDPlus3ReleaseDate } from '../../../core/utils/business-days';

const FINANCE_TIMEZONE = 'Europe/Lisbon';

const toNumber = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
};

const getMerchantId = (req: AuthRequest): string | null =>
  req.merchantId || req.user?.id || null;

const getCurrency = (req: AuthRequest): string => {
  const candidate =
    typeof req.query.currency === 'string'
      ? req.query.currency.trim().toUpperCase()
      : 'EUR';
  return /^[A-Z]{3,5}$/.test(candidate) ? candidate : 'EUR';
};

const SUCCESS_STATUSES = new Set(['succeeded', 'approved', 'paid', 'captured', 'completed']);

export const getFinanceOverview = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHENTICATED', message: 'Merchant não autenticado.' }
    });
  }

  const currency = getCurrency(req);

  try {
    const now = new Date();
    const todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: FINANCE_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(now);

    const startOfWeek = new Date(now);
    const dayOfWeek = (startOfWeek.getUTCDay() + 6) % 7;
    startOfWeek.setUTCDate(startOfWeek.getUTCDate() - dayOfWeek);
    startOfWeek.setUTCHours(0, 0, 0, 0);

    const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    const [transactions, wallet, movements] = await Promise.all([
      prisma.transaction.findMany({
        where: { merchantId, currency },
        select: { amount: true, fee: true, status: true, createdAt: true }
      }),
      prisma.wallet.findUnique({
        where: { merchantId_currency: { merchantId, currency } }
      }),
      prisma.walletMovement.findMany({
        where: { merchantId, currency },
        select: { amount: true, direction: true, type: true, status: true, createdAt: true }
      })
    ]);

    const buckets = {
      today: { gross: 0, fees: 0, net: 0, transactions: 0 },
      week: { gross: 0, fees: 0, net: 0, transactions: 0 },
      month: { gross: 0, fees: 0, net: 0, transactions: 0 },
      allTime: { gross: 0, fees: 0, net: 0, transactions: 0 }
    };

    for (const tx of transactions) {
      if (!SUCCESS_STATUSES.has(tx.status.toLowerCase())) continue;
      const gross = toNumber(tx.amount);
      const fee = toNumber(tx.fee);
      const net = toNumber(gross - fee);
      const txDay = new Intl.DateTimeFormat('en-CA', {
        timeZone: FINANCE_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(tx.createdAt);

      buckets.allTime.gross = toNumber(buckets.allTime.gross + gross);
      buckets.allTime.fees = toNumber(buckets.allTime.fees + fee);
      buckets.allTime.net = toNumber(buckets.allTime.net + net);
      buckets.allTime.transactions += 1;

      if (tx.createdAt >= startOfMonth) {
        buckets.month.gross = toNumber(buckets.month.gross + gross);
        buckets.month.fees = toNumber(buckets.month.fees + fee);
        buckets.month.net = toNumber(buckets.month.net + net);
        buckets.month.transactions += 1;
      }

      if (tx.createdAt >= startOfWeek) {
        buckets.week.gross = toNumber(buckets.week.gross + gross);
        buckets.week.fees = toNumber(buckets.week.fees + fee);
        buckets.week.net = toNumber(buckets.week.net + net);
        buckets.week.transactions += 1;
      }

      if (txDay === todayStr) {
        buckets.today.gross = toNumber(buckets.today.gross + gross);
        buckets.today.fees = toNumber(buckets.today.fees + fee);
        buckets.today.net = toNumber(buckets.today.net + net);
        buckets.today.transactions += 1;
      }
    }

    const pendingMovements = movements.filter(
      m => m.direction === 'in' && m.type === 'payment' && m.status === 'pendente'
    );
    const pendingSum = toNumber(pendingMovements.reduce((acc, m) => acc + Number(m.amount), 0));

    const paidOut = movements.filter(
      m => m.direction === 'out' && ['paid', 'disponivel', 'completed', 'concluido'].includes(m.status.toLowerCase())
    );
    const scheduledOut = movements.filter(
      m => m.direction === 'out' && ['pendente', 'pending', 'scheduled', 'processing', 'em_transito'].includes(m.status.toLowerCase())
    );

    const available = toNumber(wallet?.available ?? 0);
    const balance = toNumber(wallet?.balance ?? 0);
    const reserved = toNumber(wallet?.reserved ?? 0);
    const nextDate = pendingMovements.length > 0
      ? calculateDPlus3ReleaseDate(pendingMovements[0].createdAt)
      : calculateDPlus3ReleaseDate(now);

    return res.json({
      success: true,
      data: {
        currency,
        timezone: FINANCE_TIMEZONE,
        generatedAt: now.toISOString(),
        sales: buckets,
        wallet: {
          id: wallet?.id ?? '',
          balance,
          pending: pendingSum,
          available,
          reserved
        },
        payouts: {
          paid: toNumber(paidOut.reduce((acc, m) => acc + Number(m.amount), 0)),
          paidCount: paidOut.length,
          scheduled: toNumber(scheduledOut.reduce((acc, m) => acc + Number(m.amount), 0)),
          scheduledCount: scheduledOut.length
        },
        projectedAvailable: toNumber(available + pendingSum),
        nextRelease: {
          date: nextDate,
          amount: pendingSum,
          status: nextDate < todayStr ? 'overdue' : 'expected',
          movementCount: pendingMovements.length
        }
      }
    });
  } catch (error) {
    console.error('[FINANCE_OVERVIEW_ERROR]', error);
    return res.status(500).json({
      success: false,
      error: { code: 'FINANCE_QUERY_FAILED', message: 'Erro ao carregar resumo financeiro.' }
    });
  }
};

export const getFinanceStores = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHENTICATED', message: 'Merchant não autenticado.' }
    });
  }

  const currency = getCurrency(req);

  try {
    const [stores, transactions, wallet, movements] = await Promise.all([
      prisma.store.findMany({
        where: { merchantId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, storeCode: true, name: true, currency: true }
      }),
      prisma.transaction.findMany({
        where: { merchantId, currency },
        select: { storeId: true, amount: true, fee: true, status: true }
      }),
      prisma.wallet.findUnique({
        where: { merchantId_currency: { merchantId, currency } },
        select: { available: true, reserved: true }
      }),
      prisma.walletMovement.findMany({
        where: { merchantId, currency },
        select: { amount: true, direction: true, status: true, metadata: true }
      })
    ]);

    const items = stores.map((store, index) => {
      const storeTxs = transactions.filter(t => t.storeId === store.id);
      const succeeded = storeTxs.filter(t => SUCCESS_STATUSES.has(t.status.toLowerCase()));
      const gross = toNumber(succeeded.reduce((acc, t) => acc + Number(t.amount), 0));
      const fees = toNumber(succeeded.reduce((acc, t) => acc + Number(t.fee ?? 0), 0));
      const net = toNumber(gross - fees);

      const pendingIn = movements
        .filter(m => m.direction === 'in' && m.status === 'pendente')
        .filter(m => {
          const metaStoreId = (m.metadata as any)?.storeId;
          return metaStoreId ? metaStoreId === store.id : index === 0;
        })
        .reduce((acc, m) => acc + Number(m.amount), 0);

      const releasedIn = movements
        .filter(m => m.direction === 'in' && m.status === 'disponivel')
        .filter(m => {
          const metaStoreId = (m.metadata as any)?.storeId;
          return metaStoreId ? metaStoreId === store.id : index === 0;
        })
        .reduce((acc, m) => acc + Number(m.amount), 0);

      const scheduledPayouts = movements
        .filter(m => m.direction === 'out' && ['pendente', 'pending', 'scheduled', 'processing'].includes(m.status.toLowerCase()))
        .filter(m => {
          const metaStoreId = (m.metadata as any)?.storeId;
          return metaStoreId ? metaStoreId === store.id : index === 0;
        })
        .reduce((acc, m) => acc + Number(m.amount), 0);

      const paidPayouts = movements
        .filter(m => m.direction === 'out' && ['paid', 'disponivel', 'completed'].includes(m.status.toLowerCase()))
        .filter(m => {
          const metaStoreId = (m.metadata as any)?.storeId;
          return metaStoreId ? metaStoreId === store.id : index === 0;
        })
        .reduce((acc, m) => acc + Number(m.amount), 0);

      const available = index === 0 ? toNumber(wallet?.available ?? 0) : toNumber(releasedIn);
      const reserved = index === 0 ? toNumber(wallet?.reserved ?? 0) : 0;

      return {
        storeId: store.id,
        storeCode: store.storeCode,
        storeName: store.name,
        currency,
        gross,
        fees,
        net,
        available,
        pending: toNumber(pendingIn),
        reserved,
        released: toNumber(releasedIn),
        scheduledPayouts: toNumber(scheduledPayouts),
        paidPayouts: toNumber(paidPayouts),
        operationalBalance: toNumber(available + pendingIn),
        transactionCount: storeTxs.length
      };
    });

    return res.json({
      success: true,
      data: {
        currency,
        stores: items,
        generatedAt: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('[FINANCE_STORES_ERROR]', error);
    return res.status(500).json({
      success: false,
      error: { code: 'FINANCE_QUERY_FAILED', message: 'Erro ao carregar saldos por loja.' }
    });
  }
};

export const getFxQuotes = async (req: AuthRequest, res: Response) => {
  const base = typeof req.query.base === 'string' ? req.query.base.trim().toUpperCase() : 'EUR';
  const quotesRaw = typeof req.query.quotes === 'string' ? req.query.quotes : 'BRL,USD,GBP';
  const quotes = quotesRaw
    .split(',')
    .map(q => q.trim().toUpperCase())
    .filter(q => /^[A-Z]{3,5}$/.test(q) && q !== base);

  return res.json({
    success: true,
    data: quotes.map(quote => ({
      base,
      quote,
      rate: null,
      source: 'xpay_manual_fx',
      updatedAt: new Date().toISOString()
    }))
  });
};
