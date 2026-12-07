# XPAY Mission 002 — Backend, Payments & Security Audit

**Audit Date**: 2026-12-07
**Repository**: `xpay-backend` (`feat/mission-002-backend-audit`)
**Production Host**: `https://api.xpay.expert` (VPS `100.85.113.101`, Docker `xpay-api` behind `gwd-caddy`)
**Database**: Supabase PostgreSQL (IPv4 pooler `6543` runtime, `5432` direct migrations)

---

## 1. Live Provider Discovery (Stripe Live Read-Only Verification)

Queried via read-only `GET /v1/account` and `GET /v1/payment_method_configurations` using the live key configured on the VPS (zero live charges performed):

- **Stripe Account ID**: `acct_1UDg5OGcYxJvCq19`
- **Country**: `GB` · **Default Currency**: `GBP`
- **Status**: `charges_enabled: true`, `payouts_enabled: true`, `details_submitted: true`
- **Default Payment Method Configuration**: `pmc_1UDg5vGcYxJvCq19gzNexRRy` (`active: true`)

| Payment Method | Stripe Capability | Default PMC Available | Display Pref | Supported Currency | Status in XPay Backend |
|---|---|---|---|---|---|
| **Card** (Visa / Mastercard / Amex) | `card_payments: active` | `true` | `on` | Multi-currency (EUR, GBP, USD, …) | `WORKING` |
| **Multibanco** | `multibanco_payments: active` | `true` | `on` | `EUR` | `WORKING` (Stripe PI + `multibanco_display_details` extraction) |
| **MB WAY** | `mb_way_payments: active` | `true` | `on` | `EUR` | `WORKING` (Stripe PI + Elements) |
| **Bizum** | `bizum_payments: active` | `true` | `on` | `EUR` | `WORKING` (Stripe PI + Elements) |
| **Apple Pay** | Active via Card | `true` | `on` | Multi-currency | `WORKING` (domain verification required per checkout domain) |
| **Google Pay** | Active via Card | `true` | `on` | Multi-currency | `WORKING` |
| **PIX** | `pix_payments: active` | N/A | N/A | `BRL` | `WORKING` |
| **Klarna** | `klarna_payments: active` | `true` | `on` | EUR / GBP | `WORKING` |
| **SEPA Direct Debit** | Inactive | `false` | `off` | `EUR` | `REQUIRES HUMAN INPUT` (disabled on Stripe account) |

### External Blockers Identified
1. **`STRIPE_WEBHOOK_SECRET` not yet configured in VPS `.env`**: The Stripe webhook endpoint `https://api.xpay.expert/api/v1/payments/webhooks/stripe` is live and strictly verifies signatures (rejecting unsigned/forged requests with HTTP 400). A human operator must register this webhook URL in the Stripe Live Dashboard for `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.processing`, and `payment_intent.canceled`, then add `STRIPE_WEBHOOK_SECRET=whsec_...` to `/opt/xpay/backend/.env` and restart `xpay-api`.
2. **Apple Pay Domain Verification**: Requires registering `checkout.xpay.expert` in Stripe Live Dashboard → Payment Method Domains.

---

## 2. Complete Module & Endpoint Audit Matrix

Classification legend: `WORKING` | `PARTIALLY WORKING` | `BROKEN` | `MISSING` | `INSECURE` | `DUPLICATED` | `DEPRECATED` | `REQUIRES HUMAN INPUT`

