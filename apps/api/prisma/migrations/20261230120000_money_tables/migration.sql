-- P5-01: money and ledger tables (money spec §2; schema §6.1, §6.2, §1.3, §11; architecture §8.5, §8.15). Payments:
-- attempts, provider events and calls, refunds, beneficiaries, cash confirmations (created empty; P6-03), dues
-- payment links, payable items, holds, release instructions (`payout_id` gets its FK → `pay_payout` in P8-01),
-- reconciliation items and `pay_person_fy_gross` (created empty; written from P6-03 and P7). Ledger: accounts with
-- the chart-of-accounts seed, journals and postings (append-only, balanced at commit), party balances, dues items,
-- dues allocations and contingent credits. State history `pay_state_event`, `ldg_state_event`; read view
-- `ldg_v_party_dues`. Money spec OP-5 (a–f) and OP-6 (`RETRIES_EXHAUSTED`) are included. No business logic.
-- Lock ranks: architecture §7.2 (platform/db/lock-order.ts; money spec §2.4).

-- CreateTable
CREATE TABLE "app"."pay_payment_attempt" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "booking_id" UUID NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_order_ref" TEXT NOT NULL,
    "provider_order_id" TEXT,
    "provider_payment_id" TEXT,
    "status" TEXT NOT NULL,
    "captured_at" TIMESTAMPTZ,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "failure_code" TEXT,

    CONSTRAINT "pay_payment_attempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_provider_event" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "provider" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "payload_enc" BYTEA NOT NULL,
    "refs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signature_valid" BOOLEAN NOT NULL,
    "processed_at" TIMESTAMPTZ,

    CONSTRAINT "pay_provider_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_provider_call" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "kind" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" UUID NOT NULL,
    "ref" TEXT NOT NULL,
    "attempt_no" SMALLINT NOT NULL,
    "outcome" TEXT NOT NULL,
    "provider_ref" TEXT,
    "http_status" SMALLINT,
    "duration_ms" INTEGER NOT NULL,

    CONSTRAINT "pay_provider_call_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_refund" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "payment_attempt_id" UUID,
    "dues_payment_link_id" UUID,
    "booking_id" UUID,
    "kind" TEXT NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "reason" TEXT,
    "ref" TEXT NOT NULL,
    "attempt_no" SMALLINT NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL,
    "submitted_at" TIMESTAMPTZ,
    "provider_refund_id" TEXT,
    "failure_reason" TEXT,
    "requested_by_actor_type" TEXT NOT NULL,
    "requested_by_actor_id" UUID,
    "approval_id" UUID,

    CONSTRAINT "pay_refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_beneficiary" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "person_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "details_enc" BYTEA NOT NULL,
    "masked" TEXT NOT NULL,
    "name_at_bank_enc" BYTEA,
    "name_match_bp" INTEGER,
    "provider_ref" TEXT,
    "payee_ref" TEXT,
    "status" TEXT NOT NULL,
    "verified_at" TIMESTAMPTZ,
    "replaced_at" TIMESTAMPTZ,

    CONSTRAINT "pay_beneficiary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_cash_confirmation" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "delivery_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "confirmed_by_user_id" UUID NOT NULL,
    "disputed_at" TIMESTAMPTZ,

    CONSTRAINT "pay_cash_confirmation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_dues_payment_link" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "person_id" UUID NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "ref" TEXT NOT NULL,
    "provider_link_id" TEXT,
    "provider_payment_id" TEXT,
    "checkout_url" TEXT,
    "status" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "paid_amount_paise" INTEGER,
    "paid_at" TIMESTAMPTZ,

    CONSTRAINT "pay_dues_payment_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_payable_item" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "person_id" UUID NOT NULL,
    "person_role" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "funding" TEXT NOT NULL,
    "booking_id" UUID,
    "amount_paise" INTEGER NOT NULL,
    "eligible_at" TIMESTAMPTZ,
    "status" TEXT NOT NULL,
    "contingent_credit_id" UUID,
    "journal_entry_id" UUID NOT NULL,

    CONSTRAINT "pay_payable_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_hold" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "type" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "source_ref" TEXT,
    "placed_by_actor_type" TEXT NOT NULL,
    "placed_by_actor_id" UUID,
    "released_at" TIMESTAMPTZ,
    "released_by_actor_type" TEXT,
    "released_by_actor_id" UUID,

    CONSTRAINT "pay_hold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_release_instruction" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "ref" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "booking_id" UUID,
    "payout_id" UUID,
    "amount_paise" INTEGER NOT NULL,
    "attempt_no" SMALLINT NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL,
    "submitted_at" TIMESTAMPTZ,
    "provider_ref" TEXT,
    "resolved_at" TIMESTAMPTZ,

    CONSTRAINT "pay_release_instruction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_reconciliation_item" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "run_date" DATE NOT NULL,
    "type" TEXT NOT NULL,
    "provider_ref" TEXT,
    "expected_paise" BIGINT,
    "actual_paise" BIGINT,
    "booking_id" UUID,
    "target_type" TEXT,
    "target_id" UUID,
    "status" TEXT NOT NULL,
    "resolution" TEXT,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ,

    CONSTRAINT "pay_reconciliation_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."pay_person_fy_gross" (
    "person_id" UUID NOT NULL,
    "fy" TEXT NOT NULL,
    "gross_paise" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "pay_person_fy_gross_pkey" PRIMARY KEY ("person_id","fy")
);

