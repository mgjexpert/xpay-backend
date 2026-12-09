import { Response } from 'express';
import prisma from '../../../core/prisma';
import { AuthRequest } from '../../../middleware/auth.middleware';
import { calculateDPlus3ReleaseDate } from '../../../core/utils/business-days';

const FINANCE_TIMEZONE = 'Europe/Lisbon';

const toNumber = (value: unknown): number => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.round((parsed + Number.EPSILON) * 100) / 100 : 0;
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

export const getFinanceReleasesV2 = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHENTICATED', message: 'Merchant não autenticado.' }
    });
  }

  const currency = getCurrency(req);

  try {
    const [pendingMovements, stores] = await Promise.all([
      prisma.walletMovement.findMany({
        where: {
          merchantId,
          currency,
          direction: 'in',
          type: 'payment',
          status: 'pendente'
        },
        orderBy: { createdAt: 'asc' }
      }),
      prisma.store.findMany({
        where: { merchantId },
        select: { id: true, storeCode: true, name: true }
      })
    ]);

    const storeMap = new Map(stores.map(s => [s.id, s]));
    const fallbackStore = stores[0] ?? null;

    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: FINANCE_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());

    const items = pendingMovements.map(m => {
      const meta = (m.metadata && typeof m.metadata === 'object' ? m.metadata : {}) as Record<string, unknown>;
      const releaseDate = calculateDPlus3ReleaseDate(m.createdAt);
      const storeId = typeof meta.storeId === 'string' ? meta.storeId : fallbackStore?.id ?? null;
      const store = storeId ? storeMap.get(storeId) : fallbackStore;

      const net = toNumber(m.amount);
      const fee = toNumber(meta.fee ?? 0);
      const gross = toNumber(meta.grossAmount ?? net + fee);
      const isOverdue = releaseDate < today;

      return {
        id: m.id,
        date: releaseDate,
        availableOn: releaseDate,
        storeId: store?.id ?? null,
        storeCode: store?.storeCode ?? null,
        storeName: store?.name ?? null,
        gateway: typeof meta.provider === 'string' ? meta.provider : 'stripe_platform',
        gross,
        fee,
        fees: fee,
        net,
        amount: net,
        currency,
        movementCount: 1,
        status: isOverdue ? ('overdue' as const) : ('expected' as const),
        providerStatus: 'pending' as const,
        operationalStatus: isOverdue ? ('awaiting_admin' as const) : ('expected' as const),
        reference: m.reference ?? null,
        description: `Liquidação manual D+3 dias úteis (excl. fins de semana e feriados EU/BR)`
      };
    });

    const totalNet = toNumber(items.reduce((acc, i) => acc + i.net, 0));
    const overdueNet = toNumber(items.filter(i => i.status === 'overdue').reduce((acc, i) => acc + i.net, 0));
    const awaitingAdminNet = toNumber(
      items.filter(i => i.operationalStatus === 'awaiting_admin').reduce((acc, i) => acc + i.net, 0)
    );

    return res.json({
      success: true,
      data: {
        currency,
        timezone: FINANCE_TIMEZONE,
        settlementRule: 'D+3_BUSINESS_DAYS_EU_BR',
        items,
        summary: {
          totalNet,
          movementCount: items.length,
          overdueNet,
          awaitingAdminNet
        },
        semantics: {
          overdueMeansAvailable: false,
          providerAvailableRequiresAdminValidation: true,
          autoSettlement: false,
          autoFx: false
        },
        generatedAt: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('[FINANCE_RELEASES_V2_ERROR]', error);
    return res.status(500).json({
      success: false,
      error: { code: 'FINANCE_QUERY_FAILED', message: 'Erro ao carregar previsões de liberação.' }
    });
  }
};
