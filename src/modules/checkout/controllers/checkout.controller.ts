import { Request, Response } from 'express';
import crypto from 'crypto';
import prisma from '../../../core/prisma';
import { executePayment } from '../../payments/services/payment.service';
import { env } from '../../../core/env';
import { resolveApiKey } from '../../../core/utils/api-key';

const PAYMENT_LABELS: Record<string, string> = {
  card: 'Cartão',
  mb_way: 'MB WAY',
  multibanco: 'Multibanco',
  bizum: 'Bizum',
  pix: 'PIX',
  apple_pay: 'Apple Pay',
  google_pay: 'Google Pay',
  bancontact: 'Bancontact',
  blik: 'BLIK',
  ideal: 'iDEAL',
  eps: 'EPS',
  klarna: 'Klarna',
  amazon_pay: 'Amazon Pay'
};

const extractEnabledPaymentMethods = (routingRules: unknown) => {
  const rules =
    routingRules && typeof routingRules === 'object' && !Array.isArray(routingRules)
      ? (routingRules as Record<string, unknown>)
      : {};

  return Object.keys(PAYMENT_LABELS)
    .filter(code => typeof rules[code] === 'string' && String(rules[code]).trim().length > 0)
    .map(code => ({
      code,
      label: PAYMENT_LABELS[code],
      provider: String(rules[code]).trim()
    }));
};

export const createSession = async (req: Request, res: Response) => {
  try {
    const { amount, currency = 'EUR', reference, customerEmail, metadata } = req.body ?? {};

    const keyRecord = await resolveApiKey(req);

    if (!keyRecord) {
      return res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Acesso negado.' }
      });
    }

    if (keyRecord.store.status !== 'active') {
      return res.status(403).json({
        success: false,
        error: { code: 'STORE_INACTIVE', message: 'A loja não está ativa para aceitar pagamentos.' }
      });
    }

    const amountMinor = Number(amount);
    if (!Number.isFinite(amountMinor) || !Number.isInteger(amountMinor) || amountMinor < 50) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_AMOUNT', message: 'O montante deve ser um inteiro em cêntimos (>= 50).' }
      });
    }

    const normalizedCurrency = String(currency ?? 'EUR').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_CURRENCY', message: 'Moeda inválida (ISO 4217 de 3 letras).' }
      });
    }

    const storeMeta = await prisma.store.findUnique({
      where: { id: keyRecord.store.id },
      select: { routingRules: true }
    });
    const enabledPaymentMethods = extractEnabledPaymentMethods(storeMeta?.routingRules);

    const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
    const resolvedReference = String(reference ?? '').trim() || (idempotencyKey ? `IDEM-${idempotencyKey}` : `CHK-${Date.now()}`);

    if (idempotencyKey) {
      const existing = await prisma.checkoutSession.findFirst({
        where: {
          storeId: keyRecord.store.id,
          reference: resolvedReference,
          status: { in: ['pending', 'processing'] },
          expiresAt: { gt: new Date() }
        }
      });

      if (existing) {
        return res.status(200).json({
          success: true,
          idempotent: true,
          data: {
            sessionId: existing.id,
            checkoutUrl: existing.checkoutUrl,
            storeCode: keyRecord.store.storeCode,
            reference: existing.reference,
            expiresAt: existing.expiresAt.toISOString(),
            paymentMethods: enabledPaymentMethods
          }
        });
      }
    }

    const amountMajor = amountMinor / 100;
    const sessionId = crypto.randomUUID();
    const checkoutBaseUrl = env.checkoutBaseUrl.replace(/\/+$/, '');
    const checkoutUrl = `${checkoutBaseUrl}/pay/${sessionId}`;

    const session = await prisma.checkoutSession.create({
      data: {
        id: sessionId,
        merchantId: keyRecord.store.merchantId,
        storeId: keyRecord.store.id,
        amount: amountMajor,
        checkoutUrl,
        currency: normalizedCurrency,
        reference: resolvedReference,
        customerEmail: typeof customerEmail === 'string' && customerEmail.trim() ? customerEmail.trim() : null,
        metadata: metadata && typeof metadata === 'object' ? metadata : {},
        status: 'pending',
        expiresAt: new Date(Date.now() + 30 * 60 * 1000)
      }
    });

    return res.status(201).json({
      success: true,
      data: {
        sessionId: session.id,
        checkoutUrl: session.checkoutUrl,
        storeCode: keyRecord.store.storeCode,
        reference: session.reference,
        expiresAt: session.expiresAt.toISOString(),
        paymentMethods: enabledPaymentMethods
      }
    });
  } catch (error) {
    console.error('[CHECKOUT_CREATE_SESSION_ERROR]', error);
    return res.status(500).json({ success: false, message: 'Erro interno.' });
  }
};