| Module | Endpoint | Auth / Isolation | Status | Audit Notes & Remediations |
|---|---|---|---|---|
| **Health** | `GET /api/health` | Public | `WORKING` | Live DB ping (`SELECT 1`), latency, uptime. |
| **Auth** | `POST /api/v1/auth/login` | Public + Rate Limited | `WORKING` | Returns JWT with `role` (`ADMIN`\|`MERCHANT`), `tier`, `status`, `kycStatus`, `mustChangePassword`. |
| **Auth** | `POST /api/v1/auth/register` | Public + Rate Limited | `WORKING` | Creates merchant + EUR wallet in DB transaction. |
| **Auth** | `POST /api/v1/auth/refresh` | JWT body | `WORKING` | Verifies existing token, re-issues 24h JWT with live DB role. |
| **Auth** | `GET /api/v1/auth/me` | JWT (`authMiddleware`) | `WORKING` | Returns merchant identity including `role` & `mustChangePassword`. |
| **Auth** | `POST /api/v1/auth/change-password` | JWT + Rate Limited | `WORKING` | **Added in Mission 002**: validates current password, enforces >= 10 chars, clears `mustChangePassword`. |
| **Auth** | `POST /api/v1/auth/forgot`, `/reset` | Public + Rate Limited | `WORKING` | Resend email (`xpay.expert`), 30m signed JWT with password hash fingerprint. |
| **Auth** | `POST /api/v1/auth/logout` | Public | `WORKING` | Stateless acknowledgment. |
| **Checkout** | `POST /api/v1/checkout/session` | API Key + Rate Limited | `WORKING` | **Hardened**: validates store `active`, integer minor amount >= 50, ISO currency, `Idempotency-Key`, returns only enabled `paymentMethods`. |
| **Checkout** | `GET /api/v1/checkout/session/:sessionId` | Public + Rate Limited | `WORKING` | Returns public session state, auto-detects `expired`, exposes only methods in `store.routingRules`. |
| **Checkout** | `POST /api/v1/checkout/initiate` | Public + Rate Limited | `WORKING` | **Hardened**: enforces `paymentMethod` is enabled in `store.routingRules` (`METHOD_NOT_ENABLED` otherwise), blocks expired/paid sessions, passes Stripe idempotency key. |
| **Payments** | `POST /api/v1/payments/charge` | API Key + Rate Limited | `WORKING` | S2S direct charge scoped to API-key Store. |
| **Payments** | `GET /api/v1/payments/transactions/:id` | API Key + Rate Limited | `WORKING` | Read-only reconciliation scoped to API-key Store. |
| **Payments** | `POST /api/v1/payments/webhooks/stripe` | Stripe HMAC Signature | `REQUIRES HUMAN INPUT` | Code is `WORKING` (atomic claim, idempotent ledger credit, raw body before `express.json()`, rejects missing/invalid sigs with 400); awaits `STRIPE_WEBHOOK_SECRET` in VPS `.env`. |
| **Admin** | `GET /api/v1/admin/overview`, `/revenue`, `/health` | JWT + `requireAdmin` | `WORKING` | Live DB admin check (`TIER_A_PLATFORM` + `active`); returns 403 for non-admins. |
| **Admin** | `GET/PATCH /api/v1/admin/merchants`, `/:id`, `/:id/status` | JWT + `requireAdmin` | `WORKING` | Full merchant inspection & whitelisted updates (`status`, `role`, `tier`, `kycStatus`, `riskScore`). |
| **Admin** | `PATCH /api/v1/admin/stores/:id` | JWT + `requireAdmin` | `WORKING` | Whitelisted store status/currency/routingRules updates. |
| **Admin** | `GET /api/v1/admin/kyc`, `POST /admin/kyc/:id/approved\|rejected` | JWT + `requireAdmin` | `WORKING` | Real DB KYC status updates. |
| **Admin** | `GET /api/v1/admin/transactions` | JWT + `requireAdmin` | `WORKING` | Paginated global transactions with multi-field filters. |
| **Admin** | `GET /api/v1/admin/wallets`, `/treasury/overview`, `/settlements`, `POST /settlements/release` | JWT + `requireAdmin` | `WORKING` | Atomic manual settlement release (`pendente` -> `disponivel` + `wallet.available` increment). |
| **Admin** | `GET /api/v1/admin/gateways` | JWT + `requireAdmin` | `WORKING` | Always redacted via `redactVault()` + `keyMode`; zero secret leakage. |
| **Admin** | `POST /api/v1/admin/keys/generate` | JWT + `requireAdmin` | `WORKING` | Generates SHA-256 hashed API key for specified store. |
| **Merchant** | `GET /api/v1/merchant/profile`, `/stores`, `POST/GET/PUT /stores/:id` | JWT + Ownership Check | `WORKING` | `authorizeMerchantPath` prevents cross-merchant IDOR; `passwordHash` stripped. |
| **Merchant** | `GET/POST /api/v1/merchant/:merchantId/stores` | JWT + Ownership Check | `DUPLICATED` | Backward-compatible alias; enforces `pathMerchantId === jwtMerchantId` (403 on mismatch). |
| **Gateway** | `GET/POST/PATCH/DELETE /api/v1/gateway-vault` | JWT + Ownership Check | `WORKING` | AES-256-GCM encrypted at rest, redacted on read, strict ownership & field whitelist. |
| **Transactions** | `GET /api/v1/transactions`, `/stats`, `/:id` | JWT + Ownership Check | `WORKING` | Strictly filtered by `merchantId`. |
| **Wallets** | `GET /api/v1/wallets`, `/movements`, `/payouts`, `/deposits`, `/treasury/overview` | JWT + Ownership Check | `WORKING` | Strictly filtered by `merchantId`. |
| **Finance** | `GET /api/v1/finance/*`, `GET /api/v1/payout-statements/*` | JWT + Ownership Check | `PARTIALLY WORKING` | Scoped by `merchantId`; `finance-releases-v2` references extended SQL columns (`manual_estimated_release_on`, etc.) not present in base `0_init` schema (graceful error handling). |
| **Analytics** | `GET /api/v1/analytics/overview` | JWT + Ownership Check | `WORKING` | Real merchant-scoped aggregations. |
| **Risk** | `GET /api/v1/risk/profile`, `/kyc/status` | JWT + Ownership Check | `WORKING` | **Fixed in Mission 002**: now queries live `merchant.riskScore` and `merchant.kycStatus` from Prisma. |
| **Developer** | `GET/POST/DELETE /api/v1/api-keys`, `/webhooks`, `/reveal`, `/rotate` | JWT + Store Ownership | `WORKING` | All keys/webhooks scoped strictly to stores owned by authenticated `merchantId`. |
| **Commerce** | `GET /api/v1/products`, `POST/DELETE /products`, `GET /customers` | JWT + Ownership Check | `WORKING` | Strictly scoped by `merchantId`. |
| **Commerce** | `GET /api/v1/transactions`, `GET /api/v1/stores` | JWT + Ownership Check | `DUPLICATED` | Backward-compatible aliases of `/transactions` and `/merchant/stores`. |
| **Commerce** | `GET /api/v1/payment-links`, `/invoices`, `/subscriptions` | JWT | `PARTIALLY WORKING` | Returns `[]` (placeholder endpoints for future roadmap). |
| **AI (XpIA)** | `GET /api/v1/ai/status`, `POST /api/v1/ai/chat` | Public + Rate Limited | `PARTIALLY WORKING` | Operational code; requires `OPENROUTER_API_KEY` + `OPENROUTER_MODEL` in `.env` (`REQUIRES HUMAN INPUT`). |

