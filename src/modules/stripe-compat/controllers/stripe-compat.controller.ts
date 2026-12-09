import crypto from 'crypto';
import { Request, Response } from 'express';
import prisma from '../../../core/prisma';
import { resolveApiKey } from '../../../core/utils/api-key';
import { decryptCredentials } from '../../../core/utils/vault-crypto';
import { createStripeClient } from '../../../core/utils/stripe-client';
import { minorToMajor } from '../../../core/utils/currency-units';
import { logger } from '../../../core/utils/logger';

interface ResolvedTenant {
  merchantId: string;
  storeId: string;
  storeCode: string;
  storeName: string;
  routingRules: Record<string, unknown>;
}

const sendStripeError = (
  res: Response,
  status: number,
  type: string,
  code: string,
  message: string
) =>
  res.status(status).json({
    error: { type, code, message }
  });

const normalizeStringArray = (raw: unknown): string[] => {
  if (Array.isArray(raw)) {
    return raw.map(v => String(v ?? '').trim().toLowerCase()).filter(Boolean);
  }
  if (raw && typeof raw === 'object') {
    return Object.keys(raw as Record<string, unknown>)
      .sort((a, b) => Number(a) - Number(b))
      .map(k => String((raw as Record<string, unknown>)[k] ?? '').trim().toLowerCase())
      .filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return [raw.trim().toLowerCase()];
  }
  return [];
};

const normalizeMetadata = (raw: unknown): Record<string, string> => {
  const result: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v !== undefined && v !== null && typeof v !== 'object') {
      const key = String(k).trim().slice(0, 40);
      if (key) result[key] = String(v).slice(0, 500);
    }
  }
  return result;
};

const mapStripeStatusToXpay = (status?: string | null): string => {
  switch (String(status ?? '').toLowerCase()) {
    case 'succeeded':
      return 'succeeded';
    case 'processing':
      return 'processing';
    case 'canceled':
      return 'canceled';
    case 'requires_payment_method':
    case 'requires_confirmation':
    case 'requires_action':
    case 'requires_capture':
      return 'pending';
    default:
      return 'pending';
  }
};

async function authenticateTenant(req: Request, res: Response): Promise<ResolvedTenant | null> {
  const keyRecord = await resolveApiKey(req);
  if (!keyRecord) {
    sendStripeError(res, 401, 'authentication_error', 'invalid_api_key', 'Invalid or missing XPAY API key.');
    return null;
  }

  if (keyRecord.store.status !== 'active') {
    sendStripeError(res, 403, 'invalid_request_error', 'store_inactive', 'Store is not active.');
    return null;
  }

  const headerStoreId = String(req.headers['x-store-id'] ?? '').trim();
  if (
    headerStoreId &&
    headerStoreId !== keyRecord.store.id &&
    headerStoreId.toLowerCase() !== keyRecord.store.storeCode.toLowerCase()
  ) {
    sendStripeError(res, 403, 'invalid_request_error', 'store_mismatch', 'X-Store-Id does not match API key store.');
    return null;
  }

  const storeRow = await prisma.store.findUnique({
    where: { id: keyRecord.store.id },
    select: { routingRules: true }
  });

  const routingRules =
    storeRow?.routingRules && typeof storeRow.routingRules === 'object' && !Array.isArray(storeRow.routingRules)
      ? (storeRow.routingRules as Record<string, unknown>)
      : {};

  return {
    merchantId: keyRecord.store.merchantId,
    storeId: keyRecord.store.id,
    storeCode: keyRecord.store.storeCode,
    storeName: keyRecord.store.name,
    routingRules
  };
}

