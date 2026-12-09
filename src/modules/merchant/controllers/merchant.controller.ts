import crypto from 'crypto';
import { Response } from 'express';
import type { Prisma } from '@prisma/client';
import prisma from '../../../core/prisma';
import { AuthRequest } from '../../../middleware/auth.middleware';

const PAYMENT_METHOD_CODES = new Set([
  'card',
  'mb_way',
  'multibanco',
  'bizum',
  'pix',
  'apple_pay',
  'google_pay',
  'bancontact',
  'blik',
  'ideal',
  'eps',
  'klarna',
  'amazon_pay'
]);

const requestedMerchantId = (req: AuthRequest): string | null => {
  const value = (req.params as any)?.merchantId;
  if (!value) return null;
  return Array.isArray(value) ? String(value[0]) : String(value);
};

const authenticatedMerchantId = (req: AuthRequest): string | null =>
  req.user?.id ? String(req.user.id) : null;

const authorizeMerchantPath = (req: AuthRequest, res: Response): string | null => {
  const merchantId = authenticatedMerchantId(req);
  if (!merchantId) {
    res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Merchant não autenticado.' }
    });
    return null;
  }

  const pathMerchantId = requestedMerchantId(req);
  if (pathMerchantId && pathMerchantId !== merchantId) {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Acesso negado a este Merchant.' }
    });
    return null;
  }

  return merchantId;
};

const validOptionalUrl = (value: unknown): string | null => {
  const text = String(value ?? '').trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
};

const storeConfig = (routingRules: unknown): Record<string, unknown> => {
  if (!routingRules || typeof routingRules !== 'object' || Array.isArray(routingRules)) return {};
  const config = (routingRules as Record<string, unknown>)._config;
  return config && typeof config === 'object' && !Array.isArray(config)
    ? config as Record<string, unknown>
    : {};
};

const paymentMethodsFromRouting = (routingRules: unknown): string[] => {
  if (!routingRules || typeof routingRules !== 'object' || Array.isArray(routingRules)) return [];
  const rules = routingRules as Record<string, unknown>;
  return Object.keys(rules).filter(code => PAYMENT_METHOD_CODES.has(code) && typeof rules[code] === 'string');
};

const formatStore = (store: any) => {
  const config = storeConfig(store.routingRules);
  const activeWebhook = Array.isArray(store.webhooks)
    ? store.webhooks.find((webhook: any) => webhook.status === 'active')
    : null;

  return {
    id: store.id,
    merchantId: store.merchantId,
    storeCode: store.storeCode,
    name: store.name,
    domain: store.domain ?? null,
    status: store.status,
    currency: store.currency,
    revenue: Number(store.revenue ?? 0),
    logoUrl: store.logoUrl ?? null,
    theme: store.theme ?? 'light',
    primaryColor: typeof config.primaryColor === 'string' ? config.primaryColor : null,
    successUrl: typeof config.successUrl === 'string' ? config.successUrl : null,
    webhookUrl: activeWebhook?.url ?? null,
    paymentMethods: paymentMethodsFromRouting(store.routingRules),
    routingConfigured: paymentMethodsFromRouting(store.routingRules).length > 0,
    createdAt: store.createdAt?.toISOString?.() ?? store.createdAt
  };
};