export const loadSession = async (req: Request, res: Response) => {
  try {
    const sessionId = String(req.params.sessionId ?? '');
    const session = await prisma.checkoutSession.findUnique({
      where: { id: sessionId },
      include: { store: true }
    });

    if (!session) {
      return res.status(404).json({ success: false, message: 'Sessão não encontrada.' });
    }

    const store = session.store;
    const routingRules = (store?.routingRules as Record<string, unknown>) || {};
    const paymentMethods = extractEnabledPaymentMethods(routingRules);

    const config =
      routingRules._config && typeof routingRules._config === 'object'
        ? (routingRules._config as Record<string, unknown>)
        : {};

    const isExpired = session.status !== 'succeeded' && session.expiresAt.getTime() <= Date.now();
    const effectiveStatus = isExpired ? 'expired' : session.status;

    return res.status(200).json({
      success: true,
      data: {
        sessionId: session.id,
        storeId: session.storeId,
        storeCode: store?.storeCode || null,
        storeName: store?.name || 'Store',
        amount: Number(session.amount),
        currency: session.currency,
        reference: session.reference,
        status: effectiveStatus,
        customerEmail: session.customerEmail ?? null,
        metadata: session.metadata ?? {},
        expiresAt: session.expiresAt?.toISOString?.() ?? session.expiresAt,
        checkoutUrl: session.checkoutUrl ?? null,
        returnUrl: typeof config.successUrl === 'string' ? config.successUrl : null,
        primaryColor: typeof config.primaryColor === 'string' ? config.primaryColor : null,
        logoUrl: store?.logoUrl || null,
        theme: store?.theme || 'light',
        paymentMethods
      }
    });
  } catch {
    return res.status(500).json({ success: false, message: 'Erro interno.' });
  }
};

export const initiatePayment = async (req: Request, res: Response) => {
  try {
    const { sessionId, paymentMethod, customer } = req.body ?? {};
    const normalizedMethod = String(paymentMethod ?? '').trim().toLowerCase();

    if (!sessionId || !normalizedMethod) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_REQUEST', message: 'Dados incompletos.' }
      });
    }

    const session = await prisma.checkoutSession.findUnique({
      where: { id: String(sessionId) },
      include: { store: true }
    });

    if (!session) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Sessão inválida.' }
      });
    }

    if (session.expiresAt.getTime() <= Date.now()) {
      if (session.status !== 'succeeded') {
        await prisma.checkoutSession.update({
          where: { id: session.id },
          data: { status: 'expired' }
        });
      }
      return res.status(410).json({
        success: false,
        error: { code: 'SESSION_EXPIRED', message: 'Sessão expirada.' }
      });
    }

    if (session.status === 'succeeded') {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_PAID', message: 'Esta sessão já foi paga.' }
      });
    }

    const enabledMethods = extractEnabledPaymentMethods(session.store?.routingRules);
    if (!enabledMethods.some(m => m.code === normalizedMethod)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'METHOD_NOT_ENABLED',
          message: `Método de pagamento "${normalizedMethod}" não está ativo nesta loja.`
        }
      });
    }

    const headerIdempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();

    const result = await executePayment({
      amount: Math.round(Number(session.amount) * 100),
      currency: session.currency,
      paymentMethod: normalizedMethod,
      storeId: session.storeId,
      metadata: {
        ...(session.metadata as object),
        customerEmail: session.customerEmail,
        ...(customer && typeof customer === 'object' ? customer : {})
      },
      merchantReference: session.reference || `CHK-${session.id}`,
      idempotencyKey: headerIdempotencyKey || undefined
    });

    if (session.status === 'pending') {
      await prisma.checkoutSession.update({
        where: { id: session.id },
        data: { status: 'processing' }
      });
    }

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error: any) {
    console.error('[CHECKOUT_INITIATE_ERROR]', error);
    return res.status(400).json({
      success: false,
      message: error.message || 'Erro ao iniciar pagamento.'
    });
  }
};
