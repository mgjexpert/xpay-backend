import { Router } from 'express';
import * as directController from '../controllers/direct.controller';

const router = Router();

// ==========================================
// ROTA SERVER-TO-SERVER (S2S)
// ==========================================
router.post('/charge', directController.processDirectCharge);

// Merchant S2S read-only reconciliation. Scoped to the Store resolved by the API key.
router.get('/transactions/:id', directController.getDirectTransactionStatus);

// ==========================================
// ROTA INBOUND DE PROVEDORES (Webhooks globais)
// ==========================================
// The Stripe webhook is mounted in core/app.ts with express.raw()
// so the handler receives the raw body required for signature
// verification: POST /api/v1/payments/webhooks/stripe

export default router;