const generateStoreCode = async (name: string): Promise<string> => {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'STORE';

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const candidate = `${base}-${suffix}`;
    const exists = await prisma.store.findUnique({ where: { storeCode: candidate }, select: { id: true } });
    if (!exists) return candidate;
  }

  return `${base}-${crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
};

export const getProfile = async (req: AuthRequest, res: Response) => {
  try {
    const merchantId = authorizeMerchantPath(req, res);
    if (!merchantId) return;

    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      include: {
        stores: true,
        wallets: true
      }
    });

    if (!merchant) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Merchant não encontrado.' }
      });
    }

    // S5: the password hash never leaves the server.
    const { passwordHash, ...safeMerchant } = merchant;

    return res.json({ success: true, data: safeMerchant });
  } catch (error) {
    console.error('[MERCHANT_PROFILE_ERROR]', error);
    return res.status(500).json({ success: false, error: { message: 'Erro interno.' } });
  }
};

export const getStores = async (req: AuthRequest, res: Response) => {
  try {
    const merchantId = authorizeMerchantPath(req, res);
    if (!merchantId) return;

    const stores = await prisma.store.findMany({
      where: { merchantId },
      include: {
        webhooks: {
          select: { id: true, url: true, status: true, events: true, createdAt: true }
        }
      },
      orderBy: { createdAt: 'asc' }
    });

    return res.json({ success: true, data: stores.map(formatStore) });
  } catch (error) {
    console.error('[MERCHANT_STORES_ERROR]', error);
    return res.status(500).json({ success: false, error: { message: 'Erro interno.' } });
  }
};

export const createStore = async (req: AuthRequest, res: Response) => {
  try {
    const merchantId = authorizeMerchantPath(req, res);
    if (!merchantId) return;

    const name = String(req.body?.name ?? '').trim();
    if (name.length < 2 || name.length > 120) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_NAME', message: 'Nome da Store inválido.' }
      });
    }

    const currency = String(req.body?.currency ?? 'EUR').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_CURRENCY', message: 'Moeda inválida.' }
      });
    }

    const primaryColor = String(req.body?.primaryColor ?? '').trim();
    if (primaryColor && !/^#[0-9A-Fa-f]{6}$/.test(primaryColor)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_COLOR', message: 'Cor principal inválida.' }
      });
    }

    const successUrlInput = String(req.body?.successUrl ?? '').trim();
    const successUrl = validOptionalUrl(successUrlInput);
    if (successUrlInput && !successUrl) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_SUCCESS_URL', message: 'URL de sucesso inválida.' }
      });
    }

    const webhookUrlInput = String(req.body?.webhookUrl ?? '').trim();
    const webhookUrl = validOptionalUrl(webhookUrlInput);
    if (webhookUrlInput && !webhookUrl) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_WEBHOOK_URL', message: 'URL de webhook inválida.' }
      });
    }

    const domain = String(req.body?.domain ?? '').trim() || null;
    const theme = String(req.body?.theme ?? 'light').toLowerCase() === 'dark' ? 'dark' : 'light';
    const logoUrlInput = String(req.body?.logoUrl ?? '').trim();
    const logoUrl = validOptionalUrl(logoUrlInput);
    if (logoUrlInput && !logoUrl) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_LOGO_URL', message: 'URL de logótipo inválida.' }
      });
    }

    const storeCode = await generateStoreCode(name);
    const config: Record<string, string> = {};
    if (primaryColor) config.primaryColor = primaryColor;
    if (successUrl) config.successUrl = successUrl;

    const created = await prisma.$transaction(async tx => {
      const store = await tx.store.create({
        data: {
          merchantId,
          storeCode,
          name,
          domain,
          status: 'draft',
          currency,
          routingRules: (Object.keys(config).length ? { _config: config } : {}) as Prisma.InputJsonObject,
          logoUrl,
          theme
        }
      });

      let webhookSecret: string | null = null;
      if (webhookUrl) {
        webhookSecret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
        await tx.webhook.create({
          data: {
            storeId: store.id,
            url: webhookUrl,
            events: [
              'payment_intent.succeeded',
              'payment_intent.payment_failed',
              'payment_intent.processing',
              'payment_intent.canceled'
            ],
            status: 'active',
            secret: webhookSecret
          }
        });
      }

      return { store, webhookSecret };
    });

    const fullStore = await prisma.store.findUnique({
      where: { id: created.store.id },
      include: {
        webhooks: {
          select: { id: true, url: true, status: true, events: true, createdAt: true }
        }
      }
    });

    return res.status(201).json({
      success: true,
      data: {
        ...formatStore(fullStore),
        webhookSecret: created.webhookSecret
      },
      message: 'Store criada em draft. Configure routing/gateway e ative-a antes de aceitar pagamentos.'
    });
  } catch (error) {
    console.error('[MERCHANT_STORE_CREATE_ERROR]', error);
    return res.status(500).json({
      success: false,
      error: { code: 'STORE_CREATE_ERROR', message: 'Erro ao criar Store.' }
    });
  }
};

export const getStore = async (req: AuthRequest, res: Response) => {
  try {
    const merchantId = authorizeMerchantPath(req, res);
    if (!merchantId) return;

    const rawId = (req.params as any).id;
    const storeId = Array.isArray(rawId) ? String(rawId[0]) : String(rawId ?? '');

    const store = await prisma.store.findFirst({
      where: { id: storeId, merchantId },
      include: {
        apiKeys: {
          select: {
            id: true,
            name: true,
            scopes: true,
            environment: true,
            lastUsedAt: true,
            createdAt: true
          }
        },
        webhooks: {
          select: {
            id: true,
            url: true,
            events: true,
            status: true,
            successRate: true,
            lastDeliveryAt: true,
            createdAt: true
          }
        },
        gatewayVaults: {
          select: {
            id: true,
            provider: true,
            isActive: true,
            createdAt: true
          }
        }
      }
    });

    if (!store) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Loja não encontrada.' }
      });
    }

    const config = storeConfig(store.routingRules);
    return res.json({
      success: true,
      data: {
        ...formatStore(store),
        checkoutBranding: {
          mode: (store.theme === 'dark' || store.theme === 'system' ? store.theme : 'light') as 'light' | 'dark' | 'system',
          checkoutDisplayName: typeof config.checkoutDisplayName === 'string' ? config.checkoutDisplayName : store.name,
          primaryColor: typeof config.primaryColor === 'string' ? config.primaryColor : '#059669',
          autoReturnSeconds: typeof config.autoReturnSeconds === 'number' ? config.autoReturnSeconds : 5,
          logoUrl: store.logoUrl ?? null
        },
        apiKeys: store.apiKeys,
        webhooks: store.webhooks,
        gatewayVaults: store.gatewayVaults
      }
    });
  } catch (error) {
    console.error('[MERCHANT_STORE_ERROR]', error);
    return res.status(500).json({ success: false, error: { message: 'Erro interno.' } });
  }
};

/*
 * Store configuration update (whitelisted fields, ownership enforced).
 *
 * routingRules drives both payment-method exposure on the checkout and
 * provider routing on the payment engine, e.g.:
 *   { "card": "stripe_platform", "_config": { "primaryColor": "#0F62FE" } }
 * Non-"_config" keys must map a supported method code to an active
 * vault provider of this merchant.
 */
const KNOWN_METHOD_CODES = new Set([
  'card', 'visa', 'mastercard', 'amex', 'pix', 'multibanco', 'mb_way',
  'bizum', 'ideal', 'bancontact', 'blik', 'eps', 'klarna', 'amazon_pay'
]);

export const updateStore = async (req: AuthRequest, res: Response) => {
  try {
    const merchantId = authorizeMerchantPath(req, res);
    if (!merchantId) return;

    const rawId = (req.params as any).id;
    const storeId = Array.isArray(rawId) ? String(rawId[0]) : String(rawId ?? '');

    const existing = await prisma.store.findFirst({
      where: { id: storeId, merchantId },
      select: { id: true, routingRules: true }
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Loja não encontrada.' }
      });
    }

    const data: Record<string, unknown> = {};

    if (req.body?.name !== undefined) {
      const name = String(req.body.name ?? '').trim();
      if (name.length < 2 || name.length > 120) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_NAME', message: 'Nome da Store inválido.' }
        });
      }
      data.name = name;
    }

    if (req.body?.status !== undefined) {
      const status = String(req.body.status ?? '').trim().toLowerCase();
      if (!['draft', 'active', 'paused'].includes(status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_STATUS', message: 'Estado inválido (draft|active|paused).' }
        });
      }
      data.status = status;
    }

    if (req.body?.domain !== undefined) {
      data.domain = String(req.body.domain ?? '').trim() || null;
    }

    if (req.body?.theme !== undefined) {
      data.theme = String(req.body.theme ?? 'light').toLowerCase() === 'dark' ? 'dark' : 'light';
    }

    if (req.body?.logoUrl !== undefined) {
      const logoUrlInput = String(req.body.logoUrl ?? '').trim();
      const logoUrl = validOptionalUrl(logoUrlInput);
      if (logoUrlInput && !logoUrl) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_LOGO_URL', message: 'URL de logótipo inválida.' }
        });
      }
      data.logoUrl = logoUrl;
    }

    if (req.body?.routingRules !== undefined) {
      const input = req.body.routingRules;

      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_ROUTING_RULES', message: 'routingRules deve ser um objeto.' }
        });
      }

      // Method keys must be known codes; every routed provider must be an
      // active vault owned by this merchant.
      const activeProviders = new Set(
        (
          await prisma.gatewayVault.findMany({
            where: { merchantId, isActive: true },
            select: { provider: true }
          })
        ).map(v => v.provider.toLowerCase())
      );

      for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
        if (key === '_config') continue;

        if (!KNOWN_METHOD_CODES.has(key)) {
          return res.status(400).json({
            success: false,
            error: { code: 'UNKNOWN_METHOD', message: `Método desconhecido: ${key}` }
          });
        }

        const provider = String(value ?? '').trim();

        if (!provider || !activeProviders.has(provider.toLowerCase())) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'PROVIDER_NOT_ACTIVE',
              message: `Provedor "${provider}" não está ativo para este merchant (${key}).`
            }
          });
        }
      }

      data.routingRules = input as Prisma.InputJsonObject;
    }

    const updated = await prisma.store.update({
      where: { id: existing.id },
      data,
      select: { id: true, storeCode: true, name: true, status: true, routingRules: true }
    });

    return res.json({ success: true, data: updated });
  } catch (error) {
    console.error('[MERCHANT_STORE_UPDATE_ERROR]', error);
    return res.status(500).json({ success: false, error: { message: 'Erro interno.' } });
  }
};

export const updateCheckoutBranding = async (req: AuthRequest, res: Response) => {
  try {
    const merchantId = authorizeMerchantPath(req, res);
    if (!merchantId) return;

    const rawId = (req.params as any).id;
    const storeId = Array.isArray(rawId) ? String(rawId[0]) : String(rawId ?? '');

    const store = await prisma.store.findFirst({
      where: { id: storeId, merchantId },
      select: { id: true, storeCode: true, name: true, theme: true, logoUrl: true, routingRules: true }
    });

    if (!store) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Loja não encontrada.' }
      });
    }

    const rules: Record<string, unknown> =
      store.routingRules && typeof store.routingRules === 'object' && !Array.isArray(store.routingRules)
        ? { ...(store.routingRules as Record<string, unknown>) }
        : {};

    const existingConfig = storeConfig(rules);
    const body = req.body ?? {};
    const mode = body.mode === 'dark' || body.mode === 'system' ? body.mode : 'light';
    const checkoutDisplayName =
      typeof body.checkoutDisplayName === 'string' && body.checkoutDisplayName.trim()
        ? body.checkoutDisplayName.trim()
        : store.name;
    const primaryColor =
      typeof body.primaryColor === 'string' && /^#[0-9A-Fa-f]{6}$/.test(body.primaryColor.trim())
        ? body.primaryColor.trim()
        : (typeof existingConfig.primaryColor === 'string' ? existingConfig.primaryColor : '#059669');
    const autoReturnSeconds =
      Number.isFinite(Number(body.autoReturnSeconds)) ? Math.max(0, Math.min(60, Number(body.autoReturnSeconds))) : 5;
    const logoUrl = body.logoUrl === null ? null : validOptionalUrl(body.logoUrl) ?? store.logoUrl;

    const nextConfig = {
      ...existingConfig,
      checkoutDisplayName,
      primaryColor,
      autoReturnSeconds
    };

    rules._config = nextConfig;

    await prisma.store.update({
      where: { id: store.id },
      data: {
        theme: mode,
        logoUrl,
        routingRules: rules as Prisma.InputJsonObject
      }
    });

    return res.json({
      success: true,
      data: {
        storeId: store.id,
        storeCode: store.storeCode,
        checkoutBranding: {
          mode,
          checkoutDisplayName,
          primaryColor,
          autoReturnSeconds,
          logoUrl
        }
      }
    });
  } catch (error) {
    console.error('[MERCHANT_CHECKOUT_BRANDING_ERROR]', error);
    return res.status(500).json({ success: false, error: { message: 'Erro interno.' } });
  }
};