---

## 3. Security Remediations Applied in Mission 002

1. **Rate Limiting Middleware** (`src/middleware/rate-limit.middleware.ts`): Applied IP-based fixed-window rate limiting with automatic bucket cleanup, `X-RateLimit-*` headers, and HTTP `429` (`Retry-After`) across `/api/v1/auth/*` (25/15m), `/api/v1/checkout/*` (60/1m), `/api/v1/payments/*` (60/1m), and `/api/v1/ai/*` (30/1m).
2. **Forced First-Login Password Rotation (`mustChangePassword`)**: Added `must_change_password` column via Prisma migration `20261207_add_must_change_password`, surfaced in `/auth/login`, `/auth/refresh`, `/auth/me`, and added `POST /api/v1/auth/change-password`.
3. **Strict Checkout Payment Method Gating**: `POST /api/v1/checkout/initiate` and `executePayment` now strictly reject any payment method not explicitly configured in `store.routingRules` (`METHOD_NOT_ENABLED`).
4. **Platform Stripe Vault Resolution & Idempotency**: `payment.service.ts` securely resolves the platform `stripe_platform` vault for active stores routed to `stripe_platform`, scopes transaction lookups by `merchantId`, and sends deterministic `idempotencyKey` headers to `stripe.paymentIntents.create`.
5. **Connection Pool Hygiene**: Replaced ad-hoc `new PrismaClient()` instances in `checkout.controller.ts` and `payment.service.ts` with the shared `src/core/prisma.ts` singleton.

---

## 4. First Real Merchant Provisioning Checklist — LuanBusiness / VivaChurch

- **Provisioned (Production DB)**:
  - Merchant: `LuanBusiness` (`lb@xpay.expert`), `status: active`, `tier: TIER_C_STANDARD`, `role: MERCHANT`, `mustChangePassword: true`
  - Temporary password: cryptographically random, stored ONLY in `/opt/xpay/.luanbusiness-onboarding.secret` (`chmod 600`) on VPS (never committed or logged)
  - Wallet: `EUR` fiat wallet
  - Store: `VivaChurch` (`storeCode: vivachurch`, `status: active`, `currency: EUR`), `routingRules: { card: "stripe_platform", multibanco: "stripe_platform", mb_way: "stripe_platform", bizum: "stripe_platform" }` (all 4 verified `active` on Stripe Live!)
- **Pending Human / Merchant / Provider Input**:
  - [ ] Merchant first login & mandatory password change via `POST /api/v1/auth/change-password`
  - [ ] Merchant legal entity details, tax ID (NIF/VAT), registered address, and KYC documentation submission (`kycStatus` currently `not_submitted`)
  - [ ] Merchant payout bank account (IBAN) & settlement schedule agreement
  - [ ] Stripe Live Dashboard webhook registration (`https://api.xpay.expert/api/v1/payments/webhooks/stripe`) + setting `STRIPE_WEBHOOK_SECRET` in `/opt/xpay/backend/.env`
  - [ ] Apple Pay domain registration for `checkout.xpay.expert` in Stripe Live Dashboard
