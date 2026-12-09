import prisma from '../../../core/prisma';
import { decryptCredentials } from '../../../core/utils/vault-crypto';
import { createStripeClient } from '../../../core/utils/stripe-client';
import { minorToMajor } from '../../../core/utils/currency-units';

const STRIPE_SUPPORTED_METHODS = new Set([
  'card',
  'multibanco',
  'mb_way',
  'bizum',
  'apple_pay',
  'google_pay',
  'pix',
  'klarna',
  'bancontact',
  'blik',
  'eps',
  'amazon_pay'
]);

const extractMultibancoDetails = (paymentIntent: any) => {
  const details = paymentIntent?.next_action?.multibanco_display_details;
  if (!details) return null;
  return {
    entity: details.entity ?? null,
    reference: details.reference ?? null,
    expiresAt: details.expires_at ? new Date(details.expires_at * 1000).toISOString() : null,
    hostedVoucherUrl: details.hosted_voucher_url ?? null
  };
};

export const executePayment = async (data: {
  amount: number;
  currency: string;
  paymentMethod: string;
  storeId: string;
  metadata: any;
  merchantReference: string;
  idempotencyKey?: string;
}) => {
  const store = await prisma.store.findUnique({
    where: { id: data.storeId }
  });

  if (!store || store.status !== 'active') {
    throw new Error('Loja inativa.');
  }

  const normalizedMethod = String(data.paymentMethod ?? '').trim().toLowerCase();
  const routingRules =
    store.routingRules && typeof store.routingRules === 'object' && !Array.isArray(store.routingRules)
      ? (store.routingRules as Record<string, unknown>)
      : {};

  const configuredProvider =
    typeof routingRules[normalizedMethod] === 'string'
      ? String(routingRules[normalizedMethod]).trim()
      : '';

  if (!configuredProvider) {
    throw new Error(`Método "${normalizedMethod}" não está configurado nas routing rules desta loja.`);
  }

  // 1. Prefer a vault owned by the merchant (store-scoped first, then merchant-wide).
  const merchantVaults = await prisma.gatewayVault.findMany({
    where: {
      merchantId: store.merchantId,
      isActive: true,
      OR: [{ storeId: store.id }, { storeId: null }]
    },
    orderBy: { createdAt: 'desc' }
  });

  let gatewayVault =
    merchantVaults.find(
      v => v.storeId === store.id && v.provider.toLowerCase() === configuredProvider.toLowerCase()
    ) ||
    merchantVaults.find(v => v.provider.toLowerCase() === configuredProvider.toLowerCase()) ||
    null;

  // 2. Platform-managed Stripe routing: allow active stores explicitly routed to
  //    `stripe_platform` to use the platform owner's encrypted Stripe vault.
  if (!gatewayVault && configuredProvider.toLowerCase() === 'stripe_platform') {
    gatewayVault = await prisma.gatewayVault.findFirst({
      where: {
        provider: 'stripe_platform',
        isActive: true,
        merchant: { tier: 'TIER_A_PLATFORM', status: 'active' }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  if (!gatewayVault) {
    throw new Error(`Nenhum Gateway ativo configurado para ${normalizedMethod} (${configuredProvider}).`);
  }

  let transaction = await prisma.transaction.findFirst({
    where: {
      merchantId: store.merchantId,
      reference: data.merchantReference
    }
  });

  if (!transaction) {
    transaction = await prisma.transaction.create({
      data: {
        merchantId: store.merchantId,
        storeId: store.id,
        gatewayVaultId: gatewayVault.id,
        reference: data.merchantReference,
        customerEmail:
          typeof data.metadata?.customerEmail === 'string'
            ? data.metadata.customerEmail
            : typeof data.metadata?.email === 'string'
              ? data.metadata.email
              : null,
        customer: typeof data.metadata?.name === 'string' ? data.metadata.name : null,
        amount: minorToMajor(data.amount, data.currency),
        currency: data.currency.toUpperCase(),
        status: 'pending',
        method: normalizedMethod,
        gateway: gatewayVault.provider
      }
    });
  }

  if (gatewayVault.provider.toLowerCase().startsWith('stripe')) {
    if (!STRIPE_SUPPORTED_METHODS.has(normalizedMethod)) {
      throw new Error(`Método "${normalizedMethod}" não suportado pelo provedor Stripe.`);
    }

    const credentials = decryptCredentials(gatewayVault.credentialsCipher);
    const secretKey = String(credentials.secretKey ?? '').trim();

    if (!secretKey) {
      throw new Error('Credenciais Stripe inválidas no gateway vault.');
    }

    const stripeClient = createStripeClient(secretKey);

    if (transaction.providerId) {
      const paymentIntent = await stripeClient.paymentIntents.retrieve(transaction.providerId);
      return {
        transactionId: transaction.id,
        gateway: 'STRIPE',
        checkoutData: {
          clientSecret: paymentIntent.client_secret,
          providerTxId: paymentIntent.id,
          publicKey: credentials.publicKey,
          paymentMethod: normalizedMethod,
          multibancoDetails: extractMultibancoDetails(paymentIntent)
        },
        providerAction: paymentIntent
      };
    }

    const flatMetadata: Record<string, string> = {
      xpay_transaction_id: transaction.id,
      xpay_reference: data.merchantReference,
      xpay_method: normalizedMethod,
      xpay_store_code: store.storeCode
    };

    if (data.metadata && typeof data.metadata === 'object') {
      for (const [k, v] of Object.entries(data.metadata)) {
        if (v !== null && v !== undefined && typeof v !== 'object') {
          flatMetadata[k] = String(v).slice(0, 500);
        }
      }
    }

    const stripePayload: any = {
      amount: Math.round(data.amount),
      currency: data.currency.toLowerCase(),
      metadata: flatMetadata
    };

    const stripeIdempotencyKey =
      data.idempotencyKey || `xpay_pi_${transaction.id}_${normalizedMethod}`;

    const paymentIntent = await stripeClient.paymentIntents.create(stripePayload, {
      idempotencyKey: stripeIdempotencyKey
    });

    await prisma.transaction.update({
      where: { id: transaction.id },
      data: {
        providerId: paymentIntent.id,
        rawResponse: JSON.parse(JSON.stringify(paymentIntent))
      }
    });

    return {
      transactionId: transaction.id,
      gateway: 'STRIPE',
      checkoutData: {
        clientSecret: paymentIntent.client_secret,
        providerTxId: paymentIntent.id,
        publicKey: credentials.publicKey,
        paymentMethod: normalizedMethod,
        multibancoDetails: extractMultibancoDetails(paymentIntent)
      },
      providerAction: paymentIntent
    };
  }

  throw new Error(`Provider ${gatewayVault.provider} ainda não suportado.`);
};
