import { Router } from 'express';

import * as ctrl from '../controllers/developer.controller';
import * as secretCtrl from '../controllers/developer-secrets.controller';
import prisma from '../../../core/prisma';
import { AuthRequest } from '../../../middleware/auth.middleware';

const router = Router();

router.get('/developer/stores/:storeId/elements-config', async (req: AuthRequest, res) => {
  const merchantId = req.user?.id ? String(req.user.id) : null;
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const storeId = String(req.params.storeId ?? '');
  const store = await prisma.store.findFirst({
    where: { id: storeId, merchantId },
    select: { id: true, storeCode: true, name: true, status: true }
  });
  if (!store) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store não encontrada.' } });
  }

  const publishableKey = (process.env.STRIPE_PUBLIC_KEY ?? '').trim();
  return res.json({
    success: true,
    data: {
      storeId: store.id,
      storeCode: store.storeCode,
      storeName: store.name,
      available: Boolean(publishableKey) && store.status === 'active',
      mode: 'STRIPE_ELEMENTS_COMPAT',
      environment: publishableKey.startsWith('pk_live_') ? 'live' : 'test',
      publishableKey: publishableKey || undefined,
      relayBaseUrl: 'https://api.xpay.expert/api/stripe/v1'
    }
  });
});

router.get('/api-keys', ctrl.getApiKeys);
router.post('/api-keys', ctrl.createApiKey);
router.post('/api-keys/:id/reveal', secretCtrl.revealApiKey);
router.post('/api-keys/:id/rotate', secretCtrl.rotateApiKey);
router.delete('/api-keys/:id', ctrl.deleteApiKey);

router.get('/webhooks', ctrl.getWebhooks);
router.post('/webhooks', ctrl.createWebhook);
router.post('/webhooks/:id/reveal', secretCtrl.revealWebhookSecret);
router.post('/webhooks/:id/rotate-secret', secretCtrl.rotateWebhookSecret);
router.put('/webhooks/:id', ctrl.updateWebhook);
router.patch('/webhooks/:id', ctrl.updateWebhook);
router.delete('/webhooks/:id', ctrl.deleteWebhook);

export default router;