async function resolveStripeVault(tenant: ResolvedTenant) {
  const merchantVaults = await prisma.gatewayVault.findMany({
    where: {
      merchantId: tenant.merchantId,
      isActive: true,
      provider: { contains: 'stripe', mode: 'insensitive' },
      OR: [{ storeId: tenant.storeId }, { storeId: null }]
    },
    orderBy: { createdAt: 'desc' }
  });

  let vault: (typeof merchantVaults)[number] | null =
    merchantVaults.find(v => v.storeId === tenant.storeId) ||
    merchantVaults[0] ||
    null;

  if (!vault) {
    vault = await prisma.gatewayVault.findFirst({
      where: {
        provider: 'stripe_platform',
        isActive: true,
        merchant: { tier: 'TIER_A_PLATFORM', status: 'active' }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  if (!vault) return null;

  const credentials = decryptCredentials(vault.credentialsCipher);
  const secretKey = String(credentials.secretKey ?? '').trim();
  if (!secretKey) return null;

  return { vault, secretKey, stripe: createStripeClient(secretKey) };
}

const getScopedIdempotencyKey = (req: Request, storeId: string): string | undefined => {
  const raw = String(req.headers['idempotency-key'] ?? '').trim();
  if (!raw) return undefined;
  return `s2s_${storeId}_${raw}`.slice(0, 255);
};

const handleUpstreamError = (res: Response, error: any, fallbackMessage: string) => {
  const status = Number(error?.statusCode ?? error?.status ?? 500);
  const httpStatus = status >= 400 && status < 600 ? status : 500;
  return sendStripeError(
    res,
    httpStatus,
    String(error?.type || 'api_error'),
    String(error?.code || 'stripe_upstream_error'),
    String(error?.message || fallbackMessage)
  );
};

/*
 * POST /api/stripe/v1/payment_intents
 */
export const createPaymentIntent = async (req: Request, res: Response) => {
  const tenant = await authenticateTenant(req, res);
  if (!tenant) return;

  try {
    const body = req.body ?? {};
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount < 50) {
      return sendStripeError(
        res,
        400,
        'invalid_request_error',
        'parameter_invalid_integer',
        'amount must be a positive integer in minor units (>= 50).'
      );
    }

    const currency = String(body.currency ?? '').trim().toLowerCase();
    if (!/^[a-z]{3}$/.test(currency)) {
      return sendStripeError(
        res,
        400,
        'invalid_request_error',
        'parameter_invalid_empty',
        'currency must be a 3-letter ISO code (e.g. eur).'
      );
    }

    const paymentMethodTypes = normalizeStringArray(body.payment_method_types);
    const configuredMethods = Object.entries(tenant.routingRules)
      .filter(([k, v]) => k !== '_config' && typeof v === 'string' && v.trim().length > 0)
      .map(([k]) => k.toLowerCase());

    if (paymentMethodTypes.length > 0 && configuredMethods.length > 0) {
      const disallowed = paymentMethodTypes.filter(m => !configuredMethods.includes(m));
      if (disallowed.length > 0) {
        return sendStripeError(
          res,
          400,
          'invalid_request_error',
          'payment_method_not_enabled',
          `Payment method(s) not enabled for store ${tenant.storeCode}: ${disallowed.join(', ')}.`
        );
      }
    }

    const resolved = await resolveStripeVault(tenant);
    if (!resolved) {
      return sendStripeError(
        res,
        503,
        'api_error',
        'gateway_not_configured',
        'No active Stripe gateway vault configured for this store.'
      );
    }

    const txId = crypto.randomUUID();
    const incomingMetadata = normalizeMetadata(body.metadata);
    const mergedMetadata: Record<string, string> = {
      ...incomingMetadata,
      xpay_merchant_id: tenant.merchantId,
      xpay_store_id: tenant.storeId,
      xpay_store_code: tenant.storeCode,
      xpay_transaction_id: txId,
      xpayments_transaction_id: txId
    };

    const stripePayload: Record<string, unknown> = {
      amount,
      currency,
      metadata: mergedMetadata
    };

    if (paymentMethodTypes.length > 0) {
      stripePayload.payment_method_types = paymentMethodTypes;
    } else {
      const autoRaw = body.automatic_payment_methods;
      const enabled =
        autoRaw && typeof autoRaw === 'object'
          ? String((autoRaw as Record<string, unknown>).enabled ?? 'true').toLowerCase() !== 'false'
          : true;
      stripePayload.automatic_payment_methods = { enabled };
    }

    if (typeof body.description === 'string' && body.description.trim()) {
      stripePayload.description = body.description.trim().slice(0, 500);
    }
    if (typeof body.receipt_email === 'string' && body.receipt_email.trim()) {
      stripePayload.receipt_email = body.receipt_email.trim();
    }
    if (typeof body.setup_future_usage === 'string' && body.setup_future_usage.trim()) {
      stripePayload.setup_future_usage = body.setup_future_usage.trim();
    }
    if (body.payment_method_options && typeof body.payment_method_options === 'object') {
      stripePayload.payment_method_options = body.payment_method_options;
    }

    const idempotencyKey = getScopedIdempotencyKey(req, tenant.storeId);
    const intent = await resolved.stripe.paymentIntents.create(
      stripePayload as any,
      idempotencyKey ? { idempotencyKey } : undefined
    );

    const existingTx = await prisma.transaction.findFirst({
      where: { providerId: intent.id, merchantId: tenant.merchantId, storeId: tenant.storeId }
    });

    if (!existingTx) {
      const rawRef =
        incomingMetadata.merchant_reference ||
        incomingMetadata.order_number ||
        intent.id;
      const uniqueRef = (await prisma.transaction.findUnique({ where: { reference: rawRef }, select: { id: true } }))
        ? `${rawRef}-${intent.id.slice(-8)}`
        : rawRef;

      await prisma.transaction.create({
        data: {
          id: txId,
          merchantId: tenant.merchantId,
          storeId: tenant.storeId,
          gatewayVaultId: resolved.vault.id,
          providerId: intent.id,
          reference: uniqueRef,
          customerEmail: typeof body.receipt_email === 'string' ? body.receipt_email.trim() : null,
          amount: minorToMajor(amount, currency),
          currency: currency.toUpperCase(),
          status: mapStripeStatusToXpay(intent.status),
          method: paymentMethodTypes[0] || 'card',
          country: incomingMetadata.customer_country || null,
          gateway: resolved.vault.provider,
          metadata: mergedMetadata,
          rawResponse: JSON.parse(JSON.stringify(intent))
        }
      });
    }

    logger.info('stripe_compat_pi_created', {
      storeCode: tenant.storeCode,
      providerId: intent.id,
      amount,
      currency
    });

    return res.status(200).json(intent);
  } catch (error: any) {
    logger.error('stripe_compat_pi_create_error', {
      storeCode: tenant.storeCode,
      error: error?.message || String(error)
    });
    return handleUpstreamError(res, error, 'Failed to create PaymentIntent.');
  }
};

/*
 * GET /api/stripe/v1/payment_intents/:id
 */
export const retrievePaymentIntent = async (req: Request, res: Response) => {
  const tenant = await authenticateTenant(req, res);
  if (!tenant) return;

  const paymentIntentId = String(req.params.id ?? '').trim();
  if (!paymentIntentId) {
    return sendStripeError(res, 400, 'invalid_request_error', 'parameter_missing', 'PaymentIntent id is required.');
  }

  try {
    const tx = await prisma.transaction.findFirst({
      where: {
        providerId: paymentIntentId,
        merchantId: tenant.merchantId,
        storeId: tenant.storeId
      }
    });

    if (!tx) {
      return sendStripeError(
        res,
        404,
        'invalid_request_error',
        'resource_missing',
        `No such payment_intent: '${paymentIntentId}'`
      );
    }

    const resolved = await resolveStripeVault(tenant);
    if (!resolved) {
      return sendStripeError(res, 503, 'api_error', 'gateway_not_configured', 'No active Stripe gateway vault.');
    }

    const intent = await resolved.stripe.paymentIntents.retrieve(paymentIntentId, {
      expand: ['payment_method']
    });

    const mappedStatus = mapStripeStatusToXpay(intent.status);
    if (tx.status !== 'succeeded' && mappedStatus !== tx.status) {
      await prisma.transaction.updateMany({
        where: { id: tx.id, status: { not: 'succeeded' } },
        data: {
          status: mappedStatus,
          rawResponse: JSON.parse(JSON.stringify(intent))
        }
      });
    }

    return res.status(200).json(intent);
  } catch (error: any) {
    return handleUpstreamError(res, error, 'Failed to retrieve PaymentIntent.');
  }
};

/*
 * POST /api/stripe/v1/payment_intents/:id
 */
export const updatePaymentIntent = async (req: Request, res: Response) => {
  const tenant = await authenticateTenant(req, res);
  if (!tenant) return;

  const paymentIntentId = String(req.params.id ?? '').trim();
  if (!paymentIntentId) {
    return sendStripeError(res, 400, 'invalid_request_error', 'parameter_missing', 'PaymentIntent id is required.');
  }

  try {
    const tx = await prisma.transaction.findFirst({
      where: {
        providerId: paymentIntentId,
        merchantId: tenant.merchantId,
        storeId: tenant.storeId
      }
    });

    if (!tx) {
      return sendStripeError(
        res,
        404,
        'invalid_request_error',
        'resource_missing',
        `No such payment_intent: '${paymentIntentId}'`
      );
    }

    const resolved = await resolveStripeVault(tenant);
    if (!resolved) {
      return sendStripeError(res, 503, 'api_error', 'gateway_not_configured', 'No active Stripe gateway vault.');
    }

    const body = req.body ?? {};
    const updatePayload: Record<string, unknown> = {};
    const incomingMetadata = normalizeMetadata(body.metadata);
    if (Object.keys(incomingMetadata).length > 0) {
      updatePayload.metadata = incomingMetadata;
    }
    if (typeof body.description === 'string' && body.description.trim()) {
      updatePayload.description = body.description.trim().slice(0, 500);
    }
    if (typeof body.receipt_email === 'string' && body.receipt_email.trim()) {
      updatePayload.receipt_email = body.receipt_email.trim();
    }

    const idempotencyKey = getScopedIdempotencyKey(req, tenant.storeId);
    const intent = await resolved.stripe.paymentIntents.update(
      paymentIntentId,
      updatePayload as any,
      idempotencyKey ? { idempotencyKey } : undefined
    );

    await prisma.transaction.update({
      where: { id: tx.id },
      data: {
        metadata: JSON.parse(
          JSON.stringify({
            ...((tx.metadata as Record<string, unknown>) || {}),
            ...incomingMetadata
          })
        ),
        rawResponse: JSON.parse(JSON.stringify(intent))
      }
    });

    return res.status(200).json(intent);
  } catch (error: any) {
    return handleUpstreamError(res, error, 'Failed to update PaymentIntent.');
  }
};

/*
 * POST /api/stripe/v1/payment_intents/:id/cancel
 */
export const cancelPaymentIntent = async (req: Request, res: Response) => {
  const tenant = await authenticateTenant(req, res);
  if (!tenant) return;

  const paymentIntentId = String(req.params.id ?? '').trim();
  if (!paymentIntentId) {
    return sendStripeError(res, 400, 'invalid_request_error', 'parameter_missing', 'PaymentIntent id is required.');
  }

  try {
    const tx = await prisma.transaction.findFirst({
      where: {
        providerId: paymentIntentId,
        merchantId: tenant.merchantId,
        storeId: tenant.storeId
      }
    });

    if (!tx) {
      return sendStripeError(
        res,
        404,
        'invalid_request_error',
        'resource_missing',
        `No such payment_intent: '${paymentIntentId}'`
      );
    }

    const resolved = await resolveStripeVault(tenant);
    if (!resolved) {
      return sendStripeError(res, 503, 'api_error', 'gateway_not_configured', 'No active Stripe gateway vault.');
    }

    const idempotencyKey = getScopedIdempotencyKey(req, tenant.storeId);
    const intent = await resolved.stripe.paymentIntents.cancel(
      paymentIntentId,
      undefined,
      idempotencyKey ? { idempotencyKey } : undefined
    );

    await prisma.transaction.updateMany({
      where: { id: tx.id, status: { not: 'succeeded' } },
      data: {
        status: 'canceled',
        rawResponse: JSON.parse(JSON.stringify(intent))
      }
    });

    return res.status(200).json(intent);
  } catch (error: any) {
    return handleUpstreamError(res, error, 'Failed to cancel PaymentIntent.');
  }
};

/*
 * POST /api/stripe/v1/payment_intents/:id/capture
 */
export const capturePaymentIntent = async (req: Request, res: Response) => {
  const tenant = await authenticateTenant(req, res);
  if (!tenant) return;

  const paymentIntentId = String(req.params.id ?? '').trim();
  if (!paymentIntentId) {
    return sendStripeError(res, 400, 'invalid_request_error', 'parameter_missing', 'PaymentIntent id is required.');
  }

  try {
    const tx = await prisma.transaction.findFirst({
      where: {
        providerId: paymentIntentId,
        merchantId: tenant.merchantId,
        storeId: tenant.storeId
      }
    });

    if (!tx) {
      return sendStripeError(
        res,
        404,
        'invalid_request_error',
        'resource_missing',
        `No such payment_intent: '${paymentIntentId}'`
      );
    }

    const resolved = await resolveStripeVault(tenant);
    if (!resolved) {
      return sendStripeError(res, 503, 'api_error', 'gateway_not_configured', 'No active Stripe gateway vault.');
    }

    const idempotencyKey = getScopedIdempotencyKey(req, tenant.storeId);
    const intent = await resolved.stripe.paymentIntents.capture(
      paymentIntentId,
      undefined,
      idempotencyKey ? { idempotencyKey } : undefined
    );

    await prisma.transaction.update({
      where: { id: tx.id },
      data: {
        status: mapStripeStatusToXpay(intent.status),
        rawResponse: JSON.parse(JSON.stringify(intent))
      }
    });

    return res.status(200).json(intent);
  } catch (error: any) {
    return handleUpstreamError(res, error, 'Failed to capture PaymentIntent.');
  }
};

/*
 * POST /api/stripe/v1/refunds
 */
export const createRefund = async (req: Request, res: Response) => {
  const tenant = await authenticateTenant(req, res);
  if (!tenant) return;

  try {
    const body = req.body ?? {};
    const paymentIntentId = String(body.payment_intent ?? '').trim();
    if (!paymentIntentId) {
      return sendStripeError(res, 400, 'invalid_request_error', 'parameter_missing', 'payment_intent is required.');
    }

    const tx = await prisma.transaction.findFirst({
      where: {
        providerId: paymentIntentId,
        merchantId: tenant.merchantId,
        storeId: tenant.storeId
      }
    });

    if (!tx) {
      return sendStripeError(
        res,
        404,
        'invalid_request_error',
        'resource_missing',
        `No such payment_intent: '${paymentIntentId}'`
      );
    }

    const resolved = await resolveStripeVault(tenant);
    if (!resolved) {
      return sendStripeError(res, 503, 'api_error', 'gateway_not_configured', 'No active Stripe gateway vault.');
    }

    const refundPayload: Record<string, unknown> = {
      payment_intent: paymentIntentId
    };

    if (body.amount !== undefined && body.amount !== '') {
      const amount = Number(body.amount);
      if (!Number.isInteger(amount) || amount <= 0) {
        return sendStripeError(res, 400, 'invalid_request_error', 'parameter_invalid_integer', 'Invalid refund amount.');
      }
      refundPayload.amount = amount;
    }

    if (typeof body.reason === 'string' && ['duplicate', 'fraudulent', 'requested_by_customer'].includes(body.reason)) {
      refundPayload.reason = body.reason;
    }

    const idempotencyKey = getScopedIdempotencyKey(req, tenant.storeId);
    const refund = await resolved.stripe.refunds.create(
      refundPayload as any,
      idempotencyKey ? { idempotencyKey } : undefined
    );

    await prisma.transaction.update({
      where: { id: tx.id },
      data: {
        metadata: JSON.parse(
          JSON.stringify({
            ...((tx.metadata as Record<string, unknown>) || {}),
            lastRefundId: refund.id,
            lastRefundStatus: refund.status
          })
        )
      }
    });

    return res.status(200).json(refund);
  } catch (error: any) {
    return handleUpstreamError(res, error, 'Failed to create refund.');
  }
};
