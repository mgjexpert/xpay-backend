# XPAY Master — MBWAY.PRO Platform Merchant Integration

Status: integration contract and implementation requirements. Do not create production keys or change Store configuration until Store ownership and configuration are verified by an XPAY administrator.

## 1. Platform merchant identity
MBWAY.PRO is represented in XPAY as one platform merchant/customer. It owns or is authorized to access exactly these internal SIBS Stores:

| MBWAY.PRO tier | XPAY Store ID |
|---|---|
| SIBS_D0_LIMITED | af60db26-8906-499d-a4a8-34f58a91464e |
| SIBS_D0_UNLIMITED | 584551c4-2e11-4a8a-a8f3-d3ebe0e6a6e8 |
| SIBS_D3_UNLIMITED | 6cb3b412-058f-452a-9c4a-24174b4bf005 |

Each Store has one dedicated XPAY API key. These are platform secrets held only by MBWAY.PRO backend secret configuration. They are not merchant credentials.

## 2. Credential hierarchy
1. XPAY Store key: one per internal Store, held only by MBWAY.PRO backend.
2. MBWAY.PRO account key: one per merchant license instance, issued once and stored hash-only in MBWAY.PRO.
3. MBWAY.PRO resolves the account key, verifies its license and selects the XPAY Store key internally.
4. A merchant with A+A+B receives three distinct MBWAY.PRO keys. Revoking one does not affect the others.

The MBWAY.PRO key is not an XPAY key and must not authorize other license instances.

## 3. Existing XPAY implementation observations
Current code already has Store-bound API keys in Prisma (storeId, keyHash, keyPrefix, scopes, environment), SHA-256 hashing and one-time plaintext display, a direct payment controller resolving key to Store, Store-level routing rules, transaction creation, finance release forecasts and payout-request primitives.

Gaps:
- Existing key creation is merchant-dashboard-oriented and derives ownership from authenticated user; it is not a restricted platform provisioning API.
- ApiKey currently lacks explicit revoked/status and expiry fields; delete is used for revocation. Add status/revoked metadata and audit history.
- Resolver must enforce key status, expiry, environment, scopes and rate limits.
- Existing payout request/movement records are not immutable payout batches with destination snapshots and manual execution evidence.
- Payment service currently executes Stripe only; method availability must be verified per Store before being advertised.
- Do not treat XPAY merchant API keys as MBWAY.PRO merchant account keys.

## 4. Required platform API surface
Implement a separate platform integration namespace protected by a platform service identity and explicit scopes. Do not reuse merchant dashboard endpoints.

Suggested endpoints:
- POST /api/platform/v1/license-purchase-sessions — create license acquisition checkout using an explicitly configured purchase-processing Store/account.
- GET /api/platform/v1/license-purchase-sessions/:id — retrieve authoritative session/payment status.
- GET /api/platform/v1/stores/:storeCode/capabilities — safe capability lookup for configured tier Stores.
- POST /api/platform/v1/webhook-deliveries/test — admin-only connectivity test with no money movement.

The purchase-processing Store must be separately designated. Do not assume the three merchant processing Stores should collect MBWAY.PRO license fees.

For future merchant processing proxy, XPAY enforces Store, method, currency, limits, idempotency and metadata. Responses include stable XPAY transaction ID, status, next-action data and correlation reference. Provider IDs/credentials are never exposed to merchant clients.

## 5. Event contract
Webhook envelope:
- id: globally unique event ID
- type: payment.succeeded | payment.failed | payment.pending | payment.refunded
- created_at: ISO timestamp
- livemode/environment
- data.payment_id
- data.checkout_session_id
- data.merchant_reference (MBWAY order reference)
- data.amount_minor
- data.currency
- data.status
- data.store_id (internal; consumed only by MBWAY backend)
- data.metadata with immutable mbway_order_id and correlation values

Authenticate using HMAC SHA-256 over exact raw body with timestamped signature, or asymmetric signing. Enforce replay window. Persist unique event ID before responding. Verify status server-to-server where required. Duplicate delivery returns success without repeating side effects.

## 6. Store key provisioning checklist
For each Store:
1. Verify it belongs to the MBWAY.PRO platform merchant.
2. Verify it is active and configured for the intended tier.
3. Create one live API key with minimum scopes.
4. Store it in MBWAY.PRO backend secret manager under the tier-specific environment variable.
5. Never put the key in frontend env or Git.
6. Run non-financial authentication/capability checks.
7. Run payment tests only in an authorized test environment; no unapproved live charge.
8. Record key ID/prefix, Store ID and rotation date in restricted operations documentation, never raw key.

Recommended environment names:
- XPAY_PLATFORM_API_BASE_URL
- XPAY_STORE_KEY_SIBS_D0_LIMITED
- XPAY_STORE_KEY_SIBS_D0_UNLIMITED
- XPAY_STORE_KEY_SIBS_D3_UNLIMITED
- XPAY_PLATFORM_WEBHOOK_SECRET

## 7. Payout data responsibilities
XPAY is source for transactions, settlement events and financial movements. MBWAY.PRO owns merchant-facing beneficiary instructions and the operational manual batch workflow unless formally reassigned.

If XPAY supplies release data, include stable source movement IDs, currency, gross, fee, net, estimated/confirmed availability, reversal/dispute flags and settlement reference. Do not infer settled funds from transaction success alone.

Manual payout batch is an MBWAY.PRO admin workflow. It does not call an XPAY payout API and must not imply a transfer occurred until an operator records it.

## 8. Required tests
- Store A key cannot access Store B.
- Revoked/expired key is rejected.
- Missing scope is rejected.
- MBWAY account key cannot be used directly against XPAY.
- MBWAY backend chooses Store from license mapping, never request body.
- Event signature, replay and deduplication verified.
- Repeated payment event cannot duplicate order activation.
- Merchant DTO omits XPAY Store ID and provider metadata.
- Batch membership cannot include one release twice.
