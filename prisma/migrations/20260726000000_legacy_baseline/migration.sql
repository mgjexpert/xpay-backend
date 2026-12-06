-- ============================================================
-- Legacy schema baseline (clean install).
-- DDL extracted from migrations/manual/*.sql. Data operations
-- tied to the old production environment were removed:
--   * fee reconciliation holds on legacy wallets
--   * historical payout statement imports
--   * D+3 recalculation and contract backfills
--   * treasury physical wallet backfill
-- The FK to public.payout_requests (a table that only existed
-- in the legacy database and is not referenced by any code)
-- was replaced by a plain nullable column.
-- gen_random_uuid() is native on PostgreSQL 13+; the
-- pgcrypto extension declaration was dropped.
-- ============================================================

-- ==== source: 20260725_finance_v4_phase1.sql ====
-- =========================================================
-- WALLET: BUCKET DE RECONCILIAÇÃO
-- =========================================================

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS reconciliation_hold numeric(18,2)
  NOT NULL DEFAULT 0.00;

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS updated_at timestamptz
  NOT NULL DEFAULT now();

-- =========================================================
-- WALLET MOVEMENTS: LIGAÇÕES FINANCEIRAS
-- =========================================================

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS transaction_id uuid;

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS store_id uuid;

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS payout_statement_id uuid;

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS idempotency_key text;

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS expected_release_at timestamptz;

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS released_at timestamptz;

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS updated_at timestamptz
  NOT NULL DEFAULT now();

-- =========================================================
-- PAYOUT STATEMENTS
-- =========================================================

CREATE TABLE IF NOT EXISTS public.payout_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  statement_code text NOT NULL UNIQUE,

  merchant_id uuid NOT NULL,
  wallet_id uuid NOT NULL,

  currency text NOT NULL,
  amount numeric(18,2) NOT NULL,

  status text NOT NULL DEFAULT 'draft',

  scheduled_for date,
  paid_on date,
  paid_at timestamptz,

  external_reference text,
  description text,

  idempotency_key text NOT NULL UNIQUE,

  historical_date_only boolean
    NOT NULL DEFAULT false,

  created_by text,
  paid_by text,

  metadata jsonb
    NOT NULL DEFAULT '{}'::jsonb,

  created_at timestamptz
    NOT NULL DEFAULT now(),

  updated_at timestamptz
    NOT NULL DEFAULT now(),

  CONSTRAINT payout_statements_amount_positive
    CHECK (amount > 0),

  CONSTRAINT payout_statements_status_valid
    CHECK (
      status IN (
        'draft',
        'scheduled',
        'processing',
        'paid',
        'cancelled',
        'failed'
      )
    )
);

CREATE TABLE IF NOT EXISTS public.payout_statement_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  payout_statement_id uuid NOT NULL,
  store_id uuid NOT NULL,

  amount numeric(18,2) NOT NULL,

  metadata jsonb
    NOT NULL DEFAULT '{}'::jsonb,

  created_at timestamptz
    NOT NULL DEFAULT now(),

  CONSTRAINT payout_statement_allocations_amount_positive
    CHECK (amount > 0),

  CONSTRAINT payout_statement_allocations_unique_store
    UNIQUE (
      payout_statement_id,
      store_id
    )
);

CREATE TABLE IF NOT EXISTS public.payout_statement_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  payout_statement_id uuid NOT NULL,

  event_type text NOT NULL,
  actor_reference text,

  payload jsonb
    NOT NULL DEFAULT '{}'::jsonb,

  created_at timestamptz
    NOT NULL DEFAULT now()
);

-- =========================================================
-- FOREIGN KEYS
-- =========================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname =
      'payout_statements_merchant_id_fkey'
  ) THEN
    ALTER TABLE public.payout_statements
      ADD CONSTRAINT payout_statements_merchant_id_fkey
      FOREIGN KEY (merchant_id)
      REFERENCES public.merchants(id)
      ON DELETE RESTRICT;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname =
      'payout_statements_wallet_id_fkey'
  ) THEN
    ALTER TABLE public.payout_statements
      ADD CONSTRAINT payout_statements_wallet_id_fkey
      FOREIGN KEY (wallet_id)
      REFERENCES public.wallets(id)
      ON DELETE RESTRICT;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname =
      'payout_statement_allocations_payout_fkey'
  ) THEN
    ALTER TABLE public.payout_statement_allocations
      ADD CONSTRAINT payout_statement_allocations_payout_fkey
      FOREIGN KEY (payout_statement_id)
      REFERENCES public.payout_statements(id)
      ON DELETE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname =
      'payout_statement_allocations_store_fkey'
  ) THEN
    ALTER TABLE public.payout_statement_allocations
      ADD CONSTRAINT payout_statement_allocations_store_fkey
      FOREIGN KEY (store_id)
      REFERENCES public.stores(id)
      ON DELETE RESTRICT;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname =
      'payout_statement_events_payout_fkey'
  ) THEN
    ALTER TABLE public.payout_statement_events
      ADD CONSTRAINT payout_statement_events_payout_fkey
      FOREIGN KEY (payout_statement_id)
      REFERENCES public.payout_statements(id)
      ON DELETE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname =
      'wallet_movements_transaction_id_fkey'
  ) THEN
    ALTER TABLE public.wallet_movements
      ADD CONSTRAINT wallet_movements_transaction_id_fkey
      FOREIGN KEY (transaction_id)
      REFERENCES public.transactions(id)
      ON DELETE SET NULL;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname =
      'wallet_movements_store_id_fkey'
  ) THEN
    ALTER TABLE public.wallet_movements
      ADD CONSTRAINT wallet_movements_store_id_fkey
      FOREIGN KEY (store_id)
      REFERENCES public.stores(id)
      ON DELETE SET NULL;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname =
      'wallet_movements_payout_statement_id_fkey'
  ) THEN
    ALTER TABLE public.wallet_movements
      ADD CONSTRAINT wallet_movements_payout_statement_id_fkey
      FOREIGN KEY (payout_statement_id)
      REFERENCES public.payout_statements(id)
      ON DELETE SET NULL;
  END IF;
END
$$;

-- =========================================================
-- ÍNDICES
-- =========================================================

CREATE INDEX IF NOT EXISTS
  payout_statements_merchant_status_idx
ON public.payout_statements (
  merchant_id,
  status,
  created_at DESC
);

CREATE INDEX IF NOT EXISTS
  payout_statements_scheduled_for_idx
ON public.payout_statements (
  scheduled_for
);

CREATE INDEX IF NOT EXISTS
  payout_statement_allocations_store_idx
ON public.payout_statement_allocations (
  store_id,
  payout_statement_id
);

CREATE INDEX IF NOT EXISTS
  payout_statement_events_payout_created_idx
ON public.payout_statement_events (
  payout_statement_id,
  created_at
);

CREATE INDEX IF NOT EXISTS
  wallet_movements_transaction_id_idx
ON public.wallet_movements (
  transaction_id
);

CREATE INDEX IF NOT EXISTS
  wallet_movements_store_id_idx
ON public.wallet_movements (
  store_id
);

CREATE INDEX IF NOT EXISTS
  wallet_movements_payout_statement_id_idx
ON public.wallet_movements (
  payout_statement_id
);

CREATE UNIQUE INDEX IF NOT EXISTS
  wallet_movements_idempotency_key_unique_idx
ON public.wallet_movements (
  idempotency_key
)
WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS
  wallet_movements_expected_release_idx
ON public.wallet_movements (
  merchant_id,
  expected_release_at
)
WHERE
  direction = 'in'
  AND status = 'pendente';

-- =========================================================
-- UPDATED_AT
-- =========================================================

CREATE OR REPLACE FUNCTION
public.xpayments_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS
  payout_statements_set_updated_at
ON public.payout_statements;

CREATE TRIGGER
  payout_statements_set_updated_at
BEFORE UPDATE
ON public.payout_statements
FOR EACH ROW
EXECUTE FUNCTION
  public.xpayments_set_updated_at();

DROP TRIGGER IF EXISTS
  wallets_set_updated_at
ON public.wallets;

CREATE TRIGGER
  wallets_set_updated_at
BEFORE UPDATE
ON public.wallets
FOR EACH ROW
EXECUTE FUNCTION
  public.xpayments_set_updated_at();

DROP TRIGGER IF EXISTS
  wallet_movements_set_updated_at
ON public.wallet_movements;

CREATE TRIGGER
  wallet_movements_set_updated_at
BEFORE UPDATE
ON public.wallet_movements
FOR EACH ROW
EXECUTE FUNCTION
  public.xpayments_set_updated_at();

-- [clean-install] skipped legacy data operation: -- ========================================================= ...

-- ==== source: 20260726_fee_reconciliation_hold.sql ====
-- [clean-install] skipped legacy data operation: DO $$ ...
-- [clean-install] skipped legacy data operation: DO $$ ...

-- ==== source: 20260726_finance_v4_phase2_import.sql ====
-- =========================================================
-- FUNÇÃO ATÓMICA PARA REGISTAR UM PAYOUT JÁ REALIZADO
-- =========================================================

CREATE OR REPLACE FUNCTION
public.xpayments_record_paid_payout(
  p_statement_code text,
  p_merchant_id uuid,
  p_wallet_id uuid,
  p_store_id uuid,
  p_currency text,
  p_amount numeric,
  p_paid_on date,
  p_external_reference text,
  p_description text,
  p_idempotency_key text,
  p_actor_reference text,
  p_historical_date_only boolean DEFAULT false,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  v_existing_id uuid;
  v_statement_id uuid;
  v_wallet record;
BEGIN
  IF p_statement_code IS NULL
     OR btrim(p_statement_code) = '' THEN
    RAISE EXCEPTION
      'statement_code é obrigatório';
  END IF;

  IF p_idempotency_key IS NULL
     OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION
      'idempotency_key é obrigatório';
  END IF;

  IF p_amount IS NULL
     OR p_amount <= 0 THEN
    RAISE EXCEPTION
      'amount deve ser maior que zero';
  END IF;

  SELECT id
  INTO v_existing_id
  FROM public.payout_statements
  WHERE idempotency_key =
    p_idempotency_key;

  IF v_existing_id IS NOT NULL THEN
    RETURN v_existing_id;
  END IF;

  SELECT
    id,
    merchant_id,
    currency,
    balance,
    available,
    reserved,
    reconciliation_hold

  INTO v_wallet

  FROM public.wallets

  WHERE id = p_wallet_id
    AND merchant_id = p_merchant_id
    AND upper(currency) =
      upper(p_currency)

  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Wallet não encontrada para merchant %, wallet % e currency %',
      p_merchant_id,
      p_wallet_id,
      p_currency;
  END IF;

  IF v_wallet.available < p_amount THEN
    RAISE EXCEPTION
      'Saldo disponível insuficiente. Available: %, payout: %',
      v_wallet.available,
      p_amount;
  END IF;

  IF p_store_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM public.stores
       WHERE id = p_store_id
         AND merchant_id =
           p_merchant_id
     ) THEN

    RAISE EXCEPTION
      'Store % não pertence ao Merchant %',
      p_store_id,
      p_merchant_id;
  END IF;

  INSERT INTO public.payout_statements (
    statement_code,
    merchant_id,
    wallet_id,
    currency,
    amount,
    status,
    scheduled_for,
    paid_on,
    paid_at,
    external_reference,
    description,
    idempotency_key,
    historical_date_only,
    created_by,
    paid_by,
    metadata
  )
  VALUES (
    p_statement_code,
    p_merchant_id,
    p_wallet_id,
    upper(p_currency),
    p_amount,
    'paid',
    p_paid_on,
    p_paid_on,

    CASE
      WHEN p_historical_date_only
        THEN NULL
      ELSE now()
    END,

    NULLIF(
      btrim(
        COALESCE(
          p_external_reference,
          ''
        )
      ),
      ''
    ),

    p_description,
    p_idempotency_key,
    p_historical_date_only,
    p_actor_reference,
    p_actor_reference,

    COALESCE(
      p_metadata,
      '{}'::jsonb
    ) || jsonb_build_object(
      'source',
      'finance_v4_phase2',
      'effectivePaidOn',
      p_paid_on,
      'importedAt',
      now()
    )
  )
  RETURNING id
  INTO v_statement_id;

  IF p_store_id IS NOT NULL THEN
    INSERT INTO public.payout_statement_allocations (
      payout_statement_id,
      store_id,
      amount,
      metadata
    )
    VALUES (
      v_statement_id,
      p_store_id,
      p_amount,
      jsonb_build_object(
        'allocationType',
        'full',
        'source',
        'historical_import'
      )
    );
  END IF;

  INSERT INTO public.payout_statement_events (
    payout_statement_id,
    event_type,
    actor_reference,
    payload
  )
  VALUES (
    v_statement_id,
    'marked_paid',
    p_actor_reference,
    jsonb_build_object(
      'amount',
      p_amount,
      'currency',
      upper(p_currency),
      'paidOn',
      p_paid_on,
      'historicalDateOnly',
      p_historical_date_only,
      'source',
      'historical_import'
    )
  );

  INSERT INTO public.wallet_movements (
    wallet_id,
    merchant_id,
    currency,
    type,
    direction,
    amount,
    status,
    reference,
    metadata,
    created_at,
    store_id,
    payout_statement_id,
    idempotency_key,
    updated_at
  )
  VALUES (
    p_wallet_id,
    p_merchant_id,
    upper(p_currency),
    'payout',
    'out',
    p_amount,
    'completed',
    p_statement_code,

    jsonb_build_object(
      'payoutStatementId',
      v_statement_id,
      'statementCode',
      p_statement_code,
      'effectivePaidOn',
      p_paid_on,
      'historicalDateOnly',
      p_historical_date_only,
      'externalReference',
      p_external_reference,
      'source',
      'historical_import'
    ),

    now(),
    p_store_id,
    v_statement_id,
    'wallet-movement:' ||
      p_idempotency_key,
    now()
  );

  UPDATE public.wallets
  SET
    balance =
      balance - p_amount,

    available =
      available - p_amount,

    updated_at =
      now()

  WHERE id = p_wallet_id
  RETURNING
    id,
    merchant_id,
    currency,
    balance,
    available,
    reserved,
    reconciliation_hold

  INTO v_wallet;

  IF v_wallet.available < 0 THEN
    RAISE EXCEPTION
      'Invariante violada: available negativo';
  END IF;

  IF v_wallet.balance <
     (
       v_wallet.available +
       v_wallet.reserved +
       v_wallet.reconciliation_hold
     ) THEN

    RAISE EXCEPTION
      'Invariante violada: balance inferior aos buckets conhecidos';
  END IF;

  RETURN v_statement_id;
END;
$$;

-- [clean-install] skipped legacy data operation: -- ========================================================= ...
-- [clean-install] skipped legacy data operation: -- ========================================================= ...
-- [clean-install] skipped legacy data operation: SELECT ...
-- [clean-install] skipped legacy data operation: SELECT ...
-- [clean-install] skipped legacy data operation: -- ========================================================= ...
-- [clean-install] skipped legacy data operation: -- ========================================================= ...

-- ==== source: 20260726_phase4_merchant_contract.sql ====
-- =========================================================
-- COLUNAS PARA PREVISÃO DE LIBERAÇÃO
-- =========================================================

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS
    system_estimated_release_on date;

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS
    manual_estimated_release_on date;

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS
    provider_available_on date;

ALTER TABLE public.wallet_movements
  ADD COLUMN IF NOT EXISTS
    release_date_source text;

-- =========================================================
-- FUNÇÃO D+N DIAS ÚTEIS
--
-- O dia da transação é D0.
-- Sábado e domingo não contam.
--
-- Exemplo:
-- quarta-feira + 3 dias úteis = segunda-feira
-- =========================================================

CREATE OR REPLACE FUNCTION
public.xpayments_add_business_days(
  p_start_date date,
  p_business_days integer
)
RETURNS date
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  v_result date :=
    p_start_date;

  v_added integer :=
    0;
BEGIN
  IF p_business_days < 0 THEN
    RAISE EXCEPTION
      'Business days não pode ser negativo';
  END IF;

  WHILE v_added < p_business_days LOOP
    v_result :=
      v_result + 1;

    IF EXTRACT(
         ISODOW
         FROM v_result
       ) BETWEEN 1 AND 5 THEN

      v_added :=
        v_added + 1;
    END IF;
  END LOOP;

  RETURN v_result;
END;
$$;

-- =========================================================
-- PREPARAÇÃO AUTOMÁTICA DE NOVOS MOVIMENTOS
--
-- Esta trigger garante que novos movimentos criados pelo
-- webhook atual recebam:
--
-- transaction_id
-- store_id
-- system_estimated_release_on
-- expected_release_at
-- release_date_source
--
-- Assim não precisamos alterar ainda o motor Stripe.
-- =========================================================

CREATE OR REPLACE FUNCTION
public.xpayments_prepare_wallet_movement()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_transaction_id uuid;
  v_store_id uuid;
  v_effective_date date;
BEGIN
  IF NEW.type = 'payment'
     AND NEW.direction = 'in' THEN

    IF NEW.transaction_id IS NULL
       AND NEW.reference IS NOT NULL

       AND NEW.reference ~*
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN

      SELECT
        transaction_record.id,
        transaction_record.store_id

      INTO
        v_transaction_id,
        v_store_id

      FROM public.transactions
        AS transaction_record

      WHERE transaction_record.id =
        NEW.reference::uuid;

      IF v_transaction_id IS NOT NULL THEN
        NEW.transaction_id :=
          v_transaction_id;

        NEW.store_id :=
          COALESCE(
            NEW.store_id,
            v_store_id
          );
      END IF;
    END IF;

    IF NEW.system_estimated_release_on
       IS NULL THEN

      NEW.system_estimated_release_on :=
        public.xpayments_add_business_days(
          (
            COALESCE(
              NEW.created_at,
              now()
            )
            AT TIME ZONE 'Europe/Lisbon'
          )::date,
          3
        );
    END IF;

    IF NEW.manual_estimated_release_on
       IS NOT NULL THEN

      v_effective_date :=
        NEW.manual_estimated_release_on;

      NEW.release_date_source :=
        'manual';

    ELSIF NEW.provider_available_on
          IS NOT NULL THEN

      v_effective_date :=
        NEW.provider_available_on;

      NEW.release_date_source :=
        'provider';

    ELSE
      v_effective_date :=
        NEW.system_estimated_release_on;

      NEW.release_date_source :=
        'business_day_fallback';
    END IF;

    IF v_effective_date IS NOT NULL THEN
      NEW.expected_release_at :=
        (
          v_effective_date::timestamp
          AT TIME ZONE 'Europe/Lisbon'
        );
    END IF;
  END IF;

  NEW.updated_at :=
    now();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS
  wallet_movements_prepare_finance
ON public.wallet_movements;

CREATE TRIGGER
  wallet_movements_prepare_finance
BEFORE INSERT OR UPDATE OF
  reference,
  transaction_id,
  store_id,
  created_at,
  manual_estimated_release_on,
  provider_available_on,
  system_estimated_release_on
ON public.wallet_movements
FOR EACH ROW
EXECUTE FUNCTION
  public.xpayments_prepare_wallet_movement();

-- [clean-install] skipped legacy data operation: -- ========================================================= ...
-- [clean-install] skipped legacy data operation: -- ========================================================= ...
-- [clean-install] skipped legacy data operation: -- ========================================================= ...

-- ==== source: 20260914_treasury_physical_wallets_v1.sql ====
CREATE TABLE IF NOT EXISTS public.treasury_wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES public.merchants(id) ON DELETE CASCADE,
  code text NOT NULL,
  label text NOT NULL,
  currency text NOT NULL,
  wallet_role text NOT NULL,
  ecosystem text,
  status text NOT NULL DEFAULT 'active',
  balance numeric(18,2) NOT NULL DEFAULT 0.00,
  available numeric(18,2) NOT NULL DEFAULT 0.00,
  reserved numeric(18,2) NOT NULL DEFAULT 0.00,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT treasury_wallets_code_uq UNIQUE (merchant_id, code),
  CONSTRAINT treasury_wallets_role_chk CHECK (wallet_role IN ('BANK_SETTLEMENT','CRYPTO_SETTLEMENT','BLOCKED')),
  CONSTRAINT treasury_wallets_status_chk CHECK (status IN ('active','inactive','suspended')),
  CONSTRAINT treasury_wallets_currency_chk CHECK (currency ~ '^[A-Z0-9]{3,10}$'),
  CONSTRAINT treasury_wallets_nonnegative_chk CHECK (balance >= 0 AND available >= 0 AND reserved >= 0)
);

CREATE INDEX IF NOT EXISTS treasury_wallets_merchant_idx
  ON public.treasury_wallets(merchant_id);

CREATE INDEX IF NOT EXISTS treasury_wallets_role_currency_idx
  ON public.treasury_wallets(wallet_role, currency);

CREATE TABLE IF NOT EXISTS public.treasury_wallet_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  treasury_wallet_id uuid NOT NULL REFERENCES public.treasury_wallets(id) ON DELETE CASCADE,
  merchant_id uuid NOT NULL REFERENCES public.merchants(id) ON DELETE CASCADE,
  direction text NOT NULL,
  type text NOT NULL,
  amount numeric(18,2) NOT NULL,
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'confirmed',
  source_wallet_id uuid REFERENCES public.wallets(id) ON DELETE SET NULL,
  source_amount numeric(18,2),
  source_currency text,
  fx_rate numeric(24,10),
  fx_cost numeric(18,2) NOT NULL DEFAULT 0.00,
  payout_statement_id uuid REFERENCES public.payout_statements(id) ON DELETE SET NULL,
  payout_request_id uuid,
  reference text,
  idempotency_key text,
  notes text,
  confirmed_by text,
  confirmed_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT treasury_wallet_movements_direction_chk CHECK (direction IN ('in','out')),
  CONSTRAINT treasury_wallet_movements_status_chk CHECK (status IN ('draft','confirmed','cancelled')),
  CONSTRAINT treasury_wallet_movements_amount_chk CHECK (amount > 0),
  CONSTRAINT treasury_wallet_movements_currency_chk CHECK (currency ~ '^[A-Z0-9]{3,10}$'),
  CONSTRAINT treasury_wallet_movements_source_amount_chk CHECK (source_amount IS NULL OR source_amount > 0),
  CONSTRAINT treasury_wallet_movements_fx_cost_chk CHECK (fx_cost >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS treasury_wallet_movements_idempotency_uq
  ON public.treasury_wallet_movements(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS treasury_wallet_movements_wallet_idx
  ON public.treasury_wallet_movements(treasury_wallet_id, created_at DESC);

CREATE INDEX IF NOT EXISTS treasury_wallet_movements_merchant_idx
  ON public.treasury_wallet_movements(merchant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS treasury_wallet_movements_payout_statement_idx
  ON public.treasury_wallet_movements(payout_statement_id)
  WHERE payout_statement_id IS NOT NULL;

-- [clean-install] skipped legacy data operation: INSERT INTO public.treasury_wallets ( ...
