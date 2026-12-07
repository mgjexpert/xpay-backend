import { Router } from 'express';
import { requireAdmin } from '../../../middleware/auth.middleware';
import * as ctrl from '../controllers/admin.controller';

const router = Router();
const admin = Router();

admin.use(requireAdmin);

// Platform overview & KPIs
admin.get('/overview', ctrl.getOverview);
admin.get('/revenue', ctrl.getRevenue);
admin.get('/health', ctrl.getHealth);

// Merchants & stores management
admin.get('/merchants', ctrl.getMerchants);
admin.get('/merchants/:id', ctrl.getMerchantById);
admin.patch('/merchants/:id', ctrl.updateMerchant);
admin.post('/merchants/:id/status', ctrl.updateMerchantStatus);
admin.patch('/stores/:id', ctrl.updateStore);

// KYC reviews
admin.get('/kyc', ctrl.getKycReviews);
admin.post('/kyc/:id/approved', ctrl.approveKyc);
admin.post('/kyc/:id/rejected', ctrl.rejectKyc);

// Global transactions
admin.get('/transactions', ctrl.getTransactions);

// Global wallets & manual settlements
admin.get('/wallets', ctrl.getWallets);
admin.get('/treasury/overview', ctrl.getTreasuryOverview);
admin.get('/settlements', ctrl.getSettlements);
admin.post('/settlements/release', ctrl.releaseSettlements);

// Platform gateway configurations (redacted)
admin.get('/gateways', ctrl.getGateways);

// API key generation (admin helper)
admin.post('/keys/generate', ctrl.generateApiKey);

router.use('/admin', admin);

export default router;
