import { Router } from 'express';
import * as ctrl from '../controllers/stripe-compat.controller';

const router = Router();

router.post('/payment_intents', ctrl.createPaymentIntent);
router.get('/payment_intents/:id', ctrl.retrievePaymentIntent);
router.post('/payment_intents/:id', ctrl.updatePaymentIntent);
router.post('/payment_intents/:id/cancel', ctrl.cancelPaymentIntent);
router.post('/payment_intents/:id/capture', ctrl.capturePaymentIntent);
router.post('/refunds', ctrl.createRefund);

export default router;
