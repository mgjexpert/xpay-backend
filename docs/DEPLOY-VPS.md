# XPAY Backend — VPS Deployment Runbook (Clean Install)

| | |
|---|---|
| **Scope** | M1 staging deployment of the XPAY payment engine on a VPS via Docker |
| **Status** | Runbook ready. Blocked only on manual item: VPS access + new Supabase project (see §6) |
| **Architecture** | Backend/API/payment engine → VPS (Docker, loopback port 8084, reverse proxy in front) · Database → Supabase PostgreSQL |

---

## 1. Prerequisites (one-time, on the VPS)

```bash
# Docker Engine + Compose plugin (Ubuntu example)
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER" && exit   # re-login after

# Git
sudo apt-get update && sudo apt-get install -y git
```

Reverse proxy (Caddy example — terminates TLS, forwards to 127.0.0.1:8084):

```
api.<your-domain>.com {
    reverse_proxy 127.0.0.1:8084
}
```

## 2. Environment

Create `/opt/xpay/backend/.env` from `.env.example`. Mandatory values:

| Variable | Value / generation |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | `8084` |
| `DATABASE_URL` | Supabase **pooled** connection string (port **6543**, `?pgbouncer=true&connection_limit=10`) |
| `DIRECT_URL` | Supabase **direct** connection string (port **5432**) — used only by migrations/seed |
| `JWT_SECRET` | `openssl rand -hex 32` |
| `ENCRYPTION_MASTER_KEY` | `openssl rand -hex 32` — **lose it and every vault credential becomes unrecoverable** |
| `STRIPE_SECRET_KEY` / `STRIPE_PUBLIC_KEY` / `STRIPE_WEBHOOK_SECRET` | fresh **TEST** keys (`sk_test_` / `pk_test_` / `whsec_`) |
| `CHECKOUT_BASE_URL` | checkout app public URL, no trailing slash |
| `CORS_ORIGINS` | dashboard URL + checkout URL, comma-separated |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | first admin login (password ≥ 10 chars) |
| `SEED_STORE_CODE` | `main` |

Generate both secrets on the server, never on a workstation:

```bash
openssl rand -hex 32   # JWT_SECRET
openssl rand -hex 32   # ENCRYPTION_MASTER_KEY
chmod 600 .env
```

## 3. Deploy (one command)

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/mgjexpert/xpay-backend/main/scripts/deploy-vps.sh)
```

or from a checkout:

```bash
cd /opt/xpay/backend && bash scripts/deploy-vps.sh
```

The script is idempotent and performs: fetch → env sanity checks → image build →
`prisma migrate deploy` → `db:seed` (first boot only) → `up -d` → health gate
(`GET /api/health` must return `{"status":"ONLINE"}` with `database: up`).

## 4. Post-deploy verification

```bash
curl -sS https://api.<your-domain>.com/api/health | jq
docker compose logs --tail 50 xpay-api
```

Expected: `"engine":"XPAY"`, `"status":"ONLINE"`, `"checks":{"database":{"status":"up"}}`.

Then configure the Stripe webhook endpoint (sandbox):
**Developers → Webhooks → Add endpoint** → `https://api.<your-domain>.com/api/v1/payments/webhooks/stripe`
→ events: `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.processing`, `payment_intent.canceled`
→ copy the signing secret into `.env` (`STRIPE_WEBHOOK_SECRET`) → redeploy (`bash scripts/deploy-vps.sh`).

## 5. Operations

| Task | Command |
|---|---|
| Logs (structured JSON) | `docker compose logs -f xpay-api` |
| Restart | `docker compose restart xpay-api` |
| Apply pending migrations | `docker compose run --rm --no-deps xpay-api npx prisma migrate deploy` |
| Update to latest main | re-run `scripts/deploy-vps.sh` |

## 6. Manual items required to execute this runbook

| # | Item | Owner | Blocks |
|---|---|---|---|
| 1 | **New Supabase project** (region: EU preferred) → paste `DATABASE_URL` (6543) + `DIRECT_URL` (5432) into `.env` | owner | migrations, seed, runtime |
| 2 | **Fresh Stripe TEST keys** (`sk_test_`/`pk_test_`/`whsec_`) from a clean Stripe account | owner | M3 payment lifecycle |
| 3 | **VPS** (Ubuntu 22.04+, 2 vCPU / 4 GB / 40 GB) + DNS record for `api.<domain>` | owner | hosting |

Everything else (image, compose, migrations, seed, health checks, deploy script) is
in-repo and CI-verified.
