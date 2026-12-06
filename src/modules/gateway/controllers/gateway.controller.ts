import { Response } from 'express';
import prisma from '../../../core/prisma';
import { AuthRequest } from '../../../middleware/auth.middleware';
import {
  encryptCredentials,
  redactVault,
  VaultCredentials
} from '../../../core/utils/vault-crypto';

const notFound = (res: Response) =>
  res.status(404).json({
    success: false,
    error: { message: 'Gateway não encontrado.' }
  });

/**
 * Ownership-scoped fetch: a vault can only ever be addressed by a
 * merchant that owns it (S4 remediation — no cross-tenant access).
 */
async function findOwnedVault(id: string, merchantId: string) {
  return prisma.gatewayVault.findFirst({
    where: { id, merchantId }
  });
}

export const listGateways = async (req: AuthRequest, res: Response) => {
  const gateways = await prisma.gatewayVault.findMany({
    where: { merchantId: req.user.id },
    orderBy: { createdAt: 'desc' }
  });

  // Credentials are never serialized to API consumers (S3 remediation).
  res.json({ success: true, data: gateways.map(redactVault) });
};

export const getGateway = async (req: AuthRequest, res: Response) => {
  const gateway = await findOwnedVault(String(req.params.id), req.user.id);

  if (!gateway) return notFound(res);

  res.json({ success: true, data: redactVault(gateway) });
};

export const createGateway = async (req: AuthRequest, res: Response) => {
  const { storeId, provider, credentials, isActive } = req.body as {
    storeId?: string;
    provider?: string;
    credentials?: VaultCredentials;
    isActive?: boolean;
  };

  if (!provider || typeof provider !== 'string') {
    return res.status(400).json({
      success: false,
      error: { message: 'Parâmetro "provider" é obrigatório.' }
    });
  }

  if (!credentials || typeof credentials !== 'object') {
    return res.status(400).json({
      success: false,
      error: { message: 'Parâmetro "credentials" é obrigatório.' }
    });
  }

  // A vault may only attach to a store owned by the same merchant.
  let ownedStoreId: string | null = null;

  if (storeId) {
    const store = await prisma.store.findFirst({
      where: { id: String(storeId), merchantId: req.user.id },
      select: { id: true }
    });

    if (!store) {
      return res.status(404).json({
        success: false,
        error: { message: 'Store não encontrada para este merchant.' }
      });
    }

    ownedStoreId = store.id;
  }

  const gateway = await prisma.gatewayVault.create({
    data: {
      merchantId: req.user.id,
      storeId: ownedStoreId,
      provider: provider.trim(),
      credentialsCipher: encryptCredentials(credentials), // S3: encrypted at rest
      isActive: isActive ?? true
    }
  });

  res.status(201).json({ success: true, data: redactVault(gateway) });
};

export const updateGateway = async (req: AuthRequest, res: Response) => {
  const existing = await findOwnedVault(String(req.params.id), req.user.id);

  if (!existing) return notFound(res);

  const { storeId, provider, credentials, isActive } = req.body as {
    storeId?: string;
    provider?: string;
    credentials?: VaultCredentials;
    isActive?: boolean;
  };

  // Field whitelist — never write req.body directly (S4 mass-assignment fix).
  const data: Record<string, unknown> = {};

  if (typeof isActive === 'boolean') data.isActive = isActive;

  if (typeof provider === 'string' && provider.trim()) {
    data.provider = provider.trim();
  }

  if (credentials && typeof credentials === 'object') {
    data.credentialsCipher = encryptCredentials(credentials);
  }

  if (storeId !== undefined) {
    if (storeId === null) {
      data.storeId = null;
    } else {
      const store = await prisma.store.findFirst({
        where: { id: String(storeId), merchantId: req.user.id },
        select: { id: true }
      });

      if (!store) {
        return res.status(404).json({
          success: false,
          error: { message: 'Store não encontrada para este merchant.' }
        });
      }

      data.storeId = store.id;
    }
  }

  const gateway = await prisma.gatewayVault.update({
    where: { id: existing.id },
    data
  });

  res.json({ success: true, data: redactVault(gateway) });
};

export const deleteGateway = async (req: AuthRequest, res: Response) => {
  // Ownership verified BEFORE delete (S4 IDOR fix).
  const existing = await findOwnedVault(String(req.params.id), req.user.id);

  if (!existing) return notFound(res);

  await prisma.gatewayVault.delete({ where: { id: existing.id } });

  res.json({ success: true });
};
