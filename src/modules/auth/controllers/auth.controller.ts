import { Request, Response } from 'express';
import prisma from '../../../core/prisma';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../../../core/env';
import { resolveMerchantRole } from '../../../middleware/auth.middleware';

const JWT_SECRET = env.jwtSecret;
const TOKEN_TTL = '24h';
interface AuthRequest extends Request { user?: any; }

const serializeMerchant = (merchant: {
  id: string;
  name: string;
  email: string;
  tier?: string | null;
  status?: string | null;
  kycStatus?: string | null;
  mustChangePassword?: boolean | null;
}) => ({
  id: merchant.id,
  name: merchant.name,
  email: merchant.email,
  role: resolveMerchantRole(merchant.tier),
  tier: merchant.tier ?? 'TIER_C_STANDARD',
  status: merchant.status ?? 'active',
  kycStatus: merchant.kycStatus ?? 'not_submitted',
  mustChangePassword: Boolean(merchant.mustChangePassword)
});

export const login = async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body;
    const merchant = await prisma.merchant.findUnique({ where: { email } });

    if (!merchant || !(await bcrypt.compare(password, merchant.passwordHash))) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Credenciais inválidas' } });
    }

    const role = resolveMerchantRole(merchant.tier);
    const token = jwt.sign({ id: merchant.id, role }, JWT_SECRET, { expiresIn: TOKEN_TTL });

    res.status(200).json({ 
      success: true, 
      data: {
        token,
        merchant: serializeMerchant(merchant)
      } 
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: error.message } });
  }
};

/*
 * Session renewal.
 *
 * v3.1 issues a single 24h JWT. The dashboard keeps the current
 * token as the "refresh token" (see frontend xpApi.ts), so refresh
 * validates that JWT and re-issues a fresh one.
 */
export const refresh = async (req: Request, res: Response) => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken || typeof refreshToken !== 'string') {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Refresh token não fornecido.' } });
    }

    let decoded: any;

    try {
      decoded = jwt.verify(refreshToken, JWT_SECRET);
    } catch {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Refresh token inválido ou expirado.' } });
    }

    const merchant = await prisma.merchant.findUnique({ where: { id: decoded.id } });

    if (!merchant) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Comerciante não encontrado.' } });
    }

    const role = resolveMerchantRole(merchant.tier);
    const token = jwt.sign({ id: merchant.id, role }, JWT_SECRET, { expiresIn: TOKEN_TTL });

    res.status(200).json({
      success: true,
      data: {
        token,
        merchant: serializeMerchant(merchant)
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: error.message } });
  }
};

export const register = async (req: Request, res: Response) => {
  try {
    const { email, password, name, companyName } = req.body;
    if (!email || !password || !name) return res.status(400).json({ success: false, error: { code: 'BAD_REQUEST', message: 'Faltam dados obrigatórios.' } });

    const existingMerchant = await prisma.merchant.findUnique({ where: { email } });
    if (existingMerchant) return res.status(400).json({ success: false, error: { code: 'CONFLICT', message: 'Este email já está registado.' } });

    const passwordHash = await bcrypt.hash(password, 10);
    const merchant = await prisma.$transaction(async (tx) => {
      const newMerchant = await tx.merchant.create({
        data: { email, name, company: companyName || '', passwordHash, status: 'active' }
      });
      await tx.wallet.create({
        data: { merchantId: newMerchant.id, currency: 'EUR', label: 'Conta Principal (EUR)', type: 'fiat' }
      });
      return newMerchant;
    });

    const role = resolveMerchantRole(merchant.tier);
    const token = jwt.sign({ id: merchant.id, role }, JWT_SECRET, { expiresIn: TOKEN_TTL });
    
    res.status(201).json({ 
      success: true, 
      data: {
        token,
        merchant: serializeMerchant(merchant)
      } 
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: error.message } });
  }
};

export const me = async (req: AuthRequest, res: Response) => {
  try {
    const merchant = await prisma.merchant.findUnique({ where: { id: req.user.id } });
    if (!merchant) return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Comerciante não encontrado.' } });
    
    res.status(200).json({ 
      success: true, 
      data: {
        merchant: serializeMerchant(merchant)
      } 
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: error.message } });
  }
};

export const changePassword = async (req: AuthRequest, res: Response) => {
  try {
    const merchantId = req.user?.id;
    if (!merchantId) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
    }

    const currentPassword = String(req.body?.currentPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '');

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_REQUEST', message: 'Palavra-passe atual e nova palavra-passe são obrigatórias.' }
      });
    }

    if (newPassword.length < 10 || newPassword.length > 128) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_PASSWORD', message: 'A nova palavra-passe deve ter entre 10 e 128 caracteres.' }
      });
    }

    if (currentPassword === newPassword) {
      return res.status(400).json({
        success: false,
        error: { code: 'SAME_PASSWORD', message: 'A nova palavra-passe deve ser diferente da atual.' }
      });
    }

    const merchant = await prisma.merchant.findUnique({ where: { id: merchantId } });
    if (!merchant || !(await bcrypt.compare(currentPassword, merchant.passwordHash))) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_CURRENT_PASSWORD', message: 'Palavra-passe atual incorreta.' }
      });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    const updated = await prisma.merchant.update({
      where: { id: merchant.id },
      data: { passwordHash, mustChangePassword: false }
    });

    const role = resolveMerchantRole(updated.tier);
    const token = jwt.sign({ id: updated.id, role }, JWT_SECRET, { expiresIn: TOKEN_TTL });

    return res.status(200).json({
      success: true,
      data: {
        token,
        merchant: serializeMerchant(updated),
        message: 'Palavra-passe atualizada com sucesso.'
      }
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: error.message } });
  }
};

export const logout = (req: Request, res: Response) => res.status(200).json({ success: true, data: { message: 'Sessão terminada.' } });
