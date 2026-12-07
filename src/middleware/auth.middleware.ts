import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../core/env';
import prisma from '../core/prisma';

export interface AuthRequest extends Request {
  user?: any;
  merchantId?: string;
}

const JWT_SECRET = env.jwtSecret;

export const resolveMerchantRole = (tier?: string | null): 'ADMIN' | 'MERCHANT' =>
  tier === 'TIER_A_PLATFORM' ? 'ADMIN' : 'MERCHANT';

export const authMiddleware = (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'Token não fornecido ou formato inválido' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as any;
    (req as any).user = decoded;
    (req as any).merchantId = decoded?.id;
    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Token inválido ou expirado' });
  }
};

export const requireAdmin = async (req: Request, res: Response, next: NextFunction) => {
  const merchantId = (req as AuthRequest).merchantId || (req as AuthRequest).user?.id;

  if (!merchantId) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Autenticação obrigatória.' }
    });
  }

  try {
    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { id: true, email: true, tier: true, status: true }
    });

    if (!merchant || merchant.status !== 'active' || resolveMerchantRole(merchant.tier) !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Acesso restrito a administradores da plataforma.' }
      });
    }

    (req as AuthRequest).user = {
      ...(req as AuthRequest).user,
      id: merchant.id,
      email: merchant.email,
      tier: merchant.tier,
      role: 'ADMIN'
    };

    next();
  } catch {
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Erro ao verificar permissões de administrador.' }
    });
  }
};
