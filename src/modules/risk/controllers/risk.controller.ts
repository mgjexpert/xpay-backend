import { Response } from 'express';
import prisma from '../../../core/prisma';
import { AuthRequest } from '../../../middleware/auth.middleware';

export const getProfile = async (req: AuthRequest, res: Response) => {
  const merchantId = req.user?.id;
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Merchant não autenticado.' } });
  }

  try {
    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { riskScore: true, kycStatus: true, status: true, tier: true }
    });

    const score = merchant?.riskScore ?? 0;
    const trustStatus = score >= 70 ? 'high_risk' : score >= 35 ? 'review' : 'standard';

    return res.json({
      success: true,
      data: {
        score,
        reservePct: score >= 70 ? 25 : score >= 35 ? 15 : 10,
        chargebackRate: 0,
        trustStatus,
        kycStatus: merchant?.kycStatus ?? 'not_submitted',
        alerts: []
      }
    });
  } catch {
    return res.status(500).json({ success: false, error: { code: 'RISK_PROFILE_ERROR', message: 'Erro ao carregar perfil de risco.' } });
  }
};

export const getKycStatus = async (req: AuthRequest, res: Response) => {
  const merchantId = req.user?.id;
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Merchant não autenticado.' } });
  }

  try {
    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: { kycStatus: true, status: true }
    });

    return res.json({
      success: true,
      data: {
        status: merchant?.kycStatus ?? 'not_submitted',
        accountStatus: merchant?.status ?? 'pending',
        steps: []
      }
    });
  } catch {
    return res.status(500).json({ success: false, error: { code: 'KYC_STATUS_ERROR', message: 'Erro ao carregar estado KYC.' } });
  }
};