-- CreateTable
CREATE TABLE "app"."pay_state_event" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "cause" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "request_id" TEXT NOT NULL,

    CONSTRAINT "pay_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ldg_account" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "code" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "party_id" UUID,
    "booking_id" UUID,

    CONSTRAINT "ldg_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ldg_journal_entry" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "rule" TEXT NOT NULL,
    "cause_type" TEXT NOT NULL,
    "cause_id" UUID,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "provider_ref" TEXT,
    "reverses_entry_id" UUID,
    "occurred_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ldg_journal_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ldg_posting" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "amount_paise" BIGINT NOT NULL,

    CONSTRAINT "ldg_posting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ldg_party_balance" (
    "account_id" UUID NOT NULL,
    "balance_paise" BIGINT NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "ldg_party_balance_pkey" PRIMARY KEY ("account_id")
);

-- CreateTable
CREATE TABLE "app"."ldg_dues_item" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "person_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "booking_id" UUID,
    "amount_paise" INTEGER NOT NULL,
    "paid_amount_paise" INTEGER NOT NULL DEFAULT 0,
    "reversed_amount_paise" INTEGER NOT NULL DEFAULT 0,
    "reversed_at" TIMESTAMPTZ,
    "reversal_journal_entry_id" UUID,
    "reversal_decided_at" TIMESTAMPTZ,
    "written_off_at" TIMESTAMPTZ,
    "journal_entry_id" UUID NOT NULL,

    CONSTRAINT "ldg_dues_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ldg_dues_allocation" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "dues_item_id" UUID NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "reversed_at" TIMESTAMPTZ,
    "reversal_journal_entry_id" UUID,

    CONSTRAINT "ldg_dues_allocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ldg_contingent_credit" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "traveler_id" UUID NOT NULL,
    "dues_item_id" UUID NOT NULL,
    "booking_id" UUID,
    "amount_paise" INTEGER NOT NULL,
    "funded_amount_paise" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL,
    "lapsed_at" TIMESTAMPTZ,
    "reversed_at" TIMESTAMPTZ,

    CONSTRAINT "ldg_contingent_credit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."ldg_state_event" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "cause" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "request_id" TEXT NOT NULL,

    CONSTRAINT "ldg_state_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pay_payment_attempt_provider_order_ref_key" ON "app"."pay_payment_attempt"("provider_order_ref");

