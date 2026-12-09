import { Router } from 'express';
import * as ctrl from '../controllers/payout-requests.controller';

const router = Router();

router.get('/funding-options', ctrl.getFundingOptions);
router.get('/', ctrl.listPayoutRequests);
router.post('/', ctrl.createPayoutRequest);
router.delete('/:id', ctrl.cancelPayoutRequest);
router.post('/:id/request-manager', ctrl.requestManagerApproval);

export default router;
