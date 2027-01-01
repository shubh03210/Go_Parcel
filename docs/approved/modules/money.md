# GoParcel — Module Specification: `money` (payments, ledger, dues, payable items, holds, refunds, beneficiaries, reconciliation)

| | |
|---|---|
| Version | **1.9 — APPROVED** by the product owner with the P6-03 pull request (handover postings, custody specification OP-5, OP-6, OP-31: §1.2, §2.1, §2.4, new §4.6, §20.1, §22; v1.8 approved with the P5-10 pull request, archived unchanged at `docs/archive/modules/money_v1.8.md`) (screen details found while building §14, §14.1; v1.7 approved with the P5-09 pull request, archived unchanged at `docs/archive/modules/money_v1.7.md`) (reconciliation details found while building §13, §13.3; v1.6 approved with the P5-08 pull request, archived unchanged at `docs/archive/modules/money_v1.6.md`) (beneficiary details found while building §12, §12.3; v1.5 approved with the P5-07 pull request, archived unchanged at `docs/archive/modules/money_v1.5.md`) (dues details found while building §10, §10.9; v1.4 approved with the P5-06a pull request, archived unchanged at `docs/archive/modules/money_v1.4.md`) (release-instruction details found while building §9, §9.1; v1.3 approved with the P5-05 pull request, archived unchanged at `docs/archive/modules/money_v1.3.md`) (refund details found while building §7, §7.6; v1.2 approved with the P5-04 pull request, archived unchanged at `docs/archive/modules/money_v1.2.md`) (checkout and capture details found while building §6, §6.7; v1.1 approved with the P5-03 pull request, archived unchanged at `docs/archive/modules/money_v1.1.md`) (payment port details found while building §5; v1.0 approved 30 Dec 2026 at the P5 spec gate, pull request #70, archived unchanged at `docs/archive/modules/money_v1.0.md`) |
| Status | Approved; in force from `docs/approved/modules/`. OP-1 … OP-30 (§24) accepted as recommended (OP-1: payment vendor still open — P5 is built on the fake adapter; a Razorpay test-mode account is available for trials). [PROPOSED] values in §23 apply until the product owner changes them. Changes the open points make to other approved documents are written in the pull request of the task that needs them |
| Date | 1 Jan 2027 |
| Covers | Implementation Plan v1.16 tasks **P5-01** (money and ledger tables, `ldg_v_party_dues`), **P5-02** (ledger core, `ledger.balance-proof`), **P5-03** (payment port, fake adapter, provider truth, webhooks), **P5-04** (checkout, capture E1, automatic refund, `money.poll-pending`; the marketplace capture handler and `marketplace.sweep-payment-due`, §6.3–§6.4, a change proposal to the marketplace specification, **OP-3**), **P5-05** (refunds E10/E11, `money.resolve-unknown`), **P5-06** (payable items, holds, platform-share release instructions), **P5-06a** (release-instruction state machine, `money.sweep-release-instructions`), **P5-07** (dues, links, E14/E15/E21/E26/E27, `money.dues-age`, `money.writeoff-candidates`; completes the P3/P4 dues stubs), **P5-07a** (dues policy, `money.dues-policy`), **P5-08** (beneficiaries), **P5-09** (reconciliation `money.reconcile`, E24, E4f, E22), **P5-10** (backend of `/bookings/:id/pay*`, `/money/dues`, `/money/payout-account`), **P5-11** (ledger property tests and failure paths) |
| Sources | PRD v2.15 PAY-001 … PAY-010, LEDGER-001, KYC-004, BOOK-004, BOOK-005 (AAP rows), BR-06, BR-17, BR-31, BR-34, BR-38, BR-44, PD-07, PD-08, PD-13, PD-31, PD-34, PD-35, PD-44, PD-49, PD-56, PD-58, PD-59, §3.5 role matrix, Appendix A (`CFG-PAY-*`, `CFG-DUES-*`, `CFG-REFUND-*`, `CFG-*-WRITEOFF-*`, `CFG-UNKNOWN-MONEY-ALERT-MINUTES`, `CFG-SETTLEMENT-TOLERANCE-DAYS`, `CFG-PAYOUT-HOLD-*`, `CFG-TDS-ENABLED`), OQ-16, OQ-17, OQ-19; Architecture v1.31 §6.1–§6.3, §7.1, §7.2, §7.4, §7.5, §7.6, §7.7, §8.1, §8.5 (§8.5.1–§8.5.5), §8.6, §8.7, §8.8, §8.15, §9.1, §9.5, §10, §11.3, §11.4, §11.6, §18 (X-1, X-4, X-5), §19; Database Schema v1.11 §1.2, §1.3, §1.3a, §6.1, §6.2, §9, §10, §11; App Flow v1.11 §2.2, §3.3, §4, §6.9, §9, §10; Implementation Plan v1.16 §2, P5, P6-02, P7-02, P8-01 … P8-07, P9-03, P9-05, P11-02, §5; TRD v1.6 §3 (Money helper, TD-06), adapter rule (native `fetch`); platform specification v1.12 (`db`, `outbox`, `jobs`, `sweep`, `idempotency`, `crypto`, `approvals`, `switches`, `config`, `clock`, `rate-limit`, `errors`); access specification v1.11 §2, §10, §14 (`restrict`, `liftRestriction`, `otp.*`, `rematch.*`, `compareLegalName`, `markBeneficiaryChanged`); marketplace specification v1.1 §3, §6, §7, §13, §16, §18.3; shipments specification v1.6 §5.4; backoffice specification v1.3; comms specification v1.1 §3.4; code read for exact names: `apps/api/src/modules/money/{CLAUDE.md,money.module.ts,contracts/index.ts}`, `apps/api/src/platform/db/lock-order.ts`, `packages/contracts/src/{config,errors,events,env}.ts`, `apps/fake-providers/src/server.ts` |

---

## 0. How to read this specification

- This document **only adds detail** to the approved documents (architecture §19 step 1). Where an approved document already fixes a rule (posting rules E1 … E29, the allocation rule, the state machines, the lock order), this spec cites it and does not restate it.
- Anything that would **change** an approved document — including other modules' specifications — is listed in **§24 Open points** with a recommendation; "**Doc change**" names the document. Accepted points are written in the pull request of the task that needs them (CLAUDE.md lifecycle).
- "money" = `apps/api/src/modules/money/`, layer **L2**, owning `pay_` (domain folder `payments/`) and `ldg_` (`ledger/`) (arch §6.1). It may call only `platform` and `access` (arch §6.3). It **never reads or calls** `network`, `shipments`, `custody`, `marketplace`, `trust` or `backoffice`: those modules call money's contracts (§20.1) and money tells them things only through events. So every flow that needs a booking fact (status, deadline, parties) is a **marketplace** use case that passes the facts to money.
- Names in `code` that are states, errors, events, config keys or templates are defined **only** in `packages/contracts`. ✓ = already in an approved document or in code; every other name is **new** and listed in §21.
- Every amount is integer paise (`bigint` in ledger tables) and goes through the in-house `Money` helper (TRD TD-06: add, subtract, percentage half-up). Allocation proportions round **down** to the paisa (arch §8.5.4). Every time comes from the kernel `Clock`; provider times (`captured_at`) are stored as the provider reports them.
- Every mutation uses the kernel `idempotency`; every provider call happens **outside** a database transaction, after the row that names its reference has committed (arch §8.6), and is logged in `pay_provider_call`.
- **Payment vendor not chosen yet** (arch §18 X-1, PRD OQ-19). A Razorpay **test-mode** account exists for trying a real sandbox (its API answers); it is a candidate, not a decision. P5 is specified against a vendor-neutral port (§5) with a local **fake adapter** served by `apps/fake-providers` for CI and failure-path tests; the chosen vendor's adapter (Razorpay test mode can be used meanwhile) is a separate task (**OP-1**).
- **Payouts are not in P5.** `pay_payout`, `pay_payout_leg`, `pay_payout_item`, the payout run, netting (E5, E6, E6d, E7) and the payout-side failure classes are P8 (Plan P8-01 … P8-07). P5 builds everything they stand on.

---

## 1. Scope

### 1.1 In scope (P5)

| Area | Plan task | Delivered in P5 |
|---|---|---|
| Tables of Plan P5-01, state-event tables, view `ldg_v_party_dues`, chart-of-accounts seed (§2) | P5-01 | Full. `pay_person_fy_gross` created empty (written from P6-03); `pay_release_instruction.payout_id` without FK (added in P8-01) |
| Ledger core: posting API, rule builders, append-only and deferred-balance triggers, sub-ledger rules, party balance, `ledger.balance-proof` (§4) | P5-02 | Full. Builders for the rules P5 posts (E1, E4, E4f, E10, E11, E14, E15, E21, E22, E24, E26, E27 link form) plus the dues-charge entry point used by P6–P8 (§4.4) |
| Payment port, fake adapter, provider truth, amount/order check, webhooks (§5) | P5-03 | Full on the fake adapter; vendor adapter **OP-1** |
| Checkout, capture (E1), automatic refund, `money.poll-pending` (§6.1–§6.2, §6.5) | P5-04 [money] | Full |
| Capture handler AAP → CONFIRMED, `marketplace.sweep-payment-due`, checkout endpoint (§6.3–§6.4) | P5-04 [marketplace] | Full; `custody.createDelivery` still the P4 no-op until P6-02; written into the marketplace spec at approval (**OP-3**) |
| Refunds with UNKNOWN resolution and retry references, `money.resolve-unknown` (§7) | P5-05 | Full for refunds; payout legs join `resolve-unknown` in P8 |
| Payable items, holds (all types), platform-share and retained-fee release instructions (§8) | P5-06 | Commands and states full; first real callers P6–P8 |
| Release-instruction state machine and sweeper (§9) | P5-06a | Full (DEDUCTIONS instructions are planned by the P8 payout run) |
| Dues items, allocations, links, overpayment refund, contingent credits, ageing, write-off, revival (§10) | P5-07 | Full; real dues sources arrive with P6 (E8, E9) and P7 (E13, E23, E25); P5 seeds them through the posting API |
| Dues policy → `access.restrict` / `liftRestriction` (`DUES`) (§11) | P5-07a | Full |
| Beneficiaries (§12) | P5-08 | Full on the fake adapter |
| Reconciliation, reconciliation holds, E24, E4f, E22 reserve commands (§13) | P5-09 | Full except `ESCROW_RESIDUAL` (**OP-9**) |
| Endpoints and screen behaviour for `/bookings/:id/pay*`, `/money/dues`, `/money/payout-account` (§14, §15) | P5-10 | Full |
| Ledger property tests, failure paths, dues-policy tests, concurrency capture vs expiry (§22) | P5-11 | Full |

### 1.2 Out of scope here

| Item | Where |
|---|---|
| Payout run, statements, legs, netting (E5, E6, E6d, E7, E27 netting form), payout-leg UNKNOWN, `money.payout-run`, `GET /me/earnings`, `GET /me/payouts*`, `/money`, `/money/payouts/:id` | P8-01 … P8-07 |
| Cash confirmation, E8/E9, E2 at the normal online delivery and `pay_person_fy_gross` (`pay_cash_confirmation` is created here, empty) | P6-03 (marketplace pickup and delivery; contracts §4.6, custody specification OP-5) |
| Cancellation money (E10 + E12, E13), outcomes (E2 at outcomes, E3, E17, E20, E25, E28), E23/E23R/E25R | P7-02, P7-03 (call §4.4, §4.6, §7, §8 contracts) |
| Dispute and risk holds, compensation netting | P8 (call §8.2) |
| Payment-window extension (SUP-002), manual refunds outside the rules (`CFG-REFUND-2P-LIMIT`), suspense clearing, staff screens for holds, reconciliation, write-offs, reserve | P9-03, P9-05 (P5 ships the contracts and approval handlers, **OP-8**) |
| Tax withholding (`WithholdingPolicy`, PAN), invoices | P8 (hook, `CFG-TDS-ENABLED` false); CA [EXTERNAL] (arch X-4) |
| Live payment provider end to end | P11-02 |
| Point-in-time-restore replay runbook (arch §8.6 last paragraph) | P10 (operations) |

### 1.3 Dependencies

| Needs | From | Used for |
|---|---|---|
| `restrict`, `liftRestriction` ✓ (actor SYSTEM, reason `DUES`); `getUserStatus` / `idn_v_user_status` ✓ (`open_reasons`); `otp.issue` / `otp.consume` ✓ (`BENEFICIARY_CHANGE`); `rematch.start` / `rematch.submit` ✓ (`BENEFICIARY_REMATCH`); `compareLegalName` ✓; `markBeneficiaryChanged` ✓; `getKycStatus` ✓ | access spec §14 | dues policy, beneficiaries |
| Kernel `db` (`tx`, `lockSet` with the money ranks ✓ already in `lock-order.ts`), `outbox`, `jobs`, `sweep` (`plt_sweep_lease`), `idempotency`, `crypto` (envelope encryption, AAD), `approvals` (two-person), `config`, `clock`, `rateLimit`, `errors`, `metrics`, `logging` | platform spec v1.12 | throughout |
| Raw-body webhook support (`platform/messaging/raw-body.ts`, `@Public()`, `@IdempotencyExempt`) ✓ | platform spec §4, §14.8 | §5.5 |
| `adm_pending_approval` store ✓ (backoffice) | backoffice spec | write-off, reserve |
| Review-item framework ✓ (new type **OP-14**) | backoffice spec §2–§5 | beneficiary name review |
| `apps/fake-providers` server ✓ | Plan P1-03 | fake adapter (§5.3) |

### 1.4 What exists today (P3/P4 skeleton)

`money.module.ts` provides only `MoneyDues` (`contracts/index.ts`): `hasUnpaidSenderDues(userId)` (always `false`) and `cashThrottled(travelerIds)` (always ∅). No `pay_` or `ldg_` table exists. Lock ranks 10–18 for every money table are already in `lock-order.ts`. All money config keys of Appendix A are in `config.ts` except `CFG-DUES-LINK-TTL` (**OP-7**). Comms and marketplace already consume `marketplace.booking.confirmed` (cash). P5-07 replaces the two stubs; the contract signatures do not change.

---

## 2. Database (P5-01)

### 2.1 Tables

Every table and column is as Database Schema §6.1 / §6.2 ✓, with the conventions of schema §1.2 (std = `id`, `created_at`, `updated_at`, `version`; append = no update). Only the differences are written here.

| Table | P5 detail beyond schema §6 |
|---|---|
| `pay_payment_attempt` | `provider` = adapter name (`fake`, later the vendor's). Partial UNIQUE `(booking_id) WHERE status IN ('CREATED','PENDING')` (**OP-5**; schema has `PENDING` only). Due index `(status, created_at) WHERE status IN ('CREATED','PENDING')` for `poll-pending` |
| `pay_provider_event` | `payload_enc` encrypted, AAD `pay_provider_event.payload_enc:<id>`; `refs text[]` (the GoParcel references the event names, extracted by the adapter; no personal data) — **OP-5** column addition |
| `pay_provider_call` | as schema; written in its own short transaction after the call |
| `pay_refund` | `ref` = `refund:<id>:<attempt_no>`, `attempt_no` from 1 (**OP-22**). Due index `(status, submitted_at) WHERE status IN ('UNKNOWN','FAILED','SUBMITTED')`. `payer_person_id` NULL FK → `idn_user` (P5-05, §7.6: who the money goes back to; schema v1.15) |
| `pay_beneficiary` | `details_enc` AAD `pay_beneficiary.details_enc:<id>`; `name_at_bank_enc` AAD `pay_beneficiary.name_at_bank_enc:<id>`; `masked` = UPI `ab****@okbank` / bank `XXXXXX1234 · IFSC HDFC0…`; `name_match_bp` = 10 000 on `MATCH`, 0 on `MISMATCH` (access returns a verdict, not a score) |
| `pay_cash_confirmation` | created empty; written from P6-03 through `MoneyCash` (§4.6) |
| `pay_dues_payment_link` | `checkout_url text NULL` (non-personal, needed to re-show an open link) — **OP-5** column addition |
| `pay_payable_item` | as schema; `eligible_at` is set when the item's window has passed (also while ON_HOLD), which decides where a released item returns (§8.1) |
| `pay_hold` | `source_ref text NULL` + partial UNIQUE `(type, target_type, target_id, source_ref) WHERE released_at IS NULL AND source_ref IS NOT NULL` so owners place their hold idempotently (e.g. `recon:<itemId>`, `dispute:<id>`) — **OP-5** |
| `pay_release_instruction` | `payout_id` no FK until P8-01. Partial UNIQUE `(booking_id, kind) WHERE kind IN ('PLATFORM_SHARE','RETAINED')` (the `ref` changes on retry, so it cannot carry this uniqueness) — **OP-5** |
| `pay_reconciliation_item` | `type` adds `RETRIES_EXHAUSTED` (**OP-6**); `target_type`, `target_id` (attempt, refund, release instruction, link) — **OP-5**; partial UNIQUE `(type, provider_ref) WHERE status = 'OPEN'` so a re-run updates instead of duplicating |
| `pay_person_fy_gross` | created empty; written from P6-03 through `MoneyTax.addGross` (§4.6): `gross_paise` adds the traveler's earning E per earning event (CA to confirm before Stage P; recomputable from the ledger if the CA chooses the price P), `fy` from the server verification time in IST (`2026-27` = 1 Apr 2026–31 Mar 2027) (custody specification OP-6) |
| `pay_state_event`, `ldg_state_event` | schema §1.3 state-history format (`aggregate_type`, `aggregate_id`, `from_status`, `to_status`, `cause`, `actor_type`, `actor_id`) for attempts, refunds, payable items, release instructions, links, beneficiaries, reconciliation items / dues items (write-off, reversal decided), contingent credits |
| `ldg_account`, `ldg_journal_entry`, `ldg_posting`, `ldg_party_balance`, `ldg_dues_item`, `ldg_dues_allocation`, `ldg_contingent_credit` | exactly schema §6.2 (all rule codes E1 … E29, E4f, E6d, E23R, E25R in the CHECK from P5-01) |

### 2.2 View `ldg_v_party_dues` (`kind: view` in `raw-objects.yaml`)

One row per person with outstanding dues > 0. Outstanding per item = `amount − paid − reversed`; items with `reversal_decided_at` set count as 0 (arch §8.5.4).

| Column | Meaning |
|---|---|
| `person_id` | |
| `sender_outstanding_paise`, `traveler_outstanding_paise`, `total_outstanding_paise` | by role and total; **written-off items included** (PD-58) |
| `written_off_outstanding_paise` | the part of the total that is written off (screens, finance) |
| `oldest_unpaid_at` | `min(created_at)` of items with outstanding > 0 |
| `open_item_count` | |

Backed by the schema index `(person_id, created_at) WHERE paid + reversed < amount`. Readers: `MoneyDues` reads (§10.2), `money.dues-policy`, `money.dues-age`.

### 2.3 Integrity objects and grants

| Object | Rule |
|---|---|
| `ldg_journal_entry`, `ldg_posting`, `pay_provider_event`, `pay_provider_call`, state-event tables | Trigger rejects `UPDATE` / `DELETE`; runtime roles `SELECT, INSERT` only (arch §8.5.5) |
| `ldg_journal_balanced` | `DEFERRABLE INITIALLY DEFERRED` constraint trigger on `ldg_posting`: Σ `amount_paise` per `journal_entry_id` = 0 at commit; a journal with fewer than two postings is rejected |
| `ldg_party_balance` | updated only by the posting API in the posting transaction; never written by SQL elsewhere |
| Every other money table | platform defaults (`SELECT, INSERT, UPDATE`); no `DELETE` |
| Orphan checks (`platform.orphan-check`) | `money.attempt-booking`, `money.refund-booking`, `money.payable-booking`, `money.release-booking`, `money.recon-booking` (FK-less `booking_id` → `bkg_booking`), `money.refund-approval` (→ `adm_pending_approval`) (schema §9.2) |

### 2.4 Lock order

Ranks ✓ (arch §7.2, `lock-order.ts`): 10 `pay_payment_attempt` → 10.1 `pay_cash_confirmation` → 11 `pay_refund` → 12 `pay_payable_item` → 13 `pay_hold` → 14 `pay_payout` … 14.3 `pay_release_instruction` → 15 `pay_dues_payment_link` → 16 `ldg_dues_item` → 16.1 `ldg_dues_allocation` → 17 `ldg_contingent_credit` → 17.5 `pay_person_fy_gross` (v1.9, custody specification OP-6; arch §7.2) → 18 `ldg_party_balance` (ascending `account_id`, always last). `pay_beneficiary` and `pay_reconciliation_item` are changed by single-row conditional updates and take no rank. Flows that start from a lower-ranked row (provider event, link payment, release status) read ids unlocked, lock in order, re-read and retry up to 3 times on change (arch §7.2).

---

## 3. State machines (arch §7.1)

Every transition is a conditional `UPDATE … WHERE id = :id AND status = :from`, one state-event row and (where listed) one outbox event in the same transaction. Transition tables live in `packages/contracts` (`PAYMENT_ATTEMPT_TRANSITIONS`, `REFUND_TRANSITIONS`, `PAYABLE_ITEM_TRANSITIONS`, `RELEASE_INSTRUCTION_TRANSITIONS`, `DUES_LINK_TRANSITIONS`, `CONTINGENT_CREDIT_TRANSITIONS`, `BENEFICIARY_TRANSITIONS`, new).

| Aggregate | Transitions | Built in |
|---|---|---|
| Payment attempt ✓ | `CREATED → PENDING` (order created); `PENDING → SUCCEEDED \| FAILED \| EXPIRED`; `CREATED → SUCCEEDED \| FAILED \| EXPIRED` (provider truth reached before the order id was stored); `FAILED → SUCCEEDED`, `EXPIRED → SUCCEEDED` (late success, PAY-002) | P5-04 |
| Refund ✓ | `REQUESTED → SUBMITTED`; `SUBMITTED → SUCCEEDED \| FAILED \| UNKNOWN`; `UNKNOWN → SUCCEEDED \| FAILED` (and resubmission with the same ref keeps UNKNOWN); `FAILED → SUBMITTED` (new attempt, new ref) while `attempt_no < CFG-REFUND-RETRIES`; `FAILED → SUCCEEDED` (success reported later on an earlier ref, §7.6) | P5-05 |
| Payable item ✓ | `[*] → PENDING_WINDOW \| ELIGIBLE \| ON_HOLD`; `PENDING_WINDOW → ELIGIBLE`; `PENDING_WINDOW \| ELIGIBLE → ON_HOLD`; `ON_HOLD → PENDING_WINDOW \| ELIGIBLE` (by `eligible_at`); `PENDING_WINDOW \| ON_HOLD \| ELIGIBLE → VOID`; `ELIGIBLE → IN_PAYOUT → PAID`, `IN_PAYOUT → ELIGIBLE` (P8) | P5-06 (P8 the payout rows) |
| Release instruction ✓ | `PLANNED → SUBMITTED → DONE \| FAILED \| UNKNOWN`; `UNKNOWN → DONE \| FAILED` (and resubmission with the same ref keeps UNKNOWN); `FAILED → SUBMITTED` while `attempt_no < CFG-REFUND-RETRIES`; `FAILED → DONE` (success reported later on an earlier ref, §9.1) | P5-06a |
| Dues payment link ✓ | `OPEN → PAID \| EXPIRED \| CANCELLED`; `EXPIRED \| CANCELLED → PAID` (paid anyway; the money is applied, §10.5) | P5-07 |
| Contingent credit ✓ | `OPEN → PARTIALLY_FUNDED → FUNDED`; `OPEN \| PARTIALLY_FUNDED → LAPSED` (E26); `LAPSED → PARTIALLY_FUNDED \| FUNDED` (E27 revival); `reversed_at` set by E23R/E25R (P7) | P5-07 |
| Beneficiary | `PENDING → VERIFIED \| FAILED`; `VERIFIED → REPLACED` (a newer one verified) | P5-08 |
| Reconciliation item ✓ | `OPEN → RESOLVED`; an item RESOLVED is never reopened for the same `(type, provider_ref)` (§13.3) | P5-09 |

---

## 4. Ledger core (P5-02; LEDGER-001, arch §8.5)

### 4.1 Accounts

- **Seed (migration):** one global row per chart account of arch §8.5.3 (`party_id` and `booking_id` NULL), with `type`. Per-party and per-booking rows (schema §6.2 sub-ledger rules) are created on first use by `INSERT … ON CONFLICT (code, party_id, booking_id) DO NOTHING` inside the posting transaction.
- **Account codes** are a contracts enum `LEDGER_ACCOUNTS` with their type and scope (`GLOBAL`, `PER_PARTY`, `PER_BOOKING`); the posting API refuses a line whose scope does not match its account (unit-tested).

### 4.2 Posting API (`MoneyLedger.post`, internal to money; the external entry points are §4.4 and the module contracts)

`post({ rule, cause: { type, id }, actor: { type, id }, providerRef?, reversesEntryId?, occurredAt, lines: [{ account, partyId?, bookingId?, amountPaise }] })` on the caller's transaction:
1. Validate: rule in `LEDGER_RULES`; ≥ 2 lines; Σ = 0 (also enforced by the deferred trigger); scopes match; no zero line.
2. Resolve account ids (insert missing sub-ledger rows).
3. Insert `ldg_journal_entry` + `ldg_posting` rows (signed: debit +, credit −).
4. For sub-ledger accounts only: lock `ldg_party_balance` rows ascending `account_id` (rank 18, **last** in the transaction), upsert `balance_paise += Σ`, `version + 1`.
5. Return `journalEntryId`.

**Exactly once.** A posting is made only inside the transaction whose conditional state transition wins (attempt → SUCCEEDED, refund → SUCCEEDED, link → PAID, …), so a redelivered event or a retried sweep finds the state already moved and posts nothing. E25's own key is the schema's partial unique on `ldg_dues_item` (P7). No separate journal idempotency key (**OP-27**, minor).

### 4.3 Rule builders (`ledger/domain/rules.ts`, pure)

One function per rule returning the lines of arch §8.5.4 for given amounts and parties. P5 implements and unit-tests: **E1, E4, E4f, E10, E11, E14, E15, E21, E22 (fund and top-up), E24, E26, E27 (link form)**; the remaining rules are added by the tasks that post them (Plan test gate: every rule used has a unit test, all by P9). Reversal journals follow arch §8.5.4 "Reversal journals" (own codes for E7/E23R/E25R; otherwise the reversed rule's code + `reverses_entry_id`).

### 4.4 Dues charge entry point (`MoneyLedger.postDuesCharge`, contract)

The one way other modules create dues (and the way P5 tests seed them, Plan P5 exit). On the caller's transaction:

`postDuesCharge({ rule: E8|E9|E13|E17|E20|E23|E25, personId, role, source, bookingId?, amountPaise, creditLines, contingent?: { travelerId, amountPaise }, cause, actor })`
1. Insert `ldg_dues_item` (rank 16) with `journal_entry_id`; optional `ldg_contingent_credit` OPEN (rank 17) linked to it.
2. Post the journal: Dr `<role>_dues_receivable` (person) `amountPaise`; Cr `creditLines` (rule-specific, built by the caller's rule builder) and `traveler_earnings_contingent` (traveler) for the contingent share.
3. Outbox `money.dues.changed { personId }` ✓ and `money.dues.item_created { personId, duesItemId, role, source, amountPaise }` (new, **OP-11**).

A test-only seeding helper (`test/support/money.ts`) calls the same contract with rule `E23`-shaped lines; it is never exposed over HTTP.

### 4.5 `ledger.balance-proof` (nightly 03:00 IST [PROPOSED])

In one `READ ONLY` transaction: (a) for every `ldg_party_balance` row, `balance_paise = Σ postings` of its account; (b) Σ of all postings = 0; (c) no `ldg_dues_item` breaks `paid = Σ active allocations`; (d) `funded_amount ≤ amount` and funded ≤ proportional share of paid (contingent ≤ paid, arch §8.5.5). Any difference → P1 alert (error log with counts and up to 5 ids, Sentry, metric `ledger.balance_proof.failures_total{check}`). Never corrects anything.

### 4.6 Contracts for the handover postings (P6-03; custody specification §6, OP-5, OP-6)

Called by marketplace in the pickup, delivery and cash-received transactions; all on the caller's transaction.

| Contract | Behaviour |
|---|---|
| `MoneyCash.recordConfirmation({ deliveryId, stage, amountPaise, confirmedBy })` → `{ confirmationId, confirmedAt, created }` | Inserts `pay_cash_confirmation` at rank 10.1; UNIQUE `(delivery_id, stage)` ✓ makes a repeat return the existing row (`created: false`) |
| `MoneyCash.lockConfirmation(deliveryId, stage)` | The row locked at rank 10.1, or `null` (the caller answers `CASH_NOT_CONFIRMED`) |
| `MoneyLedger.postOnlineEarning({ bookingId, travelerId, pricePaise, commissionPaise, gstPaise, earningPaise, cause, actor, grossEarningAt? })` → `{ journalEntryId, payableItemId }` | E2: Dr `customer_funds_held` P; Cr `traveler_earnings_pending` E (traveler), `commission_revenue` C, `gst_payable` G (P = E + C + G checked). Then one ESCROW `EARNING` payable item (person role TRAVELER) PENDING_WINDOW through `MoneyPayables.create` ✓ with that journal entry (ON_HOLD when a hold is active, §8.1). E2 at outcomes stays P7 |
| `MoneyLedger.postDuesCharge` (§4.4) | Gains optional `grossEarning: { amountPaise, at }` — the charged traveler's earning event (E8, E9) |
| `MoneyTax.addGross(personId, amountPaise, at)` | Upserts `pay_person_fy_gross (person_id, fy)` at rank 17.5, `fy` from `at` in IST |

The posting contracts call `MoneyTax.addGross` inside the journal's lock window — after dues items and contingent credits, before the party balances (rank 18) — so callers pass `grossEarning` / `grossEarningAt` rather than calling `addGross` after a posting. Exactly once: the caller runs them only in the transaction that wins the stage transition; partial UNIQUE `ldg_dues_item(booking_id) WHERE source = 'CASH_COMMISSION'` (schema §6.2, custody specification OP-31) backs E8 / E9.

---

## 5. Payment port and adapters (P5-03; arch §8.5.2, §8.6)

### 5.1 Port `PaymentProvider` (`payments/infrastructure/provider/port.ts`)

Operations exactly as arch §8.6 ✓, plus one pure helper (**OP-1** doc change): `checkoutDescriptor(order, returnUrl)` → `{ kind: 'REDIRECT', url }` (how the browser reaches the provider's hosted checkout; no third-party script on our pages, **OP-16**).

| Operation | Called by | Reference |
|---|---|---|
| `createOrder(ref, amount, expiresAt)`, `fetchOrderByRef(ref)`, `fetchPayment(id)` | checkout, provider truth | `order:<attemptId>` |
| `refund(ref, paymentId, amount)`, `fetchRefundByRef(ref)` | refunds | `refund:<refundId>:<n>` |
| `transferHeld(ref, destination, amount)`, `fetchTransferByRef(ref)` | release instructions (P5), payout ESCROW legs (P8) | `release:<bookingId>:<kind>[:<n>]` |
| `payout(ref, beneficiary, amount)`, `fetchPayoutByRef(ref)` | P8 only (implemented in the fake adapter in P5 for the contract test) | `payout:<id>:<funding>` |
| `createPaymentLink(ref, amount, expiresAt)`, `cancelPaymentLink(ref)`, `fetchPaymentLink(ref)` | dues | `link:<linkId>` |
| `validateBeneficiary(details)`, `registerPayee(person, beneficiary)` + `capabilities()` → `{ payeeRegistrationRequired }` (v1.1: a call, so the fake's toggle reaches the API, OP-25) | beneficiaries | — / `payee:<beneficiaryId>` |
| `fetchSettlementReport(date)`, `fetchPayoutReport(date)` | reconciliation | — |
| `verifyWebhook(raw, headers)` → `{ valid, eventId, eventType, refs[] }` | webhook | — |

**Result shape.** Every call returns `{ outcome: 'OK' | 'FAILED' | 'TIMEOUT' | 'NOT_FOUND', data?, failureCode?, httpStatus, durationMs }`. Classification: network error, timeout (`PAYMENT_PROVIDER_TIMEOUT_MS` [PROPOSED 10 s]), 5xx, 429 → `TIMEOUT` (the caller treats the result as unknown); a provider answer that nothing moved → `FAILED`; a fetch with no such reference → `NOT_FOUND`. Adapters are thin native-`fetch` clients (TRD), never an SDK unless the vendor requires it.

### 5.2 Configuration (env schema, `packages/contracts/src/env.ts`)

`PAYMENT_ADAPTER` (enum `fake`; the vendor's name is added by its adapter task, **OP-1**), `PAYMENT_BASE_URL`, `PAYMENT_API_KEY_ID`, `PAYMENT_API_KEY_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `PAYMENT_RETURN_BASE_URL` (web origin for checkout return). `fake` refused outside `local`/`ci` (fake-providers never runs in dev, staging or production), and so are the fixed fake values; in `local`/`ci` empty values mean `fake` with those values. With an adapter set outside `local`/`ci` every other key is required (`PAYMENT_WEBHOOK_SECRET`: API only). **v1.1 (P5-03, for product-owner review):** until the vendor adapter exists (**OP-1**) `PAYMENT_ADAPTER` cannot be "required" outside `local`/`ci` without stopping dev and staging, so there an empty value means *no payment provider configured*: every port call answers `TIMEOUT` (checkout → `PAYMENT_UNAVAILABLE`), every webhook 404. The vendor adapter task makes it required. `.env.example` gets the keys with fake values.

### 5.3 Fake adapter (`apps/fake-providers`, provider path `/payments/…`)

Behaves like a vendor that meets every §8.5.2 hard criterion, in memory:

| Endpoint | Behaviour |
|---|---|
| `POST /payments/orders`, `GET /payments/orders?ref=` | create (idempotent by `ref`, returns the same order) / fetch order with its payments |
| `GET /payments/checkout/<orderId>` | minimal HTML page with **Pay** and **Fail** buttons (test hook); Pay → payment captured (`captured_at` = fake clock), signed webhook to `PAYMENT_WEBHOOK_URL`, redirect to the return URL |
| `POST /payments/refunds`, `GET /payments/refunds?ref=` | refund idempotent by `ref`; settles after a configurable delay |
| `POST /payments/transfers`, `GET /payments/transfers?ref=`; `POST /payments/payouts`, `GET /payments/payouts?ref=` | as above |
| `POST /payments/links`, `POST /payments/links/<ref>/cancel`, `GET /payments/links?ref=`, `GET /payments/links/<ref>/pay` (test page) | links with fixed amount and expiry; paying a cancelled or expired link is possible (to test overpayment) |
| `POST /payments/beneficiaries/validate`, `POST /payments/payees` | validation returns a `nameAtBank` from a fixed table keyed by the test account number (`…0001` matches the stub KYC name, `…0002` mismatches, `…0009` invalid) |
| `GET /payments/reports/settlement?date=`, `/payments/reports/payouts?date=` | rows for that day's captures, refunds, transfers, link payments, with fees (fixed 2 % on captures) |
| Control: `POST /__payments/next-responses` | queue answers per operation (`TIMEOUT`, 5xx, `FAILED`, delay) |
| Control: `POST /__payments/simulate` | `{ orderRef, outcome: CAPTURE\|FAIL\|EXPIRE, capturedAt?, amountPaise? }` — late captures, amount mismatch, captures with no GoParcel order (orphans) |
| Control: `POST /__payments/webhooks/replay`, `POST /__payments/settlement-rows` | duplicate or out-of-order webhooks; extra / missing / altered report rows for reconciliation tests |
| Control: `POST /__payments/capabilities` | toggle `payeeRegistrationRequired` |
| Control (v1.1, test support): `POST /__payments/config`, `POST /__payments/reset`, `GET /__payments/webhooks` | webhook URL and secret, settle delay, fake clock, the `…0001` name; clear all state; the log of signed webhooks sent |

Webhooks are signed `X-Fake-Signature: sha256=<HMAC-SHA256(raw body, PAYMENT_WEBHOOK_SECRET)>`. One shared test helper builds signed bodies.

### 5.4 Provider truth (arch §8.6)

A webhook or poll only names an object. `applyAttemptStatus(attemptId)`, `applyRefundStatus(refundId)`, `applyReleaseStatus(instructionId)`, `applyLinkStatus(linkId)` each **fetch by reference** and apply the provider's current status with a conditional transition. Fetch result `TIMEOUT` → nothing changes (retried by the next poll or sweep).

### 5.5 Webhook (`POST /api/v1/webhooks/{provider}`, `api.<domain>`)

`@Public()`, `@IdempotencyExempt('provider webhook, deduplicated by (provider, event_id)')`, raw body:
1. `{provider}` ≠ the configured adapter → 404. `verifyWebhook` invalid → **401**, nothing stored, `money.webhook_total{outcome=INVALID}`.
2. One transaction: `INSERT pay_provider_event … ON CONFLICT (provider, event_id) DO NOTHING`; when inserted, outbox `money.provider_event.received { providerEventId }` (own event). Commit → **200** (duplicates → 200, no second outbox row).
3. Database unavailable or busy → **503** (`SERVICE_UNAVAILABLE`) so the provider retries (arch §8.6).
4. Handler `money.apply-provider-event`: for each ref in `refs`, dispatch by prefix (`order:` → §6.2, `refund:` → §7.3, `release:` → §9, `link:` → §10.5; `payout:` ignored until P8) and set `processed_at` (v1.1: the one change the append-only table allows, set once from NULL; schema v1.13). An unknown ref is logged (no personal data) and left to reconciliation (`ORPHAN_CAPTURE`).

---

## 6. Checkout and capture (P5-04; PAY-001, PAY-002, PAY-005, PD-08, PD-31, BR-06)

### 6.1 Start checkout — `POST /bookings/{id}/payments` (marketplace controller, money contract; **OP-3**)

Marketplace part (money may not read bookings):
1. Booking visible to the actor as **sender**, else `NOT_FOUND`.
2. Status `PAYMENT_EXPIRED`, or AAP with `now ≥ payment_due_at` → `PAYMENT_WINDOW_CLOSED`; any other status ≠ AAP → `STATE_CONFLICT` (`currentStatus`).
3. **No switch check** and no account check: a booking already AAP may complete checkout when `SWITCH-PAY-ONLINE` was paused afterwards (BR-44, Plan P5-04). (A restricted or suspended sender's AAP bookings were already cancelled by the P4 cascade.)
4. Transaction A: booking (rank 4, `FOR UPDATE`, serialises checkouts of one booking) → `MoneyCheckout.prepare({ bookingId, payerId, amountPaise: price_paise, expiresAt: payment_due_at })`:
   - lock the booking's attempts (rank 10); a CREATED or PENDING attempt with the same `expires_at` → return it;
   - otherwise insert attempt CREATED, `provider_order_ref = order:<attemptId>`, `expires_at = payment_due_at` (provider order expiry = deadline, arch §8.6).
5. Outside any transaction (money `MoneyCheckout.ensureOrder(attemptId)`): CREATED → `createOrder`; `TIMEOUT` → `fetchOrderByRef` before anything else (one attempt never has two live orders); still unknown → **503 `PAYMENT_UNAVAILABLE`** (attempt stays CREATED; the next call retries with the same ref, vendor criterion 4).
6. Transaction B: attempt CREATED → PENDING with `provider_order_id` (conditional; a lost race returns the winner's state).
7. Response `201` (new attempt) / `200` (existing): `{ attemptId, status, amountPaise, expiresAt, checkout: { kind: 'REDIRECT', url } }` (`checkoutDescriptor` with return URL `/bookings/:id/pay/status`).

A FAILED attempt (sender's payment declined) lets the next call create a new attempt while the window is open (PAY-001 "retry allowed within the window"). Rate limit `CHECKOUT_RATE_LIMIT` [PROPOSED 10 per booking per hour].

### 6.2 Apply provider status to an attempt (money; webhook, poll, sweep)

`applyAttemptStatus(attemptId)`: fetch the order by reference (outside a transaction), then:

| Provider says | Check | Effect (transaction: attempt rank 10 → [ledger]) |
|---|---|---|
| captured | amount = `amount_paise` **and** order ref = `order:<attemptId>` | attempt → SUCCEEDED (from CREATED, PENDING, FAILED or EXPIRED), `captured_at` (provider), `provider_payment_id`; post **E1** (Dr `provider_escrow`(booking) P / Cr `customer_funds_held`(booking) P); outbox `money.attempt.captured { attemptId, bookingId, amountPaise, capturedAt }` ✓ |
| captured | amount or order differs | attempt → FAILED (`failure_code = AMOUNT_MISMATCH`); `AMOUNT_MISMATCH` reconciliation item; **E24** for the provider amount (Dr global `provider_escrow` / Cr `suspense`); never confirms (arch §8.6). The sender may pay again |
| failed | — | CREATED/PENDING → FAILED (`failure_code`) |
| expired | — | CREATED/PENDING → EXPIRED |
| pending / TIMEOUT | — | nothing |

Only the transaction that wins the SUCCEEDED transition posts and emits, so the capture event exists at most once per attempt.

### 6.3 Capture handler — `marketplace.confirm-on-capture` (marketplace; on `money.attempt.captured`)

Locks (arch §7.2 "Payment captured", marketplace part): shipment → booking → trip (share) → [delivery insert: `custody.createDelivery`, no-op until P6-02] → payment_attempt (rank 10, through `MoneyCheckout.lockAttempt`).

| Booking state | Decision |
|---|---|
| AAP and `captured_at ≤ payment_due_at` | → CONFIRMED, `confirmed_at = now`, `confirmed_attempt_id = attemptId` (**OP-4**); `custody.createDelivery`; `shipments` stays LOCKED; outbox `marketplace.booking.confirmed { …, paymentMethod: 'ONLINE' }` ✓ |
| CONFIRMED and `confirmed_attempt_id = attemptId` | no-op (the sweep confirmed it first, §6.4 step 3) |
| AAP with `captured_at > payment_due_at` | `MoneyRefunds.createAutomatic(attemptId, 'LATE_CAPTURE')`; booking untouched (the sweep expires it) |
| CONFIRMED by another attempt | `createAutomatic(attemptId, 'DUPLICATE_CAPTURE')` |
| any other (cancelled, PAYMENT_EXPIRED, …) | `createAutomatic(attemptId, 'BOOKING_NOT_AWAITING_PAYMENT')` |

`createAutomatic` (§7.1) is safe to call twice: the partial unique `pay_refund(payment_attempt_id) WHERE kind = 'AUTOMATIC'` ✓ returns the existing refund.

### 6.4 `marketplace.sweep-payment-due` (1 min; arch §7.6, §8.6, PD-31)

Due ids: `bkg_booking` AAP with `payment_due_at ≤ now`, deadline order (marketplace's own partial index). Per claimed id (lease in `plt_sweep_lease`):
1. **Outside any transaction:** `MoneyCheckout.refreshForBooking(bookingId)` → `applyAttemptStatus` for each CREATED/PENDING/FAILED/EXPIRED attempt; returns `{ reachable }`. A capture found here is applied by §6.2 and confirmed by §6.3 asynchronously.
2. Provider unreachable and `now < payment_due_at + CFG-PAY-EXPIRY-MAX-DEFER` ✓ → release the lease, retry next run; the booking stays reserved.
3. Otherwise **expiry transaction**: shipment → booking → trip_weight → trip_capacity → payment_attempts (rank 10):
   - booking no longer AAP → nothing;
   - any attempt SUCCEEDED with `captured_at ≤ payment_due_at` → **confirm instead** (same effects as §6.3 row 1, in this transaction);
   - else booking → PAYMENT_EXPIRED (state cause `PAYMENT_DUE_PASSED`), `capacity.release`, `shipments.unlock(shipmentId, 'PAYMENT_EXPIRED')` (LOCKED → OPEN, MATCH-004), CREATED/PENDING attempts → EXPIRED (`MoneyCheckout.expireOpen(bookingId)`); outbox `marketplace.booking.expired` with `status: 'PAYMENT_EXPIRED'`, `fromStatus` (**OP-11**).
4. Any capture applied after this → §6.3 last row → automatic refund and the PD-31 message (§18).

### 6.5 `money.poll-pending` (every `CFG-PAY-POLL-INTERVAL` ✓)

Lists (due indexes, leased): attempts CREATED/PENDING older than one interval → `applyAttemptStatus`; refunds SUBMITTED older than one interval → `applyRefundStatus`; links OPEN past `expires_at`, or OPEN older than one interval → `applyLinkStatus` (**OP-19**). This is the safety net for missed webhooks (PAY-002).

### 6.6 Switches

`SWITCH-PAY-ONLINE`, `-CASH-PICKUP`, `-COD` stay checked only at accept (P4-04 ✓); P5 re-runs those tests on the real payment path and adds the "paused after accept → checkout still completes" test (T-PAY-21). `SWITCH-PAYOUTS` is P8. No new switch.

### 6.7 As built in P5-04

- **Checkout (§6.1).** Transaction A commits on its own (detached from the request's idempotency transaction), so the attempt survives a 503 from step 5. `payerId` is not stored on the attempt (the booking says who pays). A live attempt with an older `expires_at` (a later window extension, P9-03) is moved to EXPIRED (`SUPERSEDED`) before the new one is inserted. `createOrder` answering FAILED is also `PAYMENT_UNAVAILABLE` (attempt stays CREATED). The 200/201 choice is stored with the idempotent response (kernel `Idempotency.respondWith`), so a replay sends the original status. `CHECKOUT_RATE_LIMIT` is a route guard (bucket `checkout:booking:<id>`).
- **Provider truth (§6.2).** The verdict is applied by `AttemptRecords.apply` in its own transaction (attempt rank 10 → ledger). A CREATED attempt whose order is found pending gets its order id (→ PENDING). For an amount/order mismatch the `AMOUNT_MISMATCH` item insert (partial unique on open items per provider payment) is the exactly-once guard of E24, also when the attempt had already failed or expired; only a CREATED/PENDING attempt moves to FAILED. `pay_provider_call` logs the calls that create or move something (here `createOrder`); fetches by reference are not logged.
- **Capture handler (§6.3).** Decides on the event's `capturedAt` (fixed once the attempt is SUCCEEDED), so the confirmation (and `custody.createDelivery`) runs before the attempt lock, as in the lock list. `createAutomatic` takes the booking's sender as a third argument (`payerId`), carried as `personId` in `money.refund.requested` so comms can tell the payer.
- **Payment-due sweep (§6.4).** The attempts rank after the capacity rows, so step 3 decides on an unlocked read of the attempts (`MoneyCheckout.attemptsOf`), locks them after `capacity.release` (`lockAttempts`) and re-checks; a changed decision rolls the transaction back and retries (up to 3 times, arch §7.2). A deferred id's lease is ended at once (kernel `sweep.release`), so the next run retries it.
- **`money.poll-pending` (§6.5).** A leased sweeper every minute over attempts CREATED/PENDING created more than `CFG-PAY-POLL-INTERVAL` ago; refunds join with P5-05, links with P5-07.
- **Automatic refund (§7.1).** P5-04 builds `createAutomatic` in full at request time (REQUESTED, `refund:<id>:1`, E10, `money.refund.requested`, state event `AUTOMATIC:<reason>`); submitting it (`money.submit-refund`) is P5-05, so until then it stays REQUESTED.
- **Messages (§18).** `BOOKING_PAYMENT_EXPIRED` is a second comms handler on `marketplace.booking.expired` (`comms.notify-booking-payment-expired`, both parties, only for `PAYMENT_EXPIRED`; `BOOKING_EXPIRED` skips that status); `REFUND_AUTOMATIC` goes to `personId`. `PAYMENT_DUE` is built with the pay screen (P5-10, §14.1).
- **Booking body (OP-15).** `payment.refunds` is shown to the sender only (refund amounts are the sender's money; the traveler never sees the price, BR-27).

---

## 7. Refunds (P5-05; PAY-005, arch §8.6)

### 7.1 Request (contract `MoneyRefunds`)

| Command | Kinds | Posting at request |
|---|---|---|
| `createAutomatic(attemptId, reason)` | `AUTOMATIC` (full attempt amount) | **E10** Dr `customer_funds_held`(booking) / Cr `refunds_in_transit` |
| `request({ attemptId, bookingId, kind, amountPaise, reason, actor })` | `CANCELLATION`, `OUTCOME` (P7), `MANUAL` (P9-05) | **E10** |
| (internal) dues overpayment | `DUES_OVERPAYMENT` on a link | none (E14 already credited `refunds_in_transit`, §10.5) |
| (P7) fee reversal by link | `FEE_REVERSAL` on a link | none (E23R credits `refunds_in_transit`) |

Insert at rank 11 with `status = REQUESTED`, `attempt_no = 1`, `ref = refund:<id>:1`; amount ≤ captured amount − other non-failed refunds of the attempt (else `STATE_CONFLICT`). Outbox `money.refund.requested { refundId, bookingId?, personId?, kind, reason, amountPaise }` (new, **OP-11**), consumed by `money.submit-refund` and by comms (AUTOMATIC only, PD-31).

### 7.2 Submit (`money.submit-refund`, after commit)

Transaction: REQUESTED → SUBMITTED, `submitted_at = now`. Then outside a transaction `refund(ref, provider_payment_id, amount)` (payment id of the attempt, or of the link for dues kinds), log `pay_provider_call`, then:

| Outcome | Effect |
|---|---|
| `OK` (accepted) | `provider_refund_id`; stays SUBMITTED until the provider reports the result (webhook or `poll-pending`); immediate success → as SUCCEEDED below |
| `TIMEOUT` | SUBMITTED → UNKNOWN |
| `FAILED` (provider confirms nothing moved) | → FAILED (§7.4) |

A crash between the SUBMITTED commit and the call leaves a SUBMITTED row with no provider object: `poll-pending` finds `NOT_FOUND` ≥ 10 min after `submitted_at` and resubmits with the **same** ref.

### 7.3 Result

- **SUCCEEDED** (from SUBMITTED or UNKNOWN): post **E11** (Dr `refunds_in_transit` / Cr `provider_escrow`(booking) for attempt refunds, `provider_merchant_balance` for link refunds); outbox `money.refund.succeeded` ✓.
- **FAILED**: see §7.4.

### 7.4 FAILED and retries (arch §8.6)

- `attempt_no < CFG-REFUND-RETRIES` ✓ (3 = three attempts in total, **OP-22**): the row stays FAILED and is picked by `money.resolve-unknown`, which moves it FAILED → SUBMITTED with `attempt_no + 1`, `ref = refund:<id>:<attempt_no>` and calls `refund` again (each ref kept in `pay_provider_call`).
- Last attempt FAILED: terminal. In the same transaction, one `pay_reconciliation_item` `RETRIES_EXHAUSTED` (**OP-6**) and outbox `money.refund.failed` ✓. The money stays in `refunds_in_transit` until finance acts (P9-05).

### 7.5 `money.resolve-unknown` (2 min; arch §7.6)

Due ids: refunds UNKNOWN, and FAILED with `attempt_no < CFG-REFUND-RETRIES` (**OP-6** widens the arch row); payout legs from P8. Per leased row: UNKNOWN → `fetchRefundByRef(ref)`: found → apply its status; `NOT_FOUND` and `now ≥ submitted_at + 10 min` → resubmit with the same ref; else wait. FAILED with retries left → §7.4. Any refund (or release instruction, §9) UNKNOWN longer than `CFG-UNKNOWN-MONEY-ALERT-MINUTES` ✓ → alert (error log, Sentry, gauge `money.unknown.oldest_age_seconds{kind}`), at most once per row per hour.

### 7.6 As built in P5-05

- **Payer.** `pay_refund.payer_person_id` (new column, schema v1.15) is set at request (`createAutomatic`'s `payerId`; `request` takes `payerId` too, the booking's sender), so `money.refund.succeeded` / `.failed` carry `personId` and comms can send `REFUND_SUCCEEDED` / `REFUND_DELAYED` (§18) to the payer; money cannot read the booking. Link refunds (P5-07) will set the link's person.
- **`request` (§7.1).** Built now behind `MoneyRefunds.request({ …, payerId, approvalId? })` with no caller yet (P7, P9-05). "Other non-failed refunds" counts every refund of the attempt except terminally FAILED ones (a FAILED row with attempts left still retries).
- **Submit (§7.2).** `money.submit-refund` runs on every `money.refund.requested`. On `TIMEOUT` the refund is fetched by its ref once before moving to UNKNOWN (found → applied). A refund call answering `NOT_FOUND` is treated as FAILED (nothing moved). A resubmission of an UNKNOWN row that the provider accepts keeps UNKNOWN until the result (§3).
- **Result (§7.3, §7.4).** A webhook's ref is fetched as named, not the row's current ref, so a success reported later on an earlier attempt's ref is applied (`FAILED → SUCCEEDED`, also after the last attempt; the `RETRIES_EXHAUSTED` item then stays open for finance to close). A FAILED status counts only for the current ref. Every result is a conditional transition on the locked refund (rank 11 → ledger), so E11 and the terminal event exist once whichever of webhook, `poll-pending` or `resolve-unknown` gets there first. Holding the booking's payable items on `RETRIES_EXHAUSTED` (arch §8.6 reconciliation table) waits for holds (P5-06) and reconciliation (P5-09).
- **`money.resolve-unknown` (§7.5).** Leased sweeper every 2 minutes over refunds UNKNOWN and FAILED with `attempt_no < CFG-REFUND-RETRIES`. UNKNOWN age is measured from `submitted_at`. The "at most once per row per hour" alert memory is per worker process (as the messaging health alert); the gauge `money.unknown.oldest_age_seconds{kind=REFUND}` is set every run (0 when none). Payout legs join in P8, release instructions in P5-06a.
- **`money.poll-pending` (§6.5).** Also takes refunds SUBMITTED more than `CFG-PAY-POLL-INTERVAL` ago (by `submitted_at`), with the same resolution as UNKNOWN rows (§7.2 crash case).
- **Fake (§5.3).** New control route `POST /__payments/movements/settle { kind, ref, outcome: PROCESSED | FAILED, code? }` settles a pending refund, transfer or payout at once with its webhook.

---

## 8. Payable items, holds, platform-share releases (P5-06; PAY-006, BR-17, arch §8.7)

### 8.1 Payable items (contract `MoneyPayables`; every command on the caller's transaction, rank 12)

| Command | Rule |
|---|---|
| `create({ personId, personRole, source, funding, bookingId?, amountPaise, journalEntryId, contingentCreditId?, start })` | `start` = `PENDING_WINDOW` or `ELIGIBLE` (arch §8.7 list of no-window items); `ELIGIBLE` sets `eligible_at = now`. Any active hold on the item's booking or person → created `ON_HOLD` (keeping `eligible_at`) |
| `makeEligible(itemIds)` | PENDING_WINDOW → ELIGIBLE; ON_HOLD → stays ON_HOLD with `eligible_at = now`. Called by marketplace completion (E3, P7), P8 leg results |
| `void(itemIds, cause)` | from PENDING_WINDOW, ON_HOLD, ELIGIBLE → VOID; IN_PAYOUT → `STATE_CONFLICT` (callers defer, AD-34) |
| `listForPerson(personId)` (read) | P8 earnings screen |

### 8.2 Holds (contract `MoneyHolds`; arch §8.7 "Hold")

| Command | Locks | Effect |
|---|---|---|
| `place({ type, targetType: BOOKING\|PERSON\|PAYABLE_ITEM, targetId, reason, sourceRef?, actor })` | affected items (12) → hold insert (13) | Items in PENDING_WINDOW or ELIGIBLE → ON_HOLD. Same `(type, target, sourceRef)` already active → returns it (idempotent). IN_PAYOUT items are not changed; if their leg fails they return to ELIGIBLE and are re-evaluated (→ ON_HOLD) (**OP-23**) |
| `release(holdId, actor, note)` | read targets unlocked → items (12) → hold (13) | `released_at`, `released_by_*`; each affected item with no other active hold → ELIGIBLE if `eligible_at` is set, else PENDING_WINDOW |
| `activeFor(target)` (read) | — | screens, P8 run |

Placers: money (`RECONCILIATION`, §13), custody/marketplace (`EARLY_DELIVERY`, P6), trust (`DISPUTE`, `RISK`, P8), staff (`MANUAL`). Staff commands `PAYOUT_HOLD_PLACE` / `PAYOUT_HOLD_RELEASE` ⚠ (OPS, FINANCE, SA; PRD §3.5) are registered now; their endpoints are P9-05 (**OP-8**). A hold of another type is released only by its owner's resolution or by `PAYOUT_HOLD_RELEASE` with a reason (arch §8.7).

### 8.3 Platform-share and retained-fee release instructions (contract `MoneyReleases`)

`plan({ kind: 'PLATFORM_SHARE' | 'RETAINED', bookingId, amountPaise, cause })` on the caller's transaction (rank 14.3 insert): `ref = release:<bookingId>:<kind>`, `attempt_no = 1`, PLANNED; a second plan for the same `(booking, kind)` returns the existing row. Outbox `money.release.planned { instructionId }` (own event) → §9. Callers: completion sweep (E3 → `PLATFORM_SHARE` C + G, P7) and online sender cancel with retention (E12 → `RETAINED` K − S, P7-02). DONE posts **E4** (Dr `provider_merchant_balance` / Cr `provider_escrow`(booking)). E4f fees come from reconciliation (§13).

---

## 9. Release-instruction state machine (P5-06a; arch §7.1, §8.7, AD-35)

| Step | Rule |
|---|---|
| Submit (`money.submit-release`, on `money.release.planned`) | PLANNED → SUBMITTED (`submitted_at`) in its own transaction; then `transferHeld(ref, MERCHANT, amount)`; `OK` → `provider_ref`, status from the answer (DONE if already settled); `TIMEOUT` → UNKNOWN; `FAILED` → FAILED |
| DONE | post **E4** (PLATFORM_SHARE, RETAINED) or **E6d** (DEDUCTIONS, P8); `resolved_at` |
| UNKNOWN | resolved only by `fetchTransferByRef(ref)`: found → apply; `NOT_FOUND` ≥ 10 min after `submitted_at` → resubmit with the **same** ref |
| FAILED, `attempt_no < CFG-REFUND-RETRIES` | FAILED → SUBMITTED, `attempt_no + 1`, `ref = release:<bookingId>:<kind>:<attempt_no>` (DEDUCTIONS: `release:<payoutId>:DEDUCTIONS:<attempt_no>`), call again |
| FAILED, last attempt | terminal; in the same transaction one `RETRIES_EXHAUSTED` reconciliation item (**OP-6**) |
| Sweeper `money.sweep-release-instructions` (2 min ✓) | due index `status IN ('UNKNOWN','FAILED')` ✓; `listDue` returns UNKNOWN rows and FAILED rows with `attempt_no < CFG-REFUND-RETRIES` (terminal rows drop out); leased in `plt_sweep_lease` |
| Alert | UNKNOWN longer than `CFG-UNKNOWN-MONEY-ALERT-MINUTES` (§7.5) |

Webhook or poll results for a `release:` ref go through the same apply function. Locks: release_instruction (14.3) → [ledger].

### 9.1 As built in P5-06a

- **Where.** `ReleaseInstructions` lives with refunds in `payments/` (it needs the payment port and the call log); handler `money.submit-release` on `money.release.planned`; sweeper `money.sweep-release-instructions` (every 2 minutes, leased). No outbox event on DONE or on the last failure (none is named; finance works from the `RETRIES_EXHAUSTED` item).
- **Submit.** `transferHeld(ref, platform account, amount)`; every call (each ref, each attempt) logged in `pay_provider_call` (`TRANSFER`, target `RELEASE_INSTRUCTION`). On `TIMEOUT` the transfer is fetched by its ref once before moving to UNKNOWN (found → applied), as refunds (§7.6). A transfer call answering `NOT_FOUND` is treated as FAILED (nothing moved). An accepted call keeps SUBMITTED (or UNKNOWN for a resubmission) until the result.
- **References of earlier attempts.** A webhook's `release:<owner>:<kind>` or `release:<owner>:<kind>:<n>` names the instruction by owner and kind (not only the current ref), and the named ref is fetched and applied: a success reported later on an earlier attempt's ref moves the row to DONE (`FAILED → DONE`, also after the last attempt; the `RETRIES_EXHAUSTED` item then stays open for finance). A FAILED status counts only for the current ref. Every result is a conditional transition on the locked instruction (14.3 → ledger), so E4 exists once whichever of webhook, poll or sweep gets there first.
- **Missed webhooks.** `money.poll-pending` (§6.5) also takes instructions SUBMITTED more than `CFG-PAY-POLL-INTERVAL` ago (by `submitted_at`): found → applied; not found ≥ 10 min after `submitted_at` → resubmitted with the same ref (the crash between the SUBMITTED commit and the call). The due index stays `status IN ('UNKNOWN','FAILED')`; the SUBMITTED scan has no index of its own (small table at pilot scale; an index can follow with P8 if needed).
- **Alert.** Instructions UNKNOWN longer than `CFG-UNKNOWN-MONEY-ALERT-MINUTES` raise the money UNKNOWN alert from the release sweeper; gauge `money.unknown.oldest_age_seconds{kind=RELEASE_INSTRUCTION}`.
- **E4.** Posted with the instruction's amount (C + G for PLATFORM_SHARE, the retained fee for RETAINED), cause `pay_release_instruction`. DEDUCTIONS rows (P8) are not submitted yet (E6d with the payout run).

---

## 10. Dues (P5-07; PAY-009, PAY-010, PD-35, PD-49, PD-58, BR-38)

### 10.1 Items and credits

Created only through `postDuesCharge` (§4.4). Sources and sign rules as arch §8.5.4; written-off items stay outstanding (a write-off is not an allocation).

### 10.2 Reads (complete the stubs; signatures unchanged)

| Contract | P5 behaviour |
|---|---|
| `MoneyDues.hasUnpaidSenderDues(userId)` ✓ | `sender_outstanding_paise > 0` in `ldg_v_party_dues` (any amount, written-off included, `reversal_decided_at` excluded) → `DUES_BLOCKED` at publish, request, accept (PAY-010) |
| `MoneyDues.cashThrottled(travelerIds)` ✓ | travelers with `traveler_outstanding_paise ≥ CFG-DUES-THROTTLE` ✓ (traveler role only, PAY-009); one query |
| `MoneyDues.getSummary(userId)` (new) | `{ totalPaise, senderPaise, travelerPaise, writtenOffPaise, oldestUnpaidAt, items: [{ id, role, source, bookingId, amountPaise, outstandingPaise, createdAt, writtenOff }], openLink: { id, amountPaise, expiresAt, url } \| null }` for `GET /me/dues` |

### 10.3 Payment link — `POST /me/dues/payment-link` (PAY-009 "one open link")

1. Outstanding total O = `total_outstanding_paise` (both roles, written-off included). O = 0 → `NO_DUES_OWED` (**OP-2**).
2. Transaction: lock the person's OPEN link (rank 15). If it exists, is unexpired and its amount = O → reuse (go to 4). Otherwise mark it CANCELLED (outbox `money.link.cancel_due { linkId }`, own event → `cancelPaymentLink(ref)`) and insert a new link OPEN, `amount = O`, `ref = link:<id>`, `expires_at = now + CFG-DUES-LINK-TTL` (**OP-7**). Partial unique `(person_id) WHERE status = 'OPEN'` ✓ is the backstop.
3. Outside a transaction: `createPaymentLink(ref, amount, expiresAt)`; `TIMEOUT` → `fetchPaymentLink(ref)`; still unknown → 503 `PAYMENT_UNAVAILABLE` (the OPEN link is reused on the next call). Store `provider_link_id`, `checkout_url`.
4. Response `201`/`200` `{ linkId, amountPaise, expiresAt, url }`. Rate limit `DUES_LINK_RATE_LIMIT` [PROPOSED 10 per user per hour].

A link amount equals the dues owed at creation; dues added later are paid by a new link. The P8 payout run also cancels the open link before netting (arch §8.6).

### 10.4 Link status

`applyLinkStatus(linkId)` (webhook, `poll-pending`): provider says paid → §10.5; expired → OPEN → EXPIRED; cancelled confirmed → nothing more.

### 10.5 Applying a link payment (arch §7.2 "Dues payment captured", §8.5.4 E14/E15/E27, allocation rule)

1. **Unlocked read:** link; provider paid amount A and payment id; the person's items with outstanding > 0 (both roles, `reversal_decided_at` NULL), **oldest first**; their contingent credits (OPEN, PARTIALLY_FUNDED, LAPSED; `reversed_at` NULL).
2. **Plan:** walk items oldest first applying `min(remaining, outstanding)`. Split applied amounts into not-written-off (E14 part) and written-off (E27 part). Excess X = A − Σ applied. Per credit linked to a paid item: target funded = ⌊credit × paid_after / item amount⌋ (= credit amount when the item is fully paid); increment s = target − funded.
3. **Transaction** (re-verify after locking; on any change roll back and retry, max 3): refund insert `DUES_OVERPAYMENT` for X > 0 (rank 11) → DUES_FUNDED MERCHANT payable item inserts, `start = ELIGIBLE` (rank 12) → link (15) → PAID (from OPEN, EXPIRED or CANCELLED; `paid_amount_paise`, `paid_at`, `provider_payment_id`) → dues items (16) → allocation inserts (source `LINK`, `source_id` = link) and `paid_amount_paise` → credits (17) funded / revived → [ledger] **E14** (Dr merchant (A − A27) / Cr `sender_dues_receivable` and `traveler_dues_receivable` per person by role / Cr `refunds_in_transit` X), **E15** per funded credit increment (Dr `traveler_earnings_contingent` s / Cr `traveler_earnings_payable` s), **E27 link form** for the written-off part (Dr merchant A27 / Cr `bad_debt_recovery` (A27 − s) / Cr `traveler_earnings_payable` s; s = 0 for traveler dues; lapsed credits revived oldest first, each a DUES_FUNDED ELIGIBLE item) → balances (18).
4. Outbox: `money.dues.changed { personId }` ✓; `money.dues.paid { personId, linkId, amountPaise, outstandingAfterPaise }` ✓; `money.refund.requested` for the overpayment (§7). The overpayment is refunded (M8 → E11 on the merchant balance), never kept as a balance (PAY-009).

Written-off dues are **never** posted through E14 (arch §8.6). A link with A = 0 owed (all dues cleared by netting meanwhile) is fully refunded the same way.

### 10.6 `money.dues-age` (daily 00:30 IST [PROPOSED])

For every person where "rule met" (§11) differs from "`DUES` ∈ `open_reasons`" (read `idn_v_user_status` ✓; access is a lower layer), emit `money.dues.changed { personId }`. This covers items that just crossed `CFG-DUES-MAX-AGE-DAYS` ✓ (arch §7.6) and any drift (for example after a config change of `CFG-DUES-BLOCK`). Idempotent: the policy handler is a no-op when nothing changes.

### 10.7 `money.writeoff-candidates` (daily 01:00 IST [PROPOSED], report only)

Lists (i) sender items unpaid longer than `CFG-SENDER-DUES-WRITEOFF-DAYS` ✓ (PD-35) and (ii) traveler `COMPENSATION_RECOVERY` items unpaid `CFG-WRITEOFF-AFTER-DAYS` ✓ after the hard block began (PD-10; clock start **OP-18**), not yet written off. Output until the finance console exists (P9-05): one structured log line per run with counts and ids, and gauge `money.writeoff.candidates{role}`; the console lists the same query live.

### 10.8 Write-off (E21, E26; two-person, PRD PAY-009/010)

`MoneyDues.proposeWriteOff({ duesItemIds, reason, staff })` → `approvals.propose` action `DUES_WRITE_OFF` (proposer FINANCE; approver FINANCE or SA, different person). Handler on approval: approval (0) → dues items (16) → credits (17) → [ledger]. Each item must be a current candidate (§10.7), else `STATE_CONFLICT` (`reason: 'NOT_A_CANDIDATE'`).
- Sender item (**E26**): F = outstanding; S = Σ unfunded part of its OPEN/PARTIALLY_FUNDED credits; Dr `bad_debt_expense` (F − S), Dr `traveler_earnings_contingent` S / Cr `sender_dues_receivable` F; credits → LAPSED (`lapsed_at`); outbox `money.credit.lapsed { travelerId, contingentCreditId, bookingId, amountPaise }` (new) → comms tells the traveler (PD-35).
- Traveler item (**E21**): Dr `bad_debt_expense` F / Cr `traveler_dues_receivable` F.
- `written_off_at = now`; outstanding is unchanged, so no `money.dues.changed`; the person stays blocked and restricted until paid (PD-58).

Revival on payment is §10.5 (link form, P5) and the netting form (P8-02c).

### 10.9 As built in P5-07

- **Where.** Code in `dues/`. The reads (`DuesReads`), write-offs (`WriteOffs`) and the two jobs are provided by `MoneyModule`. The link services (`DuesLinks`, `DuesLinkPayments`, handler `money.cancel-link`) need the payment port, so `PaymentsModule` provides them, and it serves `GET /me/dues` and `POST /me/dues/payment-link` where it serves the webhook (the API process). `MoneyDues` delegates to the reads and to `WriteOffs`.
- **Reads.** `cashThrottled` answers in the caller's id spelling, in one query. `getSummary.openLink` is set only for an OPEN, unexpired link that already has a provider URL. Items are oldest first.
- **Link request.** Two concurrent first calls: the partial unique index on OPEN links decides; the loser re-reads and reuses the winner's link. The provider call is made outside the transaction. `TIMEOUT` → fetch by ref; `FAILED` or still unknown → `PAYMENT_UNAVAILABLE` with `retryAfterSeconds`, and the next call reuses the link. A reused link answers `200` (`Idempotency.respondWith`), a new one `201`. `money.cancel-link` does the following: `NOT_FOUND` at the provider → nothing more; `TIMEOUT` → the job retries; a link the provider reports as paid → §10.5 (paid anyway).
- **Applying a payment.** The plan is pure (`domain/allocation.ts`). The transaction locks link (15) → items (16) → credits (17) and re-checks a fingerprint of the planned rows; on change it rolls back and plans again, at most 3 times, counted by the metric `money.dues.link_apply_retry_total`. The refund (rank 11) and DUES_FUNDED item (rank 12) rows are **inserted after** the locks, once the re-checked plan fixes their amounts. Inserts take no lock on existing rows, so the §7.2 order of locks is kept. Several `Ledger.post` calls are made in the one transaction: E14 (with the excess), one E15 per funding increment, and E27 for the written-off part, with the revived lapsed credits inside E27. Each DUES_FUNDED item references the journal of its own E15 or E27.
- **Events.** `money.dues.changed` and `money.dues.paid` are emitted only when some amount was applied to dues. A payment that is refunded entirely as excess (A = 0 owed) emits only `money.refund.requested`. Refunds of link payments are submitted like any other refund: the provider payment id comes from the link. Their result messages open `/money/dues`.
- **A second payment on a link already PAID** is not applied: the link stays PAID, and the extra money is left to reconciliation (P5-09).
- **`money.dues-age`** emits for each person whose rule result differs from `DUES` ∈ `open_reasons`, as described in §10.6. The event goes out on the `idn_user` aggregate, with no locks.
- **`money.writeoff-candidates`** logs `dues write-off candidates` with the sender and traveler item ids, and sets the gauge `money.writeoff.candidates{role}`. The traveler clock is `idn_v_user_status.dues_restricted_since` (**OP-18**, access specification v1.12, schema v1.16).
- **Write-off.** Only FINANCE may propose (`FORBIDDEN` otherwise). The reason must be a staff reason code, and unknown item ids → `NOT_FOUND`. The permission `DUES_WRITE_OFF` (FINANCE, SENIOR_ADMIN; two-person) is in `permissions.ts`. `money.credit.lapsed.amountPaise` is the unfunded part of the credit.
- **Templates.** English `DUES_ADDED`, `DUES_PAID` and `CREDIT_LAPSED` (WhatsApp, in-app) are seeded by migration `20261231130100_seed_ntf_templates_p5_07`. The copy awaits team review; no Hindi is seeded.
- **Fake adapter.** A link's `short_url` that is a path on the fake is resolved against the adapter's base URL, so the `url` returned is absolute.

---

## 11. Dues policy (P5-07a; PD-58, arch §8.6, AD-32)

Handler `money.dues-policy` on `money.dues.changed { personId }`, in **its own transaction** after the posting committed (never inside a posting transaction: `idn_user` ranks before every money row):
1. Read the person's `ldg_v_party_dues` row (absent = nothing owed) and config (`CFG-DUES-BLOCK` ✓, `CFG-DUES-MAX-AGE-DAYS` ✓).
2. Rule met = `total_outstanding_paise ≥ CFG-DUES-BLOCK` **or** `oldest_unpaid_at ≤ now − CFG-DUES-MAX-AGE-DAYS` (both roles; written-off unpaid included; `reversal_decided_at` excluded).
3. Met → `access.restrict(personId, 'DUES', SYSTEM)` ✓ (no-op when open). Not met → `access.liftRestriction(personId, 'DUES', SYSTEM)` ✓ (no-op without an open row). Locks: user (update) → idn_restriction.
4. Idempotent on redelivery (`plt_processed_event` + the no-ops). Metric `money.dues_policy.action_total{action=RESTRICT|LIFT|NOOP}`.

Effects elsewhere are existing behaviour: access emits `access.user.restricted` (reason `DUES`) or `access.user.reinstated`; the P4 cascade and resume run on those ✓ (marketplace spec §12, T-CAS-05). Staff cannot lift `DUES` (`RESTRICTION_NOT_LIFTABLE` ✓, access). `CFG-DUES-THROTTLE` is unchanged and read live by matching (`cashThrottled`), so `money.dues.paid` needs no marketplace handler to "re-enable cash" (**OP-12**).

---

## 12. Beneficiaries (P5-08; KYC-004, PD-07, PD-13, PD-56, PD-59, arch §8.1, §8.5.2)

### 12.1 Flow

| Step | Endpoint | Rule |
|---|---|---|
| 1 Start | `POST /me/beneficiaries` `{ kind: 'UPI', upiId } \| { kind: 'BANK', accountNumber, ifsc }` | KYC VERIFIED else `KYC_REQUIRED` ✓ (the name match and the selfie need it). Format checks (UPI `handle@psp`; IFSC `^[A-Z]{4}0[A-Z0-9]{6}$`; account 9–18 digits) → `VALIDATION_FAILED` (paths only, never values). Insert `pay_beneficiary` PENDING (details encrypted, `masked`). `access.otp.issue(userId, 'BENEFICIARY_CHANGE', 'beneficiary:<id>')` ✓ and `access.rematch.start(userId, 'BENEFICIARY_REMATCH', 'beneficiary:<id>')` ✓. → `201 { beneficiaryId, masked, otp: { challengeId, resendAfterSeconds }, rematch: { attemptId, provider: { url } } }` |
| 2 Verify | `POST /me/beneficiaries/{id}/verify` `{ challengeId, code, rematchProviderRef }` | Beneficiary PENDING and own, else `NOT_FOUND` / `STATE_CONFLICT`. `access.otp.consume` ✓ (errors `OTP_*` ✓) then `access.rematch.submit` ✓ (`matched = false` → `SELFIE_MISMATCH` ✓, nothing changes). Outside a transaction: `validateBeneficiary(details)` → invalid → beneficiary FAILED, **`BENEFICIARY_INVALID`** (extra `reason`: `ACCOUNT_INVALID`, `ACCOUNT_CLOSED`, `UNSUPPORTED`); `TIMEOUT` → `PAYMENT_UNAVAILABLE` (stays PENDING, verify may be retried with a new OTP). `access.compareLegalName(userId, nameAtBank)` ✓: `MISMATCH` → stays PENDING, `name_match_bp = 0`, outbox `money.beneficiary.name_review_needed` → backoffice review item (**OP-14**), response `202 { status: 'IN_REVIEW' }`. `MATCH` → step 3 |
| 3 Activate | (same request) | If `capabilities.payeeRegistrationRequired`: `registerPayee` → `payee_ref` (`TIMEOUT` → `PAYMENT_UNAVAILABLE`, retryable). Transaction: the previous VERIFIED row → REPLACED (`replaced_at`), this row → VERIFIED (`verified_at`, `provider_ref`, `name_at_bank_enc`). **Only when a VERIFIED row was replaced:** `access.markBeneficiaryChanged(userId)` ✓ (starts the `CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE` cooling period read by the P8 run; a first account starts none, PD-56). Outbox `money.beneficiary.verified { personId, beneficiaryId, replaced }` (new) |
| Read | `GET /me/beneficiaries` | `{ current: { id, kind, masked, verifiedAt } \| null, pending: { id, kind, masked, status } \| null, holdUntil: <beneficiary_changed_at + hold> \| null }` — masked values only |

Both steps serve SUSPENDED and RESTRICTED accounts (App Flow §3.3: `/money/payout-account` is always reachable). Rate limit `BENEFICIARY_RATE_LIMIT` [PROPOSED 5 starts per user per day] (validation can cost money). The PAN field (App Flow §6.9) is hidden while `CFG-TDS-ENABLED` is false and is not built in P5 (**OP-26**).

### 12.2 Reads for other modules

`MoneyBeneficiaries.getVerified(personId)` → `{ beneficiaryId, kind, masked, payeeRef } | null` (P8 payout run, screens "awaiting account", PD-07).

### 12.3 As built (P5-08)

- **Where.** `beneficiaries/` with `BeneficiariesModule.forRoot({ access })` in the HTTP process only (the selfie re-match needs the KYC provider); `MoneyBeneficiaries` (`getVerified`, `anonymiseSubject`) in `MoneyModule`.
- **Start.** A new start marks the person's earlier PENDING rows that are not in name review FAILED (cause `SUPERSEDED`): their OTP and selfie cannot be resumed, so a retry after `PAYMENT_UNAVAILABLE` is a new start (new OTP, new selfie). A row in name review is left as it is. `BENEFICIARY_RATE_LIMIT` is a guard, so every attempt counts, including ones refused for format.
- **Verify.** The OTP consume and the re-match run in their own committed transaction before anything else. A used code and a finished re-match stay used. After `SELFIE_MISMATCH` the same request with a new key answers `OTP_ALREADY_USED`; the person starts again. A wrong code is counted by access after the request's rollback. The selfie session must belong to the person, `BENEFICIARY_REMATCH` and `beneficiary:<id>`, else `NOT_FOUND`: access `rematch.submitForOwner`, access specification v1.13. A row in review answers `STATE_CONFLICT` (`currentStatus: IN_REVIEW`). Any answer other than `MATCH` from `compareLegalName` goes to review. A `FAILED` validation answer, as well as `TIMEOUT`, gives `PAYMENT_UNAVAILABLE`, and so does an adapter that is not configured. `provider_ref` stays NULL: the port's validation returns no provider id.
- **Activation.** It is serialised per person by an advisory lock, and the old row is REPLACED before the new one is VERIFIED. `200` and `202` share one body: `{ status, beneficiaryId, masked, verifiedAt, holdUntil }`.
- **Hold.** No `pay_hold` is placed: the cooling period is `access.markBeneficiaryChanged` alone, read by the P8 run. `holdUntil` in `GET` and in the verify answer is null once the period has passed. The verify route takes the access `otp-verify` limit (`AccessOtp.takeVerifyLimit`, access specification v1.13).
- **Anonymisation.** `anonymiseSubject` sets `masked` to `****` and nulls `details_enc` (NULL-able since migration `20261231140000_beneficiaries`, schema v1.17) and `name_at_bank_enc`.
- **Template.** English `PAYOUT_ACCOUNT_CHANGED` (WhatsApp, in-app) is seeded by migration `20261231140100_seed_ntf_templates_p5_08`. The copy awaits team review; no Hindi is seeded. Its App Flow row is §10 "Payout account changed" (v1.14).
- **Selfie in tests.** The stub selfie panel for this flow is web work (P5-10). Tests pick the outcome on the fake KYC provider.

---

## 13. Reconciliation (P5-09; PAY-008, arch §8.6)

### 13.1 `money.reconcile` (daily 07:00 IST [PROPOSED], for yesterday in IST; re-runnable)

1. `fetchSettlementReport(date)` (and `fetchPayoutReport(date)` from P8). `TIMEOUT` → retry with backoff, then alert; nothing is concluded from a missing report.
2. Match every report row by GoParcel reference to attempts, refunds, release instructions and link payments; match every ledger fact of the window (attempts SUCCEEDED, refunds SUCCEEDED, instructions DONE, links PAID within the last `CFG-SETTLEMENT-TOLERANCE-DAYS` + 1 days) back to rows.
3. Create or update items (one OPEN item per `(type, provider_ref)`):

| Type ✓ | Detected when | Automatic action | Resolved |
|---|---|---|---|
| `ORPHAN_CAPTURE` | capture row whose `order:` ref is not SUCCEEDED, or has no attempt | known attempt → `applyAttemptStatus` (normal capture; marketplace refunds it if the booking cannot take it); unknown ref → E24 (Dr global `provider_escrow` / Cr `suspense`) | automatically when applied; unknown ref by finance (refund/clear, P9-05) |
| `SETTLEMENT_PENDING` | a ledger fact not yet in any report, within `CFG-SETTLEMENT-TOLERANCE-DAYS` ✓ | none; re-checked next run | automatically when the row appears |
| `MISSING_AT_PROVIDER` | same, after the tolerance | `RECONCILIATION` hold on the booking (§8.2, `sourceRef = recon:<itemId>`) | finance |
| `AMOUNT_MISMATCH` | amounts differ | hold; E24 for the difference d = provider − ledger (lines swapped when d < 0) | finance |
| `FEE_VARIANCE` | every fee row posts **E4f** (Dr `gateway_fees` / Cr `provider_escrow`(booking) or merchant, global escrow without a booking ref); item only when the fee differs from the adapter's fee schedule (**OP-24**) | E4f | finance (no hold) |
| `STATUS_MISMATCH` | refund / transfer / link status differs from ours | apply provider truth through §7.3, §9, §10.4 (which post or reverse as the rules say) | automatically when applied |
| `ESCROW_RESIDUAL` | — | not in P5 (**OP-9**) | — |
| `RETRIES_EXHAUSTED` (new, **OP-6**) | created by §7.4 / §9, not by this job | hold on the booking when it has payable items | finance |

Holds of an item are released (§8.2) when the item becomes RESOLVED. Staff command `RECONCILIATION_RESOLVE` ⚠ (FINANCE, reason) is registered now; endpoint P9-05. Metric `money.reconcile.items_total{type}`; any OPEN item older than 3 days → alert.

### 13.2 Reserve commands (E22; OQ-17)

`MoneyReserve.proposeFund({ amountPaise, reason, staff })` (action `RESERVE_FUND`: Dr `bank_reserve` / Cr `owner_funding`) and `proposeTopUp(…)` (action `RESERVE_TOP_UP`: Dr `provider_merchant_balance` / Cr `bank_reserve`), both ✋ two-person (FINANCE proposes, FINANCE or SA approves; PRD §3.5 "ledger adjustment"). `getReserveBalance()` read. Endpoints and screen P9-05 (ADMIN-006).

### 13.3 As built in P5-09

- **Where.** Code in `reconciliation/`. The job `money.reconcile` needs the payment port, so `PaymentsModule` provides and registers it (scheduled by the worker only); `MoneyModule` provides the contracts `MoneyReconciliation` (`resolve`, `listOpen`) and `MoneyReserve` (`proposeFund`, `proposeTopUp`, `getReserveBalance`). `ReconciliationItems` and `Holds` are stateless and provided in both modules.
- **Window and reports.** A run for date D fetches the settlement reports of D − `CFG-SETTLEMENT-TOLERANCE-DAYS` … D before concluding anything. Each fetch that answers TIMEOUT / FAILED is retried with backoff (2 s, 10 s, 30 s); if it still fails the run logs a P2 alert, counts `money.reconcile.report_unavailable_total` and stops. Only D's rows are matched (step 2); the other days only show whether a ledger fact appeared. Facts are dated by `captured_at` (attempts), `updated_at` (refunds SUCCEEDED), `resolved_at` (instructions DONE) and `paid_at` (links). A fact of IST age < tolerance is `SETTLEMENT_PENDING`; at the tolerance (the oldest day of the window) it is `MISSING_AT_PROVIDER`, and its pending item is resolved `MISSING_AT_PROVIDER`. A missed run day is caught by re-running that date. `fetchPayoutReport` joins with P8.
- **References.** Items about a report row use the provider's row id as `provider_ref` (as the P5-04 capture-time `AMOUNT_MISMATCH`, so that item and E24 are not repeated); items about a ledger fact use its GoParcel ref. One OPEN item per `(type, provider_ref)`; an item already RESOLVED is never opened again, so a re-run never posts twice. E24 posts only with the insert that created its item.
- **Rows.** Capture with no attempt → `ORPHAN_CAPTURE` + E24 (global escrow). Attempt not SUCCEEDED → `applyAttemptStatus`; once applied, the `ORPHAN_CAPTURE` item is recorded and resolved `APPLIED`. A capture the attempt does not account for (a second payment on a paid order) → `ORPHAN_CAPTURE` + E24, with the attempt as target. Link payments do the same with the money at `provider_merchant_balance`: a link not PAID → `STATUS_MISMATCH` and §10.4; **a second payment on a link already PAID (§10.9) → `ORPHAN_CAPTURE` + E24 (merchant) for finance to refund**. Refund / transfer not SUCCEEDED / DONE → `STATUS_MISMATCH` and provider truth with the row's ref, resolved `APPLIED` when it lands; a refund / transfer ref GoParcel does not know → `STATUS_MISMATCH` for finance (no E24: money out, not unmatched money in). AMOUNT_MISMATCH E24 amount d = provider − ledger for money in (captures, links) and ledger − provider for money out (refunds, transfers); holder escrow, except link payments and link refunds (merchant).
- **E4f and fees.** Every row with a fee posts E4f once, `provider_ref` = the row id, guarded by an advisory lock and the partial unique index `ldg_journal_entry_e4f_provider_ref_key` (schema v1.18). Fee from the booking's escrow (captures, booking refunds), global escrow (unmatched captures and captures of a capture-time mismatch, whose money E24 put there) or the merchant balance (link payments, link refunds, transfers). The port gains the pure `expectedFeePaise(row)` (the adapter's fee schedule, OP-24; the fake: 2 % of captures and link payments, rounded down); any difference opens `FEE_VARIANCE` (no hold).
- **Holds.** MISSING_AT_PROVIDER and AMOUNT_MISMATCH with a booking place a `RECONCILIATION` hold (`recon:<itemId>`) in the item's transaction, before E24. RETRIES_EXHAUSTED (§7.4, §9) places it right after the failure's transaction commits (items rank 12 must not follow the release instruction's 14.3) when the booking has payable items; every run also places any missing hold of an open item (so a RETRIES_EXHAUSTED item holds the booking once items exist, and a P5-04 capture-time AMOUNT_MISMATCH holds its booking). Resolving an item (job or staff) releases its holds as SYSTEM with note `RECONCILIATION_RESOLVED`.
- **Resolution.** Automatic resolutions: `FOUND` (pending found), `APPLIED` (orphan / status applied), `MISSING_AT_PROVIDER` (pending escalated). `RECONCILIATION_RESOLVE` ⚠: FINANCE only (`permissions.ts`; new PRD §3.5 row "Resolve reconciliation item", PRD v2.17), staff reason code as the resolution, audited, `pay_state_event` `OPEN → RESOLVED`; unknown → `NOT_FOUND`, not open → `STATE_CONFLICT`.
- **Reserve.** `RESERVE_FUND` / `RESERVE_TOP_UP` (FINANCE, SA; two-person) in `permissions.ts`; only FINANCE may propose; amount 1 … 1,00,00,000 ₹ in paise; the handler posts E22 in the approver's transaction with cause `adm_pending_approval`. `getReserveBalance` = Σ postings on `bank_reserve`.
- **Concurrency.** The cron queue runs one job at a time; two runs of one date at once still post nothing twice (item uniqueness, E24 with the creating insert, E4f lock and index, idempotent holds, conditional transitions).
- **Metrics and alerts.** `money.reconcile.items_total{type}` per created item, `money.reconcile.rows_total`, gauge `money.reconcile.stale_open_items` with a P2 alert for OPEN items older than 3 days; rows left unresolved because provider truth answered TIMEOUT → P2 alert "re-run the date".

---

## 14. Screens (P5-10; App Flow §4, §6.9, §9, §10)

| Route | Calls | Behaviour |
|---|---|---|
| `/bookings/:id/pay` | `GET /bookings/{id}` (booking body + `payment` block, **OP-15**), `POST /bookings/{id}/payments` | Amount P, countdown to `paymentDueAt`, **Pay ₹X** → redirect to `checkout.url`. Not AAP → `/bookings/:id`. `PAYMENT_WINDOW_CLOSED` → "Payment time ran out" → `/parcels/:id/matches` (App Flow §9 ✓). `PAYMENT_UNAVAILABLE` → retry message; the window does not extend (PAY-001) |
| `/bookings/:id/pay/status` | polls `GET /bookings/{id}` every 3 s until `paymentDueAt` + 2 min | CONFIRMED → `/bookings/:id` "Pack your parcel"; latest attempt FAILED → **Try again** (window open); PAYMENT_EXPIRED → explanation + "any payment will be refunded automatically". Never treats the provider return as success (BR-06) |
| `/money/dues` | `GET /me/dues`, `POST /me/dues/payment-link` | Total, by role, items with age; **Pay ₹X** → provider link → back here, "Payment received — updating" while polling `GET /me/dues` (30 s max). Served to SUSPENDED and RESTRICTED (App Flow §3.3). The P2 "Pay dues" stub banners (§2.2) become live |
| `/money/payout-account` | `GET /me/beneficiaries`, `POST /me/beneficiaries`, `POST …/{id}/verify` | UPI or bank → WhatsApp OTP → in-page selfie (access re-match; stub in Stage A) → result; 72 h hold notice only when replacing (PD-56); `IN_REVIEW` state; `returnTo` |

English copy from the team; Hindi only from a native speaker (CLAUDE.md). Route JS ≤ 170 KB; axe clean; CSP allows the provider checkout host only as a top-level navigation target (no script, **OP-16**).

### 14.1 As built (P5-10)

- **Checkout.** The pay screen opens `checkout.url` with a top-level navigation (http and https only); no provider script, frame or request reaches our pages (OP-16). The user app sets no CSP of its own, so nothing needed allowing; the e2e suite checks that only documents are loaded from the provider host. The status page treats `latestAttempt` FAILED or EXPIRED as failed; after `paymentDueAt` + 2 min it stops polling and says it is still confirming. CONFIRMED opens `/bookings/:id?paid=1` ("pack your parcel"). The amount is the booking price: the booking body has no price breakdown, so none is shown.
- **Booking detail.** "Pay ₹X now" is live and links to the pay screen; the sender's `payment.refunds` are listed with their status (OP-15).
- **Dues link return.** The payment link has no return address (port §5, `createPaymentLink(ref, amount, expiresAt)`), so the dues screen remembers the payment in the tab (`sessionStorage`, one hour). Back on `/money/dues` it shows "Payment received — updating" and polls `GET /me/dues` every 3 s for 30 s, then reloads `GET /me` so the banner reflects the lift. A callback to `/money/dues` is for the vendor task (OP-1).
- **Dues banner.** The `DUES` restriction banner names the amount from `GET /me/dues` (App Flow §2.2 "Clear your dues of ₹X to continue"). The cash-pause, sender-dues and payout-account banners need data that `GET /me` does not carry; they are left for a later task.
- **Payout account.** The code is kept in the page and sent with the selfie result in one verify call. A wrong code returns to the code step and reuses the selfie result (§12.3); "Resend code" is a new start (new code, new selfie, one more `BENEFICIARY_RATE_LIMIT` start). In Stage A the selfie is an in-page stub panel calling the alpha-only `POST /kyc/rematch/{id}/stub-result` (access specification v1.14). A real provider's selfie page is opened by URL; its return is wired with the vendor task. A 401 that names another code (`OTP_INVALID`) no longer signs the user out (the session client refreshed only on `UNAUTHENTICATED`).
- **`PAYMENT_DUE`** (§18) is built: a second comms handler on `marketplace.booking.accepted` (`comms.notify-payment-due`, sender, `ONLINE` only), deep link `/bookings/:id/pay`. English WhatsApp and in-app rows are seeded by migration `20261231160000_seed_ntf_templates_p5_10`. The copy awaits team review; no Hindi is seeded.
- **Budgets.** The signed-in shell is already over 170 KB, so the four routes have budgets of their measured size plus about 4 KB, as the P3-09 and P4-09 screens (`apps/web/bundle-budget.json`).

---

## 15. Endpoints (`/api/v1`)

"Idem." = `Idempotency-Key` required. Mutations take the kernel write limit ✓. Not own → `NOT_FOUND`.

| Method + path | Actor (status guard) | PRD | Request → response | Rate limit | Idem. | Errors |
|---|---|---|---|---|---|---|
| POST /bookings/{id}/payments (marketplace controller, **OP-3**) | sender (default guard) | PAY-001 | — → `201`/`200` §6.1 | write + `CHECKOUT_RATE_LIMIT` | yes | PAYMENT_WINDOW_CLOSED, PAYMENT_UNAVAILABLE, STATE_CONFLICT, NOT_FOUND, RATE_LIMITED |
| GET /me/dues | user (serves SUSPENDED) | PAY-009/010 | → §10.2 `getSummary` | — | — | — |
| POST /me/dues/payment-link | user (serves SUSPENDED) | PAY-009 | — → `201`/`200` `{ linkId, amountPaise, expiresAt, url }` | write + `DUES_LINK_RATE_LIMIT` | yes | NO_DUES_OWED, PAYMENT_UNAVAILABLE, RATE_LIMITED |
| GET /me/beneficiaries | user (serves SUSPENDED) | KYC-004 | → §12.1 | — | — | — |
| POST /me/beneficiaries | user (serves SUSPENDED) | KYC-004, PD-59 | §12.1 step 1 → `201` | write + `BENEFICIARY_RATE_LIMIT` | yes | VALIDATION_FAILED, KYC_REQUIRED, OTP_NOT_SENT, KYC_UNAVAILABLE, RATE_LIMITED |
| POST /me/beneficiaries/{id}/verify (**OP-14**) | user (serves SUSPENDED) | KYC-004, PD-13, PD-56 | §12.1 step 2 → `200` beneficiary / `202 IN_REVIEW` | write + `otp-verify` ✓ | yes | OTP_INVALID, OTP_EXPIRED, OTP_LOCKED, OTP_ALREADY_USED, SELFIE_MISMATCH, BENEFICIARY_INVALID, PAYMENT_UNAVAILABLE, STATE_CONFLICT, NOT_FOUND |
| POST /webhooks/{provider} | provider (`@Public`, exempt) | PAY-002 | raw → `200` | — | exempt | 401, 404, 503 |
| GET /bookings/{id} (marketplace) | party | PAY-001/005 | adds `payment: { latestAttempt: { status, expiresAt } \| null, refunds: [{ kind, amountPaise, status }] }` (**OP-15**) | — | — | as marketplace |

---

## 16. Error codes

New codes need an architecture §9.1 row and an `errors.ts` entry (**OP-2**).

| Code | Status | Raised by | `extra` |
|---|---|---|---|
| `PAYMENT_WINDOW_CLOSED` (named arch §9.5, App Flow §9; new in code) | 409 | checkout | — |
| `PAYMENT_UNAVAILABLE` (new) | 503 | checkout, dues link, beneficiary verify (provider unreachable) | `retryAfterSeconds` |
| `NO_DUES_OWED` (new) | 409 | dues link | — |
| `BENEFICIARY_INVALID` (named arch §9.5, App Flow §9; new in code) | 409 | beneficiary verify | `reason` |
| `STATE_CONFLICT` ✓, `KYC_REQUIRED` ✓, `OTP_*` ✓, `SELFIE_MISMATCH` ✓, `KYC_UNAVAILABLE` ✓, `RATE_LIMITED` ✓, `NOT_FOUND` ✓, `APPROVAL_REQUIRED` ✓, `FORBIDDEN` ✓, `SERVICE_UNAVAILABLE` ✓ (webhook DB down), `DUES_BLOCKED` ✓ (raised by shipments/marketplace from the real read) | as `errors.ts` | | |

---

## 17. Events, handlers, jobs

### 17.1 Emitted (payloads ids and non-personal facts only, arch §7.5)

| Event | When | Payload | Subscribers |
|---|---|---|---|
| `money.attempt.captured` ✓ | §6.2 winning SUCCEEDED transition | `{ attemptId, bookingId, amountPaise, capturedAt }` | marketplace `confirm-on-capture` |
| `money.refund.requested` (new) | §7.1 | `{ refundId, bookingId?, personId?, kind, reason, amountPaise }` | money `submit-refund`; comms (AUTOMATIC) |
| `money.refund.succeeded` ✓ / `money.refund.failed` ✓ (terminal only) | §7.3 / §7.4 | `{ refundId, bookingId?, personId?, kind, amountPaise }` | comms; backoffice (none yet) |
| `money.release.planned` (new, own) | §8.3 | `{ instructionId }` | money `submit-release` |
| `money.link.cancel_due` (new, own) | §10.3 | `{ linkId }` | money `cancel-link` |
| `money.provider_event.received` (new, own) | §5.5 | `{ providerEventId }` | money `apply-provider-event` |
| `money.dues.changed` ✓ | every posting changing outstanding dues (§4.4, §10.5; P7/P8 reversals, E7) and `dues-age` | `{ personId }` | money `dues-policy` |
| `money.dues.paid` ✓ | §10.5 | `{ personId, linkId, amountPaise, outstandingAfterPaise }` | comms (marketplace: none, **OP-12**) |
| `money.dues.item_created` (new) | §4.4 | `{ personId, duesItemId, role, source, amountPaise }` | comms |
| `money.credit.lapsed` (new) | §10.8 | `{ travelerId, contingentCreditId, bookingId, amountPaise }` | comms |
| `money.beneficiary.verified` (new) | §12.1 step 3 | `{ personId, beneficiaryId, replaced }` | comms |
| `money.beneficiary.name_review_needed` (new) | §12.1 step 2 | `{ personId, beneficiaryId }` | backoffice (**OP-14**) |
| `marketplace.booking.confirmed` ✓ (online) / `marketplace.booking.expired` ✓ (`status: PAYMENT_EXPIRED`, `fromStatus`, **OP-11**) | §6.3 / §6.4 | marketplace payload ✓ | comms |

### 17.2 Handlers, jobs, sweepers

| Name | Kind | Trigger | Section |
|---|---|---|---|
| `money.apply-provider-event`, `money.submit-refund`, `money.submit-release`, `money.cancel-link` | handlers | own events | §5.5, §7.2, §9, §10.3 |
| `money.dues-policy` | handler | `money.dues.changed` | §11 |
| `marketplace.confirm-on-capture` | handler (marketplace) | `money.attempt.captured` | §6.3 |
| `marketplace.sweep-payment-due` (1 min) ✓ | sweeper (marketplace) | `bkg_booking.payment_due_at` | §6.4 |
| `money.poll-pending` (`CFG-PAY-POLL-INTERVAL`) ✓ | job (leased per row) | attempts, refunds, links | §6.5 |
| `money.resolve-unknown` (2 min) ✓ | sweeper | refunds UNKNOWN / FAILED with retries left | §7.5 |
| `money.sweep-release-instructions` (2 min) ✓ | sweeper | `pay_release_instruction` | §9 |
| `money.dues-age` (daily 00:30 IST) ✓, `money.writeoff-candidates` (daily 01:00 IST) ✓, `money.reconcile` (daily 07:00 IST) ✓, `ledger.balance-proof` (nightly 03:00 IST) ✓ | jobs | cron (times [PROPOSED]) | §10.6, §10.7, §13, §4.5 |

---

## 18. Notifications (comms templates; comms spec §3.4 procedure, **OP-13**)

Each template needs a contracts registry entry and a seed (`WHATSAPP`, `IN_APP` × `en`; `hi` only from a native speaker). No amounts beyond the person's own, no codes, no other party's data.

| Event | Template (new unless ✓) | To | Deep link (App Flow §10) |
|---|---|---|---|
| `marketplace.booking.accepted` with `paymentMethod = ONLINE` | `PAYMENT_DUE` | sender | `/bookings/:id/pay` ("Payment due" ✓) |
| `marketplace.booking.confirmed` (online) | `BOOKING_CONFIRMED` ✓ | sender, traveler | `/bookings/:id` |
| `marketplace.booking.expired` (`PAYMENT_EXPIRED`) | `BOOKING_PAYMENT_EXPIRED` | sender, traveler | `/bookings/:id` (no App Flow row) |
| `money.refund.requested` (AUTOMATIC) | `REFUND_AUTOMATIC` (why: late capture, booking no longer awaiting payment, duplicate; PD-31) | sender | `/bookings/:id` ("Refund status" ✓) |
| `money.refund.succeeded` / `.failed` | `REFUND_SUCCEEDED` / `REFUND_DELAYED` | payer | `/bookings/:id` or `/money/dues` (link refunds) |
| `money.dues.item_created` | `DUES_ADDED` | person | `/money/dues` ("Dues threshold" ✓) |
| `money.dues.paid` | `DUES_PAID` | person | `/money/dues` |
| `money.credit.lapsed` | `CREDIT_LAPSED` | traveler | `/money` (no App Flow row) |
| `money.beneficiary.verified` with `replaced = true` | `PAYOUT_ACCOUNT_CHANGED` (security notice with the 72 h hold) | person | `/money/payout-account` ("Payout account changed", App Flow v1.14) |

`DUES` restriction and lift messages already come from `access.user.restricted` / `.reinstated` ✓.

---

## 19. Privacy and security

- Personal data in money: beneficiary details and name at bank (encrypted, masked copy only in API responses), provider event payloads (encrypted; may hold payer VPA or contact). Never in logs, events, metrics, error extras or `pay_provider_call` (ids, refs, outcome, status, duration only).
- Requests to the provider carry references and amounts; no phone, name or email of a user is sent unless the vendor requires a payer contact for UPI (then decided in the vendor task, **OP-1**).
- `anonymiseSubject(userId)` (money): nulls `pay_beneficiary.details_enc`, `name_at_bank_enc`, keeps `masked` last-4 only as `****`; ledger, payments and provider events are financial records and are kept (schema §10).
- Threats (arch §10 STRIDE rows ✓): payment manipulation → provider truth + amount/order check; double refund → refs, UNKNOWN rule, partial uniques; payout redirection → OTP + selfie + cooling period + name match.
- Webhook: signature first, then storage; invalid signatures counted and alerted above 10 per 5 min.

---

## 20. Contracts

### 20.1 Offered (`modules/money/contracts`; commands join the caller's transaction)

| Contract | Kind | First caller |
|---|---|---|
| `MoneyDues.hasUnpaidSenderDues` ✓, `cashThrottled` ✓ (real from P5-07), `getSummary` | read | shipments, marketplace; money controller |
| `MoneyDues.proposeWriteOff` | command (✋) | backoffice P9-05 |
| `MoneyLedger.postDuesCharge` (optional `grossEarning`, §4.6) | command | P5 tests; marketplace P6-03 (E8, E9); marketplace P7 (E13, E17, E20, E23, E25) |
| `MoneyLedger.postOnlineEarning` (§4.6) | command | marketplace P6-03 (E2 at delivery); P7 (E2 at outcomes) |
| `MoneyCash.recordConfirmation`, `lockConfirmation` (§4.6) | command | marketplace P6-03 |
| `MoneyTax.addGross` (§4.6) | command | money posting contracts (inside the journal); marketplace P7 outcomes |
| `MoneyCheckout.prepare`, `ensureOrder`, `lockAttempt`, `lockAttempts(bookingId)`, `attemptsOf(bookingId)` (unlocked), `refreshForBooking`, `expireOpen`, `summaryForBookings(ids)` | command / read | marketplace P5-04 |
| `MoneyRefunds.createAutomatic(attemptId, reason, payerId)` (P5-04), `request` | command | marketplace P5-04, P7-02/03; backoffice P9-05 (MANUAL) |
| `MoneyPayables.create`, `makeEligible`, `void`, `listForPerson` | command / read | marketplace P6–P7; money P8 |
| `MoneyHolds.place`, `release`, `activeFor` | command / read | custody/marketplace P6, trust P8, backoffice P9-05 |
| `MoneyReleases.plan` | command | marketplace P7 |
| `MoneyBeneficiaries.getVerified` | read | money P8; marketplace/trust ("awaiting account") P7–P8 |
| `MoneyReserve.proposeFund`, `proposeTopUp`, `getReserveBalance` | command (✋) / read | backoffice P9-05 |

### 20.2 Called

| Module | Calls |
|---|---|
| access | `restrict`, `liftRestriction`, `getUserStatus`, `getKycStatus`, `otp.issue`, `otp.consume`, `rematch.start`, `rematch.submit`, `compareLegalName`, `markBeneficiaryChanged` (all ✓); a restriction-age read for **OP-18** |
| platform | kernel services (§1.3) |

### 20.3 Stubs

| Stub | Status after P5 |
|---|---|
| `MoneyDues.hasUnpaidSenderDues`, `cashThrottled` | **completed** (P5-07) |
| Online payment (marketplace §18.3) | **completed** (P5-04) |
| `custody.createDelivery` | still the P4 no-op; online CONFIRMED bookings have `delivery_id` NULL until P6-02 (marketplace OP-33 covers them) |

---

## 21. Names, config, switches, metrics

**Config keys used** (exist in `config.ts` ✓ unless noted): `CFG-PAY-WINDOW` (read by marketplace at accept, P4 ✓), `CFG-PAY-POLL-INTERVAL`, `CFG-PAY-EXPIRY-MAX-DEFER`, `CFG-UNKNOWN-MONEY-ALERT-MINUTES`, `CFG-SETTLEMENT-TOLERANCE-DAYS`, `CFG-REFUND-RETRIES`, `CFG-DUES-THROTTLE`, `CFG-DUES-BLOCK`, `CFG-DUES-MAX-AGE-DAYS`, `CFG-SENDER-DUES-WRITEOFF-DAYS`, `CFG-WRITEOFF-AFTER-DAYS`, `CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE` (hold notice), `CFG-TDS-ENABLED` (hides PAN); **new** `CFG-DUES-LINK-TTL` (**OP-7**). Not used in P5: `CFG-PAY-WINDOW-MAX-EXTENSION` (P9-03), `CFG-REFUND-2P-LIMIT` (P9-05), the fee and share keys (P7).

**Switches:** none new; `SWITCH-PAY-*` read by accept only (§6.6).

**New names for `packages/contracts`:**

| Kind | Names |
|---|---|
| Error codes | `PAYMENT_WINDOW_CLOSED`, `BENEFICIARY_INVALID` (named, not in code), `PAYMENT_UNAVAILABLE`, `NO_DUES_OWED` (**OP-2**) |
| Events | `money.attempt.captured`, `money.refund.succeeded`, `money.refund.failed`, `money.dues.changed`, `money.dues.paid` (✓ named; schemas added); new `money.refund.requested`, `money.release.planned`, `money.link.cancel_due`, `money.provider_event.received`, `money.dues.item_created`, `money.credit.lapsed`, `money.beneficiary.verified`, `money.beneficiary.name_review_needed` (**OP-11**) |
| States and enums | all money CHECK lists of schema §6 (+ `RETRIES_EXHAUSTED`); §3 transition tables; `LEDGER_RULES`, `LEDGER_ACCOUNTS` (with type and scope), `AUTOMATIC_REFUND_REASONS` (`LATE_CAPTURE`, `DUPLICATE_CAPTURE`, `BOOKING_NOT_AWAITING_PAYMENT`), `BENEFICIARY_INVALID_REASONS`, `PAYMENT_ADAPTERS` (`fake`) |
| Staff actions | `DUES_WRITE_OFF` ✋, `RESERVE_FUND` ✋, `RESERVE_TOP_UP` ✋, `PAYOUT_HOLD_PLACE` ⚠, `PAYOUT_HOLD_RELEASE` ⚠, `RECONCILIATION_RESOLVE` ⚠ (**OP-8**) |
| Constants | `CHECKOUT_RATE_LIMIT`, `DUES_LINK_RATE_LIMIT`, `BENEFICIARY_RATE_LIMIT`, `PAYMENT_PROVIDER_TIMEOUT_MS`, `UNKNOWN_RESUBMIT_AFTER_MINUTES` (10, arch ✓) |
| Templates | §18 codes (**OP-13**) |

**Metrics:** `money.provider.call_total{op,outcome}`, `money.provider.latency_ms{op}`, `money.webhook_total{outcome}`, `money.attempt.transition_total{from,to}`, `money.capture.outcome_total{outcome}` (CONFIRMED, AUTO_REFUND:<reason>, AMOUNT_MISMATCH), `money.refund.transition_total{kind,to}`, `money.release.transition_total{to}`, `money.unknown.oldest_age_seconds{kind}`, `ledger.balance_proof.failures_total{check}`, `money.dues_policy.action_total{action}`, `money.writeoff.candidates{role}`, `money.reconcile.items_total{type}`; sweeper backlog per sweeper (kernel).

---

## 22. Requirement-to-test map

"Int" = HTTP or contract test against Testcontainers Postgres and the fake provider; "Unit" = pure; "Conc" = parallel transactions; "Prop" = property-based (fast-check); "E2E" = Playwright. Every test name carries its id.

| Requirement | Test | Level |
|---|---|---|
| P5-01 schema, CHECKs, partial uniques, FKs, grants, triggers | **T-DB-MON-01** each CHECK and unique rejects bad rows (two CREATED/PENDING attempts, two AUTOMATIC refunds per attempt, two OPEN links per person, two VERIFIED beneficiaries, two active holds with one `source_ref`, two PLATFORM_SHARE instructions per booking); append tables refuse UPDATE/DELETE (trigger and grant) | Int |
| `ldg_v_party_dues` | **T-DB-MON-02** written-off unpaid counted; `reversal_decided_at` and fully reversed excluded; role split; oldest age | Int |
| P5-02 balanced journals | **T-LDG-01** unbalanced or one-line journal fails at commit (deferred trigger), not at insert | Int |
| Party balance in the posting transaction; locked last | **T-LDG-02** balance = Σ postings after each post; rollback leaves both unchanged; **T-LDG-03** two postings touching the same accounts in opposite order never deadlock | Int, Conc |
| Sub-ledger rules, chart seed | **T-LDG-04** per-booking postings one per booking; global accounts have no balance row; E24 posts global escrow; scope mismatch refused; lazy account rows unique (NULLS NOT DISTINCT) | Int |
| Rule builders (P5 set) | **T-LDG-05** E1, E4, E4f, E10, E11, E14 (with overpayment), E15, E21, E22 ×2, E24 (both signs), E26, E27 (s > 0 and s = 0) lines and sums | Unit |
| `ledger.balance-proof` | **T-LDG-06** tampered balance row / dues paid ≠ allocations / funded > proportional paid → one alert per check; clean ledger → none | Int |
| P5-03 port contract | **T-PAY-01** every port operation against the fake adapter: idempotent by ref, fetch by ref, `TIMEOUT`/5xx/`FAILED`/`NOT_FOUND` classification | Int |
| Webhook store + outbox; duplicates; signature | **T-PAY-02** valid → 200, one event row, one outbox row; same event id again → 200, nothing new; bad or missing signature → 401, nothing stored; wrong provider → 404 | Int |
| Webhook with DB down (arch §15) | **T-PAY-03** database stopped → 503; provider retry after restart → applied once | Int |
| Provider truth | **T-PAY-04** webhook claims capture, fetch says pending → nothing changes; out-of-order webhooks (failed after captured) → stays SUCCEEDED | Int |
| Amount/order check | **T-PAY-05** captured amount ≠ attempt → attempt FAILED (`AMOUNT_MISMATCH`), recon item, E24, booking not confirmed | Int |
| One order per attempt | **T-PAY-06** `createOrder` timeout → `fetchOrderByRef` before any retry; provider has one order | Int |
| Provider call log, privacy | **T-PAY-07** one `pay_provider_call` per call incl. every refund retry ref; **T-PRV-MON-01** log capture over checkout, refund, link, beneficiary and webhook flows: no VPA, account number, name or phone | Int |
| P5-04 checkout | **T-PAY-10** first call → attempt PENDING + checkout URL (201); second → same (200); **T-PAY-11** FAILED attempt → new attempt; **T-PAY-12** window passed or PAYMENT_EXPIRED → `PAYMENT_WINDOW_CLOSED`; CONFIRMED → `STATE_CONFLICT`; traveler or stranger → `NOT_FOUND`; provider down → `PAYMENT_UNAVAILABLE`, retry reuses the attempt | Int |
| PAY-002, BOOK-003 AC 1 on-time capture | **T-PAY-13** capture ≤ due → E1, booking CONFIRMED, `confirmed_attempt_id`, `custody.createDelivery` spy once, `marketplace.booking.confirmed` (ONLINE), `BOOKING_CONFIRMED` messages | Int |
| PD-31 late capture | **T-PAY-14** capture > due → one AUTOMATIC refund (event redelivered → still one), `REFUND_AUTOMATIC` message | Int |
| PAY-002 other captures | **T-PAY-15** capture after sender cancel, after PAYMENT_EXPIRED, second attempt after confirm → automatic refund of that attempt only; confirming attempt redelivered → no-op | Int |
| Late success transitions | **T-PAY-16** FAILED → SUCCEEDED and EXPIRED → SUCCEEDED applied (and refunded or confirmed by the rules) | Int |
| BOOK-004, PD-08 sweep: check before expire | **T-PAY-17** capture ≤ due known only at the provider → sweep confirms, never expires | Int |
| PD-31 15-minute defer | **T-PAY-18** provider unreachable at due → AAP kept, lease released; past due + `CFG-PAY-EXPIRY-MAX-DEFER` → expired | Int |
| Expiry effects | **T-PAY-19** PAYMENT_EXPIRED, capacity released, shipment OPEN, attempts EXPIRED, `marketplace.booking.expired` (PAYMENT_EXPIRED), `BOOKING_PAYMENT_EXPIRED` | Int |
| Polling | **T-PAY-20** webhook never sent → `poll-pending` confirms within one interval | Int |
| BR-44 switches (Plan P5-04) | **T-PAY-21** `SWITCH-PAY-ONLINE` paused after accept → checkout and confirmation still work; accept while paused → `SERVICE_PAUSED` (`switchKey`) | Int |
| Concurrency: capture vs expiry (P5-11) | **T-PAY-22** capture applied in parallel with the expiry transaction, repeated → always exactly one of {CONFIRMED, PAYMENT_EXPIRED + one automatic refund}; ledger proof clean | Conc |
| P5-05 refund request and success | **T-RFD-01** REQUESTED + E10 committed before the provider call; SUCCEEDED → E11 to booking escrow, `money.refund.succeeded` | Int |
| UNKNOWN resolution | **T-RFD-02** timeout → UNKNOWN; found → applied; not found < 10 min → wait; ≥ 10 min → resubmitted with the same ref; crash after SUBMITTED → resubmitted by ref | Int |
| FAILED retries | **T-RFD-03** FAILED → retries `refund:<id>:2`, `:3`; third FAILED → terminal, one `RETRIES_EXHAUSTED` item, one `money.refund.failed`; FAILED-then-SUCCEEDED (provider later reports success on an old ref) → applied once, no double E11 | Int |
| Alert | **T-RFD-04** UNKNOWN older than `CFG-UNKNOWN-MONEY-ALERT-MINUTES` → alert and gauge | Int |
| P5-06 payable items | **T-PBL-01** create PENDING_WINDOW/ELIGIBLE; under an active hold → ON_HOLD; `makeEligible`; `void` from the three states; `void` IN_PAYOUT → `STATE_CONFLICT` | Int |
| Holds | **T-HLD-01** booking, person, item targets; release → ELIGIBLE or PENDING_WINDOW by `eligible_at`; two holds → ON_HOLD until both released; same `sourceRef` twice → one hold; **T-HLD-02** staff `PAYOUT_HOLD_PLACE` refused for SUPPORT (`FORBIDDEN`), audited for OPS | Int |
| Platform-share release | **T-RIN-01** `plan` → PLANNED → SUBMITTED → DONE → E4 against the booking escrow; second `plan` → same row | Int |
| P5-06a, P5-11 release instruction failures | **T-RIN-02** UNKNOWN → `fetchTransferByRef` DONE/FAILED applied; not found ≥ 10 min → same ref resubmitted; **T-RIN-03** FAILED → SUBMITTED with `…:2`; after `CFG-REFUND-RETRIES` attempts stays FAILED with exactly one reconciliation item and leaves the due set; **T-RIN-04** two workers never submit one row twice | Int, Conc |
| P5-07 dues charge and reads | **T-DUE-01** `postDuesCharge` → item, credit, journal, `money.dues.changed`, `DUES_ADDED`; **T-DUE-02** any sender dues (incl. written-off) → publish, request, accept `DUES_BLOCKED` through the real read; reversal decided → not blocked; **T-DUE-03** traveler dues ≥ throttle → cash legs hidden (P4 T-MTC-05 with the real read); sender dues never throttle | Int |
| Payment link | **T-DUE-04** amount = outstanding; second call reuses; outstanding changed → old link cancelled at the provider, new one; `NO_DUES_OWED`; provider down → `PAYMENT_UNAVAILABLE` | Int |
| Allocation, E14, E15 | **T-DUE-05** payment applied oldest first across both roles; partial payment; `money.dues.paid`; **T-DUE-06** credit funded in proportion (rounded down, remainder at full payment), DUES_FUNDED MERCHANT item ELIGIBLE | Int |
| Overpayment | **T-DUE-07** cancelled link paid after the dues were cleared → E14 excess to refunds in transit, `DUES_OVERPAYMENT` refund → E11 merchant; no balance kept | Int |
| Re-verify on change | **T-DUE-08** link payment racing a new dues charge → retried, allocation consistent | Conc |
| `dues-age`, `writeoff-candidates` | **T-DUE-09** item crossing max age → `money.dues.changed`; restricted person whose rule is no longer met → event; **T-DUE-10** candidates per rule (both roles) | Int |
| Write-off E26/E21 | **T-DUE-11** two-person (same approver → `FORBIDDEN`); E26 lapses credits and tells the traveler; E21; written-off dues keep blocking and restricting | Int |
| E27 revival (P5-11 item) | **T-DUE-12** written-off sender dues paid by link → E27, lapsed credits revived oldest first as ELIGIBLE items; written-off traveler dues paid by link → E27 with s = 0, **no E14** | Int |
| `GET /me/dues` | **T-DUE-13** shape, SUSPENDED served, other users' items never shown | Int |
| P5-07a amount trigger | **T-DPO-01** sender + traveler dues together ≥ `CFG-DUES-BLOCK` → `DUES` restriction | Int |
| Age trigger | **T-DPO-02** one item older than `CFG-DUES-MAX-AGE-DAYS` (either role) → restriction via `dues-age` | Int |
| Written-off keeps counting | **T-DPO-03** written-off traveler recovery dues unpaid → restriction stays open | Int |
| Auto-lift | **T-DPO-04** lifts on payment; on a reversal seeded through the posting API (end to end with E23R/E25R in P7-09; netting in P8-07) | Int |
| Staff cannot lift `DUES` | **T-DPO-05** `access.liftRestriction(…, 'DUES', STAFF)` → `RESTRICTION_NOT_LIFTABLE` | Int |
| Idempotent, own transaction | **T-DPO-06** redelivered event → no second restriction row; a rolled-back posting emits nothing | Int |
| Lift resumes publishing | **T-DPO-07** lift → `access.user.reinstated` → P4 resume restores the trip (T-CAS-05 path) | Int |
| P5-08 first account | **T-BEN-01** OTP + selfie + validation → VERIFIED; `markBeneficiaryChanged` not called | Int |
| Replacement | **T-BEN-02** second account → old REPLACED, `markBeneficiaryChanged`, `PAYOUT_ACCOUNT_CHANGED`, hold notice in `GET` | Int |
| Failures | **T-BEN-03** wrong OTP / selfie mismatch → nothing changes; **T-BEN-04** provider rejects → FAILED `BENEFICIARY_INVALID`; **T-BEN-05** name mismatch → PENDING, review item opened, `202`; **T-BEN-06** payee registration only when the adapter requires it; **T-BEN-07** KYC not verified → `KYC_REQUIRED`; rate limit; encrypted at rest, masked in responses, anonymised by `anonymiseSubject` | Int |
| P5-09 reconciliation | **T-RCN-01** orphan capture (known attempt → applied; unknown → E24); **T-RCN-02** settlement pending then found; **T-RCN-03** missing after tolerance → hold; **T-RCN-04** amount mismatch → hold + E24; **T-RCN-05** fees → E4f, variance item; **T-RCN-06** status mismatch → provider truth applied; **T-RCN-07** resolving releases the holds; re-run of a date creates no duplicates | Int |
| E22 reserve | **T-RCN-08** fund and top-up two-person; balances | Int |
| P5-10 screens | **T-E2E-MON-01** sender pays on the fake checkout → CONFIRMED screen; **T-E2E-MON-02** Fail → Try again; window closed copy; **T-E2E-MON-03** dues banner → `/money/dues` → pay → banner gone; **T-E2E-MON-04** add then replace payout account (stub OTP and selfie), 72 h notice only on replace; axe, CSP, budget | E2E |
| Notifications | **T-NTF-MON-01** each §18 template rendered for its event, routed to the right person and deep link | Int |
| P5-11 ledger properties | **T-LDG-10** random sequences of checkouts, captures (on time, late, duplicate), expiries, refunds (success, timeout, failure), dues charges, link payments (under, exact, over), write-offs and revivals → every journal balances; party balance = Σ postings; contingent funded ≤ proportional paid at all times; no payable item amount < 0; every booking whose attempts and refunds are final has zero `customer_funds_held` and escrow sub-ledgers | Prop |
| **P5 exit** (integration) | **T-PAY-40** fake-adapter payment confirms a booking; late capture refunded automatically; ledger proof passes after T-LDG-10; dues seeded above `CFG-DUES-BLOCK` restrict and paying them lifts | Int |
| **P5 exit** (vendor sandbox) | **T-E2E-MON-05** the same on the chosen vendor's sandbox on staging (waits for **OP-1** and staging deploys) | E2E (staging) |
| Handover postings (P6-03) | E8 / E9 and E2 at delivery with its ESCROW payable item, `pay_person_fy_gross` — tested in the custody specification (**T-CSH-01**, **T-CSH-02**, **T-FYG-01**) | — |
| Later phases | E12/E13/E2 at outcomes/E3/E17/E20/E23/E25/E28 and E23R/E25R (P7), payouts, netting, E5–E7, E27 netting (P8), escrow residual (**OP-9**), manual refunds and finance screens (P9-05), payment-window extension (P9-03), live provider (P11-02) | — |

---

## 23. Open values for the product owner

Values P5 reads or shows that are PROPOSED or TBD in PRD Appendix A (or new here). Stage P refuses to start while a TBD key has no final value (PRD Appendix A).

| Key / item | Current value | Status | Needed by |
|---|---|---|---|
| Payment vendor (OQ-19, arch X-1) | — (Razorpay test mode available for trials) | **Open** | vendor adapter task, staging, P5 exit demo (**OP-1**) |
| `CFG-PAY-WINDOW` | 15 min | PROPOSED | P5-04 (in use since P4) |
| `CFG-PAY-POLL-INTERVAL` | 2 min | PROPOSED | P5-04 |
| `CFG-UNKNOWN-MONEY-ALERT-MINUTES` | 60 | PROPOSED | P5-05 |
| `CFG-SETTLEMENT-TOLERANCE-DAYS` | 3 | PROPOSED (depends on the vendor) | P5-09 |
| `CFG-REFUND-RETRIES` | 3 (read as three attempts in total, **OP-22**) | PROPOSED | P5-05, P5-06a |
| `CFG-SENDER-DUES-WRITEOFF-DAYS` | 180 | PROPOSED (PD-35) | P5-07 |
| `CFG-WRITEOFF-AFTER-DAYS` | 90 | PROPOSED (PD-10) | P5-07 |
| `CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE`, `-PHONE-CHANGE` | 72 h | PROPOSED | P5-08 notice; P8 run |
| `CFG-GST-RATE` | 18 % | PROPOSED (CA) | ledger lines from P6 |
| `CFG-TDS-ENABLED` | false | PROPOSED (CA) | PAN field, P8 |
| `CFG-DUES-LINK-TTL` (new) | 24 h | PROPOSED here (**OP-7**) | P5-07 |
| Rate limits `CHECKOUT_RATE_LIMIT`, `DUES_LINK_RATE_LIMIT`, `BENEFICIARY_RATE_LIMIT`; provider timeout | 10/booking/h; 10/user/h; 5/user/day; 10 s | PROPOSED here | P5 |
| Job times (dues-age 00:30, write-off list 01:00, balance proof 03:00, reconcile 07:00 IST) | — | PROPOSED here | P5 |
| `CFG-SENDER-CANCEL-FEE` (OQ-16 value), `CFG-SENDER-LATE-REFUND-PCT`, `CFG-TRAVELER-COMP-SHARE`, `CFG-MISSED-HANDOVER-FEE`, `CFG-MISSED-FEE-TRAVELER-SHARE` | — | **TBD** (OQ-16) | not P5; P7 (booking snapshot, marketplace OP-26) |
| `CFG-REFUND-2P-LIMIT` | ₹1,000 | PROPOSED | P9-05 |
| `CFG-PAY-WINDOW-MAX-EXTENSION` | 10 min, once | PROPOSED | P9-03 |
| `CFG-PAYOUT-RUN-SCHEDULE` time of day | — | TBD | P8 |
| Compensation reserve amount (OQ-17) | — | **Open** | before Stage P (E22 command exists from P5) |
| Counsel: funds-flow model (PD-36, arch X-3); CA review of E1–E29 (X-4) | — | External | before Stage P |

---

## 24. Open points

### 24.1 Block P5 coding or the P5 exit

| # | Point | Recommendation |
|---|---|---|
| **OP-1** | The payment vendor is **not chosen** (arch X-1, OQ-19; Plan P5 gate "payment vendor sandbox"). The product owner has a **Razorpay test-mode account for trials only** (`RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` in the local `.env`); a better option may still be chosen. Whatever vendor is chosen must meet the arch §8.5.2 hard criteria: (1) customer funds held until GoParcel releases them, partial releases to several destinations; (2) payouts from the merchant balance to validated beneficiaries; (3) payment links with fixed amount, expiry, cancellation; (4) every money call idempotent by GoParcel's reference or fetchable by it; (5) settlement and payout reports carrying those references; (6) beneficiary validation and signed webhooks. For reference, Razorpay would map (1) Route, (2) RazorpayX Payouts, (3) Payment Links, (6) RazorpayX fund-account validation + signed webhooks; (4)/(5) to verify | Accept: build and merge all of P5 against the **fake adapter** (§5.3), as P3 did for train data (network OP-23). All vendor-specific code stays inside one adapter behind the port, so changing vendor later replaces only that adapter, its webhook parsing, report parsing and checkout redirect. The vendor adapter (with recorded-response contract tests) and the sandbox exit demo become a follow-up task once the vendor is chosen; Razorpay test mode may be used for that task's trials meanwhile. Soft criteria: hosted/redirect checkout without a third-party script (**OP-16**), sandbox webhooks to a public URL. **Doc change:** Plan P5 Gate and Exit (+ vendor adapter task row), arch §8.6 "Adapters" (`fake` for local/CI; the vendor's adapter for sandbox and live) and port (`checkoutDescriptor`), arch §18 X-1 note |
| **OP-2** | Two codes named in arch §9.5 / App Flow §9 have no status and are not in `errors.ts` (`PAYMENT_WINDOW_CLOSED`, `BENEFICIARY_INVALID`); P5 needs two more (`PAYMENT_UNAVAILABLE` for an unreachable provider, `NO_DUES_OWED`) | Accept §16 (409, 409, 503, 409). **Doc change:** arch §9.1 money code table; App Flow §9 copy rows for the two new codes |
| **OP-3** | Money (L2) cannot read `bkg_booking`, so the checkout endpoint, the capture handler and the payment-due sweeper must be marketplace use cases; the marketplace spec (part 1) describes only P4 | Accept §6.1, §6.3, §6.4 as written; the marketplace controller owns `POST /bookings/{id}/payments` and calls `MoneyCheckout`. **Doc change:** marketplace spec §3 (row built), §13.1 (endpoint), §15 (handler, sweeper), §18.3 (stub completed) |
| **OP-4** | After the sweep has confirmed a booking from attempt X, the later `money.attempt.captured` for X is indistinguishable from a second capture (which must be refunded) | Accept: `bkg_booking.confirmed_attempt_id uuid NULL` (FK → `pay_payment_attempt`, higher → lower allowed), set on every online confirmation. **Doc change:** Database Schema §8.2, marketplace spec §2.1 |
| **OP-5** | Schema details P5 needs: (a) one live attempt per booking must include CREATED (the order is created after the row commits); (b) `pay_provider_event.refs`; (c) `pay_dues_payment_link.checkout_url`; (d) `pay_hold.source_ref` + partial unique for idempotent holds; (e) partial unique `(booking_id, kind)` on release instructions (the `ref` changes on retry); (f) `pay_reconciliation_item.target_type/target_id` and partial unique `(type, provider_ref) WHERE OPEN` | Accept all six (§2.1). **Doc change:** Database Schema §6.1; arch §8.6 "One PENDING attempt per booking" → "one CREATED or PENDING" and §11.4 row |
| **OP-6** | Refunds and release instructions "go to finance as a reconciliation item" after the last retry, but no item type fits; arch §7.6 has `resolve-unknown` sweep only UNKNOWN refunds, leaving FAILED refunds with retries left unswept | Accept: type `RETRIES_EXHAUSTED`; `resolve-unknown` also takes FAILED refunds with `attempt_no < CFG-REFUND-RETRIES`; the exhausted item is created in the transaction that records the last failure. **Doc change:** Database Schema §6.1 CHECK; arch §8.6 reconciliation table, §7.6 row |
| **OP-7** | Dues links need an expiry (schema `expires_at`, arch criterion 3) but PRD Appendix A has no key | Accept `CFG-DUES-LINK-TTL` = 24 h [PROPOSED]. **Doc change:** PRD Appendix A; contracts `config.ts`, `config.yaml` |

### 24.2 Change other approved documents (decide at approval; not blocking the first P5 tasks)

| # | Point | Recommendation |
|---|---|---|
| **OP-8** | P5-07/P5-09 name write-off and reserve "commands", but the finance console and admin endpoints are P9-05 | Accept: P5 ships the contracts and the approval action handlers (`DUES_WRITE_OFF`, `RESERVE_FUND`, `RESERVE_TOP_UP`, `PAYOUT_HOLD_PLACE`, `PAYOUT_HOLD_RELEASE`, `RECONCILIATION_RESOLVE`) tested through the contract; P9-05 adds endpoints and screens. **Doc change:** Plan P5-07/P5-09/P9-05 wording (one clause each) |
| **OP-9** | `ESCROW_RESIDUAL` needs "terminal booking", which money may not read | Accept: a marketplace-owned nightly check (from P7, when terminal money outcomes exist) lists terminal bookings and calls `MoneyReconciliation.checkEscrowResidual(bookingIds)`; P5 builds no residual check (the property test T-LDG-10 covers P5 flows). **Doc change:** arch §8.6 table note; Plan P7 row |
| **OP-10** | Arch §7.2 "Dues payment captured" lists no lock for the overpayment refund insert | Accept: add "refund insert (`DUES_OVERPAYMENT`, rank 11)" before the payable-item inserts (§10.5). **Doc change:** arch §7.2 row |
| **OP-11** | Events P5 needs that the arch §7.5 catalogue lacks: `money.refund.requested` (PD-31 message and submission), `money.dues.item_created`, `money.credit.lapsed` (PD-35 "traveler is told"), `money.beneficiary.verified`, `money.beneficiary.name_review_needed`, and own events (`money.release.planned`, `money.link.cancel_due`, `money.provider_event.received`); PAYMENT_EXPIRED reuses `marketplace.booking.expired` with `status` and `fromStatus` | Accept §17.1. **Doc change:** arch §7.5 catalogue rows and the `marketplace.booking.*` payload note |
| **OP-12** | Arch §7.5 says marketplace subscribes to `money.dues.paid` to "re-enable cash", but the throttle is read live by matching (`cashThrottled`), so there is nothing to re-enable | Accept: no marketplace subscriber. **Doc change:** arch §7.5 row (subscribers: comms) |
| **OP-13** | App Flow §10 has no row for payment expired, credit lapsed, payout account changed; comms needs the templates of §18 | Accept §18; English copy from the team, Hindi from a native speaker. **Doc change:** App Flow §10 three rows; comms template registry (seed migration) |
| **OP-14** | KYC-004 "name mismatch → ops review" needs a review-item type and a decision; arch §9.5 lists only `POST /me/beneficiaries` but OTP + selfie need a second step | Accept: `POST /me/beneficiaries/{id}/verify` and `GET /me/beneficiaries`; review type `BENEFICIARY_NAME_REVIEW` opened by backoffice on `money.beneficiary.name_review_needed`; the approve/reject decision command (→ VERIFIED / FAILED) arrives with the P9 review screens; until then the account stays "in review". **Doc change:** arch §9.5; backoffice spec (type, subscriber, SLA); Plan P9-07 |
| **OP-15** | The pay-status page and cancelled/expired bookings must show payment and refund status (App Flow §4 "money summary"), but the booking body has none | Accept `payment` block in the booking body from `MoneyCheckout.summaryForBookings`. **Doc change:** marketplace spec §13.2 |
| **OP-18** | Traveler write-off candidates count `CFG-WRITEOFF-AFTER-DAYS` "after the hard block", but money cannot see when the `DUES` restriction opened | Accept: `idn_v_user_status` adds `dues_restricted_since` (opened_at of the open `DUES` row). **Doc change:** access spec §2.2 view and §14; Database Schema §11 |
| **OP-19** | `money.poll-pending` in arch §7.6 is for attempts only; refunds SUBMITTED and links need the same safety net for missed webhooks | Accept §6.5. **Doc change:** arch §7.6 scheduled-jobs line |
| **OP-22** | PRD PAY-005 "retried `CFG-REFUND-RETRIES` times" reads as 1 + 3 attempts; arch §7.6/§8.7 ("attempt_no below `CFG-REFUND-RETRIES`") as 3 in total; first refund ref format | Accept 3 attempts in total and `refund:<id>:1` as the first ref (schema format). **Doc change:** PRD PAY-005 one word ("attempted") |

### 24.3 Minor (detail; no document change)

| # | Point | Recommendation |
|---|---|---|
| **OP-16** | Hosted redirect checkout keeps third-party scripts off our pages (CSP, 170 KB budget); some vendors push a JS widget | Accept redirect for P5 (fake adapter); if the chosen vendor needs a script, its task updates CSP and checks the budget |
| **OP-17** | The fake checkout page is a test hook | Fake-providers only; never deployed (env refuses `fake` outside local/CI) |
| **OP-20** | Webhook path `/webhooks/{provider}` with provider = adapter name | Accept; one route for all payment adapters |
| **OP-21** | Two-person roles for write-off and reserve | FINANCE proposes; FINANCE or SA approves (PRD §3.5, PAY-009/010) |
| **OP-23** | A hold placed while an item is IN_PAYOUT cannot stop a submitted leg | The item is re-evaluated (→ ON_HOLD) only if its leg fails (P8) |
| **OP-24** | `FEE_VARIANCE` needs an expected fee | The adapter declares its fee schedule; any difference opens an item (no threshold key until finance asks) |
| **OP-25** | Payee registration may or may not be required by the vendor | Fake adapter toggles it so both paths are tested |
| **OP-26** | PAN collection waits for the CA (`CFG-TDS-ENABLED` false) | Not built in P5; the field and `WithholdingPolicy` arrive with P8 |
| **OP-27** | No journal idempotency key | Exactly-once comes from the winning conditional transition in the same transaction; property and redelivery tests prove it |
| **OP-28** | Accounts with a negative party balance are expected for receivables only | Balance proof checks equality, not sign; T-LDG-10 checks no payable item below zero |
| **OP-29** | AAP bookings created in P4 (no payment possible then) | They are payable from P5 if still inside their window; the sweep expires the rest on its first run (alpha data only) |
| **OP-30** | P5 confirms online bookings without a delivery (custody P6) | Same as cash bookings in P4 (marketplace OP-33): P6-02 creates their deliveries |

---

## 25. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 30 Dec 2026 | First draft for product-owner review (P5 spec gate), against PRD v2.15, Architecture v1.31, Database Schema v1.11, App Flow v1.11, Implementation Plan v1.16, TRD v1.6, platform v1.12, access v1.11, marketplace v1.1, shipments v1.6, backoffice v1.3, comms v1.1 |
| 1.1 | 30 Dec 2026 | **APPROVED by the product owner with the P5-03 pull request**: §5.1 `capabilities()` is a port call; §5.2 empty `PAYMENT_ADAPTER` outside local/CI = no provider configured until the vendor adapter (OP-1; for review); §5.3 test-support control routes; §5.5 `processed_at` set once from NULL (schema v1.13). Architecture v1.34 carries OP-1 (§8.6 port and adapters, §18 X-1) and OP-11 (`money.provider_event.received`) |
| 1.2 | 30 Dec 2026 | **APPROVED by the product owner with the P5-04 pull request**: §6.7 as built — checkout transaction A detached and the 200/201 replayed as sent; FAILED `createOrder` → `PAYMENT_UNAVAILABLE`; older live attempt superseded; E24 guarded by the reconciliation-item insert; capture handler decides on the event's `capturedAt`; `createAutomatic(attemptId, reason, payerId)`; sweep re-checks the attempts after `capacity.release` and releases a deferred lease; `poll-pending` a leased sweeper every minute; automatic refund REQUESTED with E10 until P5-05 submits it; `BOOKING_PAYMENT_EXPIRED` handler; `payment.refunds` for the sender only. §20.1 `lockAttempts`, `attemptsOf`. Other documents: marketplace 1.2 (OP-3, OP-4, OP-15), Architecture v1.35 (OP-2, OP-11, OP-19), Database Schema v1.14 (OP-4), App Flow v1.12 (OP-2, OP-13), platform 1.13 (`sweep.release`, `Idempotency.respondWith`) |
| 1.3 | 31 Dec 2026 | **APPROVED by the product owner with the P5-05 pull request**: §7.6 as built — `pay_refund.payer_person_id` (schema v1.15) carried as `personId` in `money.refund.succeeded` / `.failed` for `REFUND_SUCCEEDED` / `REFUND_DELAYED`; `MoneyRefunds.request` takes `payerId`; TIMEOUT → fetch by ref once before UNKNOWN; webhook refs applied as named, so `FAILED → SUCCEEDED` on an earlier ref (§3); `resolve-unknown` alert memory per process, age from `submitted_at`; `poll-pending` takes SUBMITTED refunds; fake control route `movements/settle`; payable-item hold on `RETRIES_EXHAUSTED` left to P5-06/P5-09 |
| 1.4 | 31 Dec 2026 | **APPROVED by the product owner with the P5-06a pull request**: §3 release instruction adds `FAILED → DONE` (late success on an earlier ref) and resubmission keeping UNKNOWN; §9.1 as built — TIMEOUT → fetch by ref once before UNKNOWN; release refs of any attempt resolve to their instruction and are applied as named; `money.poll-pending` also resolves SUBMITTED instructions; the UNKNOWN alert with `kind=RELEASE_INSTRUCTION`; no outbox event on DONE or last failure; DEDUCTIONS submission with P8 |
| 1.5 | 31 Dec 2026 | **APPROVED by the product owner with the P5-07 pull request**: §10.9 as built. Dues services split between `MoneyModule` and `PaymentsModule`. The refund and payable-item rows are inserted after the locks, which keeps the lock order. `money.dues.paid` is emitted only when an amount is applied. A second payment on a PAID link is left to reconciliation. Only FINANCE may propose a write-off. Template copy awaits review. Other documents: Architecture 1.38 (OP-2, OP-10, OP-11, OP-12), PRD 2.16 (OP-7), access 1.12 and Database Schema 1.16 (OP-18), App Flow 1.13 (OP-2, OP-13), Plan 1.17 (OP-8) |
| 1.6 | 31 Dec 2026 | **APPROVED by the product owner with the P5-08 pull request**: §12.3 as built — earlier PENDING rows are superseded on a new start, the OTP and the selfie are committed before validation, `rematch.submitForOwner`, the per-person activation lock, `holdUntil` only while ahead, no `pay_hold` (the cooling period is `markBeneficiaryChanged`), `anonymiseSubject` with `details_enc` NULL-able (schema v1.17), template `PAYOUT_ACCOUNT_CHANGED`; §18 App Flow row (v1.14). OP-14 delivered with backoffice v1.4, architecture v1.39 and Plan v1.18 |
| 1.7 | 31 Dec 2026 | **APPROVED by the product owner with the P5-09 pull request**: §13.3 as built — report window fetched before concluding, retries then alert; report-row items keyed by the provider row id, resolved items never reopened; second payment on a PAID link → `ORPHAN_CAPTURE` + E24 (§10.9); unknown refund / transfer refs → `STATUS_MISMATCH`; E24 sign for money out; E4f once per fee row (schema v1.18 index) and the port's `expectedFeePaise` (OP-24); holds of MISSING_AT_PROVIDER / AMOUNT_MISMATCH / RETRIES_EXHAUSTED (after commit, and by every run); `RECONCILIATION_RESOLVE` FINANCE only; reserve commands. Other documents: Implementation Plan 1.19 (OP-8, P5-09 and P9-05 clauses), Database Schema 1.18 (E4f index), PRD 2.17 (§3.5 row "Resolve reconciliation item") |
| 1.8 | 31 Dec 2026 | **APPROVED by the product owner with the P5-10 pull request**: §14.1 as built — checkout as a top-level navigation (OP-16), status polling and timeout, `?paid=1`, no price breakdown in the booking body; booking detail pay link and refunds (OP-15); dues return remembered in the tab (the link has no return address); the `DUES` banner amount; the payout-account flow (code kept for one verify call, wrong code reuses the selfie, resend = new start, in-page stub selfie through access `POST /kyc/rematch/{id}/stub-result`); `PAYMENT_DUE` built (§18, §6.7 note); per-route budgets. Other documents: access 1.14 |
| 1.9 | 1 Jan 2027 | **APPROVED by the product owner with the P6-03 pull request** (custody specification OP-5, OP-6, OP-31): §1.2 — cash confirmation, E8/E9, E2 at the normal online delivery and `pay_person_fy_gross` are P6-03 (E2 at outcomes stays P7); §2.1 — `pay_cash_confirmation`, `pay_person_fy_gross` written from P6-03 (amount E, FY in IST); §2.4 — rank 17.5 `pay_person_fy_gross`; new §4.6 — `MoneyCash.recordConfirmation` / `lockConfirmation`, `MoneyLedger.postOnlineEarning` (E2 + ESCROW `EARNING` payable item), `postDuesCharge` optional `grossEarning`, `MoneyTax.addGross` (upsert at rank 17.5 inside the posting contracts); §20.1 — the new contracts and callers; §22 — handover postings tested by T-CSH-01, T-CSH-02, T-FYG-01 (custody specification) |