-- CreateIndex
CREATE INDEX "pay_payment_attempt_booking_id_idx" ON "app"."pay_payment_attempt"("booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "pay_provider_event_provider_event_id_key" ON "app"."pay_provider_event"("provider", "event_id");

-- CreateIndex
CREATE INDEX "pay_provider_call_ref_idx" ON "app"."pay_provider_call"("ref");

-- CreateIndex
CREATE INDEX "pay_provider_call_target_id_idx" ON "app"."pay_provider_call"("target_id");

-- CreateIndex
CREATE UNIQUE INDEX "pay_refund_ref_key" ON "app"."pay_refund"("ref");

-- CreateIndex
CREATE INDEX "pay_refund_payment_attempt_id_idx" ON "app"."pay_refund"("payment_attempt_id");

-- CreateIndex
CREATE INDEX "pay_refund_dues_payment_link_id_idx" ON "app"."pay_refund"("dues_payment_link_id");

-- CreateIndex
CREATE INDEX "pay_refund_booking_id_idx" ON "app"."pay_refund"("booking_id");

-- CreateIndex
CREATE INDEX "pay_beneficiary_person_id_idx" ON "app"."pay_beneficiary"("person_id");

-- CreateIndex
CREATE INDEX "pay_cash_confirmation_confirmed_by_user_id_idx" ON "app"."pay_cash_confirmation"("confirmed_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "pay_cash_confirmation_delivery_id_stage_key" ON "app"."pay_cash_confirmation"("delivery_id", "stage");

-- CreateIndex
CREATE INDEX "pay_dues_payment_link_person_id_idx" ON "app"."pay_dues_payment_link"("person_id");

-- CreateIndex
CREATE INDEX "pay_payable_item_person_id_status_idx" ON "app"."pay_payable_item"("person_id", "status");

-- CreateIndex
CREATE INDEX "pay_payable_item_booking_id_idx" ON "app"."pay_payable_item"("booking_id");

-- CreateIndex
CREATE INDEX "pay_payable_item_contingent_credit_id_idx" ON "app"."pay_payable_item"("contingent_credit_id");

-- CreateIndex
CREATE INDEX "pay_payable_item_journal_entry_id_idx" ON "app"."pay_payable_item"("journal_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "pay_release_instruction_ref_key" ON "app"."pay_release_instruction"("ref");

-- CreateIndex
CREATE INDEX "pay_release_instruction_booking_id_idx" ON "app"."pay_release_instruction"("booking_id");

-- CreateIndex
CREATE INDEX "pay_release_instruction_payout_id_idx" ON "app"."pay_release_instruction"("payout_id");

-- CreateIndex
CREATE INDEX "pay_reconciliation_item_status_run_date_idx" ON "app"."pay_reconciliation_item"("status", "run_date");

-- CreateIndex
CREATE INDEX "pay_state_event_aggregate_id_created_at_idx" ON "app"."pay_state_event"("aggregate_id", "created_at");

-- CreateIndex
CREATE INDEX "ldg_account_party_id_idx" ON "app"."ldg_account"("party_id");

-- CreateIndex (raw: NULLS NOT DISTINCT, so one global row per code, schema §6.2)
CREATE UNIQUE INDEX "ldg_account_code_party_id_booking_id_key" ON "app"."ldg_account"("code", "party_id", "booking_id") NULLS NOT DISTINCT;

-- CreateIndex
CREATE INDEX "ldg_journal_entry_reverses_entry_id_idx" ON "app"."ldg_journal_entry"("reverses_entry_id");

-- CreateIndex
CREATE INDEX "ldg_journal_entry_cause_id_idx" ON "app"."ldg_journal_entry"("cause_id");

-- CreateIndex
CREATE INDEX "ldg_posting_journal_entry_id_idx" ON "app"."ldg_posting"("journal_entry_id");

-- CreateIndex
CREATE INDEX "ldg_posting_account_id_idx" ON "app"."ldg_posting"("account_id");

-- CreateIndex
CREATE INDEX "ldg_dues_item_person_id_idx" ON "app"."ldg_dues_item"("person_id");

-- CreateIndex
CREATE INDEX "ldg_dues_item_journal_entry_id_idx" ON "app"."ldg_dues_item"("journal_entry_id");

-- CreateIndex
CREATE INDEX "ldg_dues_item_reversal_journal_entry_id_idx" ON "app"."ldg_dues_item"("reversal_journal_entry_id");

-- CreateIndex
CREATE INDEX "ldg_dues_allocation_dues_item_id_idx" ON "app"."ldg_dues_allocation"("dues_item_id");

-- CreateIndex
CREATE INDEX "ldg_dues_allocation_source_id_idx" ON "app"."ldg_dues_allocation"("source_id");

-- CreateIndex
CREATE INDEX "ldg_dues_allocation_journal_entry_id_idx" ON "app"."ldg_dues_allocation"("journal_entry_id");

-- CreateIndex
CREATE INDEX "ldg_dues_allocation_reversal_journal_entry_id_idx" ON "app"."ldg_dues_allocation"("reversal_journal_entry_id");

-- CreateIndex
CREATE INDEX "ldg_contingent_credit_traveler_id_idx" ON "app"."ldg_contingent_credit"("traveler_id");

-- CreateIndex
CREATE INDEX "ldg_contingent_credit_dues_item_id_idx" ON "app"."ldg_contingent_credit"("dues_item_id");

-- CreateIndex
CREATE INDEX "ldg_state_event_aggregate_id_created_at_idx" ON "app"."ldg_state_event"("aggregate_id", "created_at");

-- AddForeignKey
ALTER TABLE "app"."pay_refund" ADD CONSTRAINT "pay_refund_payment_attempt_id_fkey" FOREIGN KEY ("payment_attempt_id") REFERENCES "app"."pay_payment_attempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."pay_refund" ADD CONSTRAINT "pay_refund_dues_payment_link_id_fkey" FOREIGN KEY ("dues_payment_link_id") REFERENCES "app"."pay_dues_payment_link"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."pay_beneficiary" ADD CONSTRAINT "pay_beneficiary_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."pay_cash_confirmation" ADD CONSTRAINT "pay_cash_confirmation_confirmed_by_user_id_fkey" FOREIGN KEY ("confirmed_by_user_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."pay_dues_payment_link" ADD CONSTRAINT "pay_dues_payment_link_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."pay_payable_item" ADD CONSTRAINT "pay_payable_item_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."pay_payable_item" ADD CONSTRAINT "pay_payable_item_contingent_credit_id_fkey" FOREIGN KEY ("contingent_credit_id") REFERENCES "app"."ldg_contingent_credit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."pay_payable_item" ADD CONSTRAINT "pay_payable_item_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "app"."ldg_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."pay_person_fy_gross" ADD CONSTRAINT "pay_person_fy_gross_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_account" ADD CONSTRAINT "ldg_account_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "app"."idn_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_journal_entry" ADD CONSTRAINT "ldg_journal_entry_reverses_entry_id_fkey" FOREIGN KEY ("reverses_entry_id") REFERENCES "app"."ldg_journal_entry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_posting" ADD CONSTRAINT "ldg_posting_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "app"."ldg_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_posting" ADD CONSTRAINT "ldg_posting_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "app"."ldg_account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_party_balance" ADD CONSTRAINT "ldg_party_balance_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "app"."ldg_account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_dues_item" ADD CONSTRAINT "ldg_dues_item_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_dues_item" ADD CONSTRAINT "ldg_dues_item_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "app"."ldg_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_dues_item" ADD CONSTRAINT "ldg_dues_item_reversal_journal_entry_id_fkey" FOREIGN KEY ("reversal_journal_entry_id") REFERENCES "app"."ldg_journal_entry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_dues_allocation" ADD CONSTRAINT "ldg_dues_allocation_dues_item_id_fkey" FOREIGN KEY ("dues_item_id") REFERENCES "app"."ldg_dues_item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_dues_allocation" ADD CONSTRAINT "ldg_dues_allocation_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "app"."ldg_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_dues_allocation" ADD CONSTRAINT "ldg_dues_allocation_reversal_journal_entry_id_fkey" FOREIGN KEY ("reversal_journal_entry_id") REFERENCES "app"."ldg_journal_entry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_contingent_credit" ADD CONSTRAINT "ldg_contingent_credit_traveler_id_fkey" FOREIGN KEY ("traveler_id") REFERENCES "app"."idn_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."ldg_contingent_credit" ADD CONSTRAINT "ldg_contingent_credit_dues_item_id_fkey" FOREIGN KEY ("dues_item_id") REFERENCES "app"."ldg_dues_item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;




-- ---------------------------------------------------------------------------------------------------------
-- Hand-written objects (raw-objects.yaml; money spec §2.1–§2.3). Value lists: packages/contracts/src/money.ts;
-- actors.ts ACTOR_TYPES
-- ---------------------------------------------------------------------------------------------------------

-- Payments (schema §6.1) ----------------------------------------------------------------------------------

ALTER TABLE "app"."pay_payment_attempt"
  ADD CONSTRAINT "pay_payment_attempt_status_chk" CHECK ("status" IN ('CREATED', 'PENDING', 'SUCCEEDED', 'FAILED',
    'EXPIRED')),
  -- The adapter name (money spec §2.1, OP-1): `fake` until the payment vendor is chosen
  ADD CONSTRAINT "pay_payment_attempt_provider_chk" CHECK ("provider" IN ('fake')),
  ADD CONSTRAINT "pay_payment_attempt_amount_chk" CHECK ("amount_paise" > 0),
  ADD CONSTRAINT "pay_payment_attempt_ref_chk" CHECK ("provider_order_ref" = 'order:' || "id"::text),
  -- A success carries the provider's payment id and capture time (provider truth, architecture §8.6)
  ADD CONSTRAINT "pay_payment_attempt_succeeded_chk" CHECK ("status" <> 'SUCCEEDED'
    OR ("provider_payment_id" IS NOT NULL AND "captured_at" IS NOT NULL));

-- One live attempt per booking, CREATED included (OP-5 a; architecture §8.6), and the `money.poll-pending` due index
CREATE UNIQUE INDEX "pay_payment_attempt_live_booking_key" ON "app"."pay_payment_attempt" ("booking_id")
  WHERE "status" IN ('CREATED', 'PENDING');
CREATE INDEX "pay_payment_attempt_poll_due_idx" ON "app"."pay_payment_attempt" ("status", "created_at")
  WHERE "status" IN ('CREATED', 'PENDING');

ALTER TABLE "app"."pay_provider_event"
  ADD CONSTRAINT "pay_provider_event_provider_chk" CHECK ("provider" IN ('fake'));

ALTER TABLE "app"."pay_provider_call"
  ADD CONSTRAINT "pay_provider_call_kind_chk" CHECK ("kind" IN ('ORDER', 'REFUND', 'TRANSFER', 'PAYOUT',
    'PAYMENT_LINK', 'LINK_CANCEL', 'VALIDATE', 'REGISTER_PAYEE')),
  ADD CONSTRAINT "pay_provider_call_outcome_chk" CHECK ("outcome" IN ('OK', 'FAILED', 'TIMEOUT', 'NOT_FOUND')),
  ADD CONSTRAINT "pay_provider_call_attempt_no_chk" CHECK ("attempt_no" >= 1),
  ADD CONSTRAINT "pay_provider_call_duration_chk" CHECK ("duration_ms" >= 0);

ALTER TABLE "app"."pay_refund"
  ADD CONSTRAINT "pay_refund_kind_chk" CHECK ("kind" IN ('AUTOMATIC', 'CANCELLATION', 'OUTCOME', 'MANUAL',
    'DUES_OVERPAYMENT', 'FEE_REVERSAL')),
  ADD CONSTRAINT "pay_refund_status_chk" CHECK ("status" IN ('REQUESTED', 'SUBMITTED', 'SUCCEEDED', 'FAILED',
    'UNKNOWN')),
  -- Exactly one of the payment attempt and the dues payment link (schema §6.1)
  ADD CONSTRAINT "pay_refund_source_chk" CHECK (num_nonnulls("payment_attempt_id", "dues_payment_link_id") = 1),
  ADD CONSTRAINT "pay_refund_amount_chk" CHECK ("amount_paise" > 0),
  ADD CONSTRAINT "pay_refund_attempt_no_chk" CHECK ("attempt_no" >= 1),
  -- `refund:<id>:<attempt_no>`, the first attempt `:1` (OP-22)
  ADD CONSTRAINT "pay_refund_ref_chk" CHECK ("ref" = 'refund:' || "id"::text || ':' || "attempt_no"::text),
  ADD CONSTRAINT "pay_refund_requested_by_chk" CHECK ("requested_by_actor_type" IN ('USER', 'STAFF', 'RECIPIENT',
    'SYSTEM', 'PROVIDER'));

-- At most one automatic refund per attempt (architecture §8.6), and the resolve-unknown / poll due index (§2.1)
CREATE UNIQUE INDEX "pay_refund_automatic_attempt_key" ON "app"."pay_refund" ("payment_attempt_id")
  WHERE "kind" = 'AUTOMATIC';
CREATE INDEX "pay_refund_due_idx" ON "app"."pay_refund" ("status", "submitted_at")
  WHERE "status" IN ('UNKNOWN', 'FAILED', 'SUBMITTED');

ALTER TABLE "app"."pay_beneficiary"
  ADD CONSTRAINT "pay_beneficiary_kind_chk" CHECK ("kind" IN ('UPI', 'BANK')),
  ADD CONSTRAINT "pay_beneficiary_status_chk" CHECK ("status" IN ('PENDING', 'VERIFIED', 'FAILED', 'REPLACED')),
  -- Basis points: 10 000 on MATCH, 0 on MISMATCH (money spec §2.1)
  ADD CONSTRAINT "pay_beneficiary_name_match_chk" CHECK ("name_match_bp" BETWEEN 0 AND 10000),
  ADD CONSTRAINT "pay_beneficiary_verified_chk" CHECK ("status" NOT IN ('VERIFIED', 'REPLACED')
    OR "verified_at" IS NOT NULL),
  ADD CONSTRAINT "pay_beneficiary_replaced_chk" CHECK (("status" = 'REPLACED') = ("replaced_at" IS NOT NULL));

-- One verified payout account per person (schema §6.1)
CREATE UNIQUE INDEX "pay_beneficiary_verified_person_key" ON "app"."pay_beneficiary" ("person_id")
  WHERE "status" = 'VERIFIED';

ALTER TABLE "app"."pay_cash_confirmation"
  ADD CONSTRAINT "pay_cash_confirmation_stage_chk" CHECK ("stage" IN ('PICKUP', 'DELIVERY')),
  ADD CONSTRAINT "pay_cash_confirmation_amount_chk" CHECK ("amount_paise" > 0);

ALTER TABLE "app"."pay_dues_payment_link"
  ADD CONSTRAINT "pay_dues_payment_link_status_chk" CHECK ("status" IN ('OPEN', 'PAID', 'EXPIRED', 'CANCELLED')),
  ADD CONSTRAINT "pay_dues_payment_link_amount_chk" CHECK ("amount_paise" > 0),
  ADD CONSTRAINT "pay_dues_payment_link_ref_chk" CHECK ("ref" = 'link:' || "id"::text),
  -- A paid link records what was paid and when (also when paid after EXPIRED / CANCELLED, money spec §3)
  ADD CONSTRAINT "pay_dues_payment_link_paid_chk" CHECK ("status" <> 'PAID'
    OR ("paid_at" IS NOT NULL AND COALESCE("paid_amount_paise", 0) > 0));

-- One open dues link per person (schema §6.1)
CREATE UNIQUE INDEX "pay_dues_payment_link_open_person_key" ON "app"."pay_dues_payment_link" ("person_id")
  WHERE "status" = 'OPEN';

ALTER TABLE "app"."pay_payable_item"
  ADD CONSTRAINT "pay_payable_item_role_chk" CHECK ("person_role" IN ('TRAVELER', 'SENDER')),
  ADD CONSTRAINT "pay_payable_item_source_chk" CHECK ("source" IN ('EARNING', 'COMP_SHARE', 'DUES_FUNDED',
    'SENDER_COMPENSATION', 'CASH_REFUND', 'FEE_REVERSAL')),
  ADD CONSTRAINT "pay_payable_item_funding_chk" CHECK ("funding" IN ('ESCROW', 'MERCHANT')),
  ADD CONSTRAINT "pay_payable_item_status_chk" CHECK ("status" IN ('PENDING_WINDOW', 'ON_HOLD', 'ELIGIBLE',
    'IN_PAYOUT', 'PAID', 'VOID')),
  ADD CONSTRAINT "pay_payable_item_amount_chk" CHECK ("amount_paise" > 0),
  -- The contingent credit is set for DUES_FUNDED items, and only for them (schema §6.1)
  ADD CONSTRAINT "pay_payable_item_credit_chk" CHECK (("source" = 'DUES_FUNDED') = ("contingent_credit_id" IS NOT NULL));

ALTER TABLE "app"."pay_hold"
  ADD CONSTRAINT "pay_hold_type_chk" CHECK ("type" IN ('DISPUTE', 'RISK', 'RECONCILIATION', 'MANUAL',
    'EARLY_DELIVERY')),
  ADD CONSTRAINT "pay_hold_target_type_chk" CHECK ("target_type" IN ('BOOKING', 'PERSON', 'PAYABLE_ITEM')),
  ADD CONSTRAINT "pay_hold_placed_by_chk" CHECK ("placed_by_actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER')),
  ADD CONSTRAINT "pay_hold_released_by_chk" CHECK ("released_by_actor_type" IN ('USER', 'STAFF', 'RECIPIENT',
    'SYSTEM', 'PROVIDER')),
  -- A release names who released it, and only a release does
  ADD CONSTRAINT "pay_hold_release_chk" CHECK (("released_at" IS NULL) = ("released_by_actor_type" IS NULL));

-- Active holds per target (schema §6.1), and one active hold per owner reference (OP-5 d)
CREATE INDEX "pay_hold_active_target_idx" ON "app"."pay_hold" ("target_type", "target_id")
  WHERE "released_at" IS NULL;
CREATE UNIQUE INDEX "pay_hold_active_source_ref_key" ON "app"."pay_hold" ("type", "target_type", "target_id",
  "source_ref") WHERE "released_at" IS NULL AND "source_ref" IS NOT NULL;

ALTER TABLE "app"."pay_release_instruction"
  ADD CONSTRAINT "pay_release_instruction_kind_chk" CHECK ("kind" IN ('PLATFORM_SHARE', 'RETAINED', 'DEDUCTIONS')),
  ADD CONSTRAINT "pay_release_instruction_status_chk" CHECK ("status" IN ('PLANNED', 'SUBMITTED', 'DONE', 'FAILED',
    'UNKNOWN')),
  ADD CONSTRAINT "pay_release_instruction_amount_chk" CHECK ("amount_paise" > 0),
  ADD CONSTRAINT "pay_release_instruction_attempt_no_chk" CHECK ("attempt_no" >= 1),
  -- A booking's instruction names its booking; DEDUCTIONS names its payout instead (schema §6.1 `ref` forms)
  ADD CONSTRAINT "pay_release_instruction_owner_chk" CHECK (CASE WHEN "kind" = 'DEDUCTIONS'
    THEN "payout_id" IS NOT NULL AND "booking_id" IS NULL ELSE "booking_id" IS NOT NULL AND "payout_id" IS NULL END);

-- One PLATFORM_SHARE and one RETAINED instruction per booking (OP-5 e), and the resolve-unknown due index (§1.3a)
CREATE UNIQUE INDEX "pay_release_instruction_booking_kind_key" ON "app"."pay_release_instruction" ("booking_id",
  "kind") WHERE "kind" IN ('PLATFORM_SHARE', 'RETAINED');
CREATE INDEX "pay_release_instruction_due_idx" ON "app"."pay_release_instruction" ("status", "submitted_at")
  WHERE "status" IN ('UNKNOWN', 'FAILED');

ALTER TABLE "app"."pay_reconciliation_item"
  ADD CONSTRAINT "pay_reconciliation_item_type_chk" CHECK ("type" IN ('ORPHAN_CAPTURE', 'MISSING_AT_PROVIDER',
    'AMOUNT_MISMATCH', 'SETTLEMENT_PENDING', 'FEE_VARIANCE', 'STATUS_MISMATCH', 'ESCROW_RESIDUAL',
    'RETRIES_EXHAUSTED')),
  ADD CONSTRAINT "pay_reconciliation_item_status_chk" CHECK ("status" IN ('OPEN', 'RESOLVED')),
  -- The money row the item is about (OP-5 f): both or neither
  ADD CONSTRAINT "pay_reconciliation_item_target_type_chk" CHECK ("target_type" IN ('PAYMENT_ATTEMPT', 'REFUND',
    'RELEASE_INSTRUCTION', 'DUES_PAYMENT_LINK')),
  ADD CONSTRAINT "pay_reconciliation_item_target_chk" CHECK (("target_type" IS NULL) = ("target_id" IS NULL)),
  ADD CONSTRAINT "pay_reconciliation_item_resolved_chk" CHECK (("status" = 'RESOLVED') = ("resolved_at" IS NOT NULL));

-- A re-run updates the open item instead of adding a second one (OP-5 f)
CREATE UNIQUE INDEX "pay_reconciliation_item_open_ref_key" ON "app"."pay_reconciliation_item" ("type",
  "provider_ref") WHERE "status" = 'OPEN';

ALTER TABLE "app"."pay_person_fy_gross"
  -- Indian financial year, e.g. `2026-27` (architecture §8.15)
  ADD CONSTRAINT "pay_person_fy_gross_fy_chk" CHECK ("fy" ~ '^[0-9]{4}-[0-9]{2}$'),
  ADD CONSTRAINT "pay_person_fy_gross_gross_chk" CHECK ("gross_paise" >= 0);

ALTER TABLE "app"."pay_state_event"
  ADD CONSTRAINT "pay_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER'));

-- Ledger (schema §6.2; architecture §8.5) ------------------------------------------------------------------

ALTER TABLE "app"."ldg_account"
  ADD CONSTRAINT "ldg_account_code_chk" CHECK ("code" IN ('provider_escrow', 'provider_merchant_balance',
    'bank_operating', 'bank_reserve', 'traveler_dues_receivable', 'sender_dues_receivable', 'customer_funds_held',
    'traveler_earnings_pending', 'traveler_earnings_contingent', 'traveler_earnings_payable', 'sender_payable',
    'refunds_in_transit', 'payout_clearing', 'gst_payable', 'tds_payable', 'suspense', 'commission_revenue',
    'cancellation_fee_revenue', 'missed_handover_fee_revenue', 'bad_debt_recovery', 'gateway_fees',
    'compensation_expense', 'bad_debt_expense', 'compensation_recovery', 'owner_funding')),
  ADD CONSTRAINT "ldg_account_type_chk" CHECK ("type" IN ('ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE',
    'CONTRA_EXPENSE', 'EQUITY')),
  -- Sub-ledger scope (schema §6.2; money spec §4.1): per-booking accounts never name a party, per-party accounts
  -- never name a booking, global accounts name neither
  ADD CONSTRAINT "ldg_account_scope_chk" CHECK (CASE
    WHEN "code" IN ('customer_funds_held', 'provider_escrow') THEN "party_id" IS NULL
    WHEN "code" IN ('traveler_earnings_pending', 'traveler_earnings_contingent', 'traveler_earnings_payable',
      'sender_payable', 'traveler_dues_receivable', 'sender_dues_receivable') THEN "booking_id" IS NULL
    ELSE "party_id" IS NULL AND "booking_id" IS NULL END);

ALTER TABLE "app"."ldg_journal_entry"
  -- Architecture §8.5.4 (no E16, E18 or E19); E7, E23R and E25R are the reversal codes
  ADD CONSTRAINT "ldg_journal_entry_rule_chk" CHECK ("rule" IN ('E1', 'E2', 'E3', 'E4', 'E4f', 'E5', 'E6', 'E6d', 'E7',
    'E8', 'E9', 'E10', 'E11', 'E12', 'E13', 'E14', 'E15', 'E17', 'E20', 'E21', 'E22', 'E23', 'E23R', 'E24', 'E25',
    'E25R', 'E26', 'E27', 'E28', 'E29')),
  ADD CONSTRAINT "ldg_journal_entry_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER')),
  ADD CONSTRAINT "ldg_journal_entry_reverses_chk" CHECK ("reverses_entry_id" <> "id");

ALTER TABLE "app"."ldg_posting"
  -- No zero line (money spec §4.2)
  ADD CONSTRAINT "ldg_posting_amount_chk" CHECK ("amount_paise" <> 0);

ALTER TABLE "app"."ldg_dues_item"
  ADD CONSTRAINT "ldg_dues_item_role_chk" CHECK ("role" IN ('SENDER', 'TRAVELER')),
  ADD CONSTRAINT "ldg_dues_item_source_chk" CHECK ("source" IN ('CASH_COMMISSION', 'CANCELLATION_FEE',
    'MISSED_HANDOVER_FEE', 'COD_OUTBOUND', 'RETURN_LEG', 'COMPENSATION_RECOVERY', 'CASH_PRICE_BACK',
    'PAID_SHARE_RECOVERY', 'OTHER')),
  ADD CONSTRAINT "ldg_dues_item_amount_chk" CHECK ("amount_paise" > 0),
  -- Schema §6.2: paid and reversed never negative and never above the amount
  ADD CONSTRAINT "ldg_dues_item_paid_chk" CHECK ("paid_amount_paise" >= 0 AND "reversed_amount_paise" >= 0
    AND "paid_amount_paise" + "reversed_amount_paise" <= "amount_paise");

-- Outstanding items oldest first (allocation, dues age, ldg_v_party_dues; schema §6.2), and one E25 outbound item per
-- booking
CREATE INDEX "ldg_dues_item_outstanding_idx" ON "app"."ldg_dues_item" ("person_id", "created_at")
  WHERE "paid_amount_paise" + "reversed_amount_paise" < "amount_paise";
CREATE UNIQUE INDEX "ldg_dues_item_cod_outbound_booking_key" ON "app"."ldg_dues_item" ("booking_id")
  WHERE "source" = 'COD_OUTBOUND';

ALTER TABLE "app"."ldg_dues_allocation"
  ADD CONSTRAINT "ldg_dues_allocation_source_type_chk" CHECK ("source_type" IN ('LINK', 'PAYOUT_LEG',
    'COMPENSATION_NETTING')),
  ADD CONSTRAINT "ldg_dues_allocation_amount_chk" CHECK ("amount_paise" > 0),
  -- An undo marks the row reversed with its reversal journal (schema §6.2): both or neither
  ADD CONSTRAINT "ldg_dues_allocation_reversal_chk" CHECK (("reversed_at" IS NULL)
    = ("reversal_journal_entry_id" IS NULL));

ALTER TABLE "app"."ldg_contingent_credit"
  ADD CONSTRAINT "ldg_contingent_credit_status_chk" CHECK ("status" IN ('OPEN', 'PARTIALLY_FUNDED', 'FUNDED',
    'LAPSED')),
  ADD CONSTRAINT "ldg_contingent_credit_amount_chk" CHECK ("amount_paise" > 0),
  -- Schema §6.2
  ADD CONSTRAINT "ldg_contingent_credit_funded_chk" CHECK ("funded_amount_paise" BETWEEN 0 AND "amount_paise");

ALTER TABLE "app"."ldg_state_event"
  ADD CONSTRAINT "ldg_state_event_actor_type_chk" CHECK ("actor_type" IN ('USER', 'STAFF', 'RECIPIENT', 'SYSTEM',
    'PROVIDER'));

-- Integrity triggers (money spec §2.3; architecture §8.5.5) ------------------------------------------------

-- Append-only (platform spec §2.3)
CREATE TRIGGER "pay_provider_event_append_only" BEFORE UPDATE OR DELETE ON "app"."pay_provider_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "pay_provider_call_append_only" BEFORE UPDATE OR DELETE ON "app"."pay_provider_call"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "pay_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."pay_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "ldg_journal_entry_append_only" BEFORE UPDATE OR DELETE ON "app"."ldg_journal_entry"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "ldg_posting_append_only" BEFORE UPDATE OR DELETE ON "app"."ldg_posting"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();
CREATE TRIGGER "ldg_state_event_append_only" BEFORE UPDATE OR DELETE ON "app"."ldg_state_event"
  FOR EACH ROW EXECUTE FUNCTION app.plt_reject_change();

-- Balanced journals at commit: the postings of a journal sum to zero and there are at least two of them. Fired by
-- every posting (`ldg_journal_balanced`) and by the journal itself (`ldg_journal_entry_balanced`, so a journal with
-- no posting at all is refused too). Deferred, so the posting API may insert the lines one by one.
CREATE FUNCTION app.ldg_check_journal_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_journal uuid;
  v_count integer;
  v_sum numeric;
BEGIN
  IF TG_TABLE_NAME = 'ldg_posting' THEN
    v_journal := NEW.journal_entry_id;
  ELSE
    v_journal := NEW.id;
  END IF;
  SELECT count(*), COALESCE(sum(p.amount_paise), 0) INTO v_count, v_sum
    FROM app.ldg_posting p WHERE p.journal_entry_id = v_journal;
  IF v_count < 2 OR v_sum <> 0 THEN
    RAISE EXCEPTION 'ledger journal % is not balanced: % posting(s), sum %', v_journal, v_count, v_sum
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "ldg_journal_balanced" AFTER INSERT ON "app"."ldg_posting"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.ldg_check_journal_balanced();
CREATE CONSTRAINT TRIGGER "ldg_journal_entry_balanced" AFTER INSERT ON "app"."ldg_journal_entry"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.ldg_check_journal_balanced();

-- Chart of accounts (architecture §8.5.3; money spec §4.1): one global row per account. Per-party and per-booking
-- rows are created on first use by the posting API. Re-running inserts nothing.
INSERT INTO "app"."ldg_account" ("id", "updated_at", "code", "type")
SELECT gen_random_uuid(), now(), a.code, a.type
FROM (VALUES
  ('provider_escrow', 'ASSET'),
  ('provider_merchant_balance', 'ASSET'),
  ('bank_operating', 'ASSET'),
  ('bank_reserve', 'ASSET'),
  ('traveler_dues_receivable', 'ASSET'),
  ('sender_dues_receivable', 'ASSET'),
  ('customer_funds_held', 'LIABILITY'),
  ('traveler_earnings_pending', 'LIABILITY'),
  ('traveler_earnings_contingent', 'LIABILITY'),
  ('traveler_earnings_payable', 'LIABILITY'),
  ('sender_payable', 'LIABILITY'),
  ('refunds_in_transit', 'LIABILITY'),
  ('payout_clearing', 'LIABILITY'),
  ('gst_payable', 'LIABILITY'),
  ('tds_payable', 'LIABILITY'),
  ('suspense', 'LIABILITY'),
  ('commission_revenue', 'REVENUE'),
  ('cancellation_fee_revenue', 'REVENUE'),
  ('missed_handover_fee_revenue', 'REVENUE'),
  ('bad_debt_recovery', 'REVENUE'),
  ('gateway_fees', 'EXPENSE'),
  ('compensation_expense', 'EXPENSE'),
  ('bad_debt_expense', 'EXPENSE'),
  ('compensation_recovery', 'CONTRA_EXPENSE'),
  ('owner_funding', 'EQUITY')
) AS a(code, type)
ON CONFLICT ("code", "party_id", "booking_id") DO NOTHING;

-- Read view (schema §11; money spec §2.2): one row per person with outstanding dues. Outstanding per item = amount −
-- paid − reversed; items whose reversal is decided (`reversal_decided_at`) count as 0 (architecture §8.5.4).
-- Written-off items are included (PD-58) and also shown on their own.
CREATE VIEW "app"."ldg_v_party_dues" AS
SELECT d."person_id",
       COALESCE(sum(d."amount_paise" - d."paid_amount_paise" - d."reversed_amount_paise")
         FILTER (WHERE d."role" = 'SENDER'), 0)::bigint AS "sender_outstanding_paise",
       COALESCE(sum(d."amount_paise" - d."paid_amount_paise" - d."reversed_amount_paise")
         FILTER (WHERE d."role" = 'TRAVELER'), 0)::bigint AS "traveler_outstanding_paise",
       sum(d."amount_paise" - d."paid_amount_paise" - d."reversed_amount_paise")::bigint AS "total_outstanding_paise",
       COALESCE(sum(d."amount_paise" - d."paid_amount_paise" - d."reversed_amount_paise")
         FILTER (WHERE d."written_off_at" IS NOT NULL), 0)::bigint AS "written_off_outstanding_paise",
       min(d."created_at") AS "oldest_unpaid_at",
       count(*)::integer AS "open_item_count"
  FROM "app"."ldg_dues_item" d
 WHERE d."paid_amount_paise" + d."reversed_amount_paise" < d."amount_paise"
   AND d."reversal_decided_at" IS NULL
 GROUP BY d."person_id";

-- ---------------------------------------------------------------------------------------------------------
-- Grants (platform spec §2.2; money spec §2.3; checked for every table by test T-DB-03): no DELETE on any money
-- table; append-only tables SELECT, INSERT only
-- ---------------------------------------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON
  "app"."pay_payment_attempt", "app"."pay_refund", "app"."pay_beneficiary", "app"."pay_cash_confirmation",
  "app"."pay_dues_payment_link", "app"."pay_payable_item", "app"."pay_hold", "app"."pay_release_instruction",
  "app"."pay_reconciliation_item", "app"."pay_person_fy_gross", "app"."ldg_account", "app"."ldg_party_balance",
  "app"."ldg_dues_item", "app"."ldg_dues_allocation", "app"."ldg_contingent_credit"
  TO api_rw, worker_rw;

GRANT SELECT, INSERT ON
  "app"."pay_provider_event", "app"."pay_provider_call", "app"."pay_state_event", "app"."ldg_journal_entry",
  "app"."ldg_posting", "app"."ldg_state_event"
  TO api_rw, worker_rw;

GRANT SELECT ON "app"."ldg_v_party_dues" TO api_rw, worker_rw;
