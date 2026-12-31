// Money module value lists (payments `pay_*`, ledger `ldg_*`): Database Schema §6.1, §6.2; architecture §7.1, §8.5;
// docs/approved/modules/money.md §2. Each list named in a comment as a CHECK is exactly a CHECK constraint of the
// P5-01 migration; the database test compares them. The state-machine transition tables (money spec §3) are added
// by the tasks that build each machine (P5-04 … P5-09).

// --- Payments (schema §6.1) ----------------------------------------------------------------------------------

/**
 * Payment adapters (money spec §2.1, §5; OP-1): `pay_payment_attempt.provider` and `pay_provider_event.provider`
 * CHECK. The payment vendor is not chosen yet; its adapter name is added here (and to the CHECKs) by the vendor
 * adapter task.
 */
export const PAYMENT_ADAPTERS = ['fake'] as const;
export type PaymentAdapter = (typeof PAYMENT_ADAPTERS)[number];

/**
 * Payment port (money spec §5.1, §21 constants): a provider call that has not answered after this long is
 * classified `TIMEOUT` (the caller treats the outcome as unknown). [PROPOSED] 10 s.
 */
export const PAYMENT_PROVIDER_TIMEOUT_MS = 10_000;

/**
 * Fixed fake payment settings for local and ci (money spec §5.2): they point at the payment fake of
 * apps/fake-providers and are refused in any other environment. Also the defaults when the variables are empty in
 * local and ci.
 */
export const LOCAL_TEST_PAYMENT_BASE_URL = 'http://127.0.0.1:4010/payments';
export const LOCAL_TEST_PAYMENT_API_KEY_ID = 'local-fake-payment-key-id';
export const LOCAL_TEST_PAYMENT_API_KEY_SECRET = 'local-fake-payment-key-secret';
export const LOCAL_TEST_PAYMENT_WEBHOOK_SECRET = 'local-fake-payment-webhook-secret';
export const LOCAL_TEST_PAYMENT_RETURN_BASE_URL = 'http://127.0.0.1:3001';

/** `pay_payment_attempt.status` (schema §6.1; architecture §7.1 payment attempt). */
export const PAYMENT_ATTEMPT_STATUSES = [
  'CREATED',
  'PENDING',
  'SUCCEEDED',
  'FAILED',
  'EXPIRED',
] as const;
export type PaymentAttemptStatus = (typeof PAYMENT_ATTEMPT_STATUSES)[number];

/**
 * A live attempt: at most one per booking (partial unique index, money spec OP-5 a) and swept by
 * `money.poll-pending`.
 */
export const PAYMENT_ATTEMPT_LIVE_STATUSES = [
  'CREATED',
  'PENDING',
] as const satisfies readonly PaymentAttemptStatus[];

/**
 * Payment attempt transitions (money spec §3; architecture §7.1; P5-04): the order is created after the row commits
 * (CREATED → PENDING); provider truth may arrive before the order id is stored (CREATED → final); a late success turns a
 * FAILED or EXPIRED attempt into SUCCEEDED (PAY-002).
 */
export const PAYMENT_ATTEMPT_TRANSITIONS = {
  CREATED: ['PENDING', 'SUCCEEDED', 'FAILED', 'EXPIRED'],
  PENDING: ['SUCCEEDED', 'FAILED', 'EXPIRED'],
  FAILED: ['SUCCEEDED'],
  EXPIRED: ['SUCCEEDED'],
} as const satisfies Partial<Record<PaymentAttemptStatus, readonly PaymentAttemptStatus[]>>;

/** True when money spec §3 allows `from → to` for a payment attempt. */
export function isPaymentAttemptTransition(
  from: PaymentAttemptStatus,
  to: PaymentAttemptStatus,
): boolean {
  const allowed = (
    PAYMENT_ATTEMPT_TRANSITIONS as Partial<
      Record<PaymentAttemptStatus, readonly PaymentAttemptStatus[]>
    >
  )[from];
  return allowed?.includes(to) ?? false;
}

/** `pay_payment_attempt.failure_code` set by GoParcel (money spec §6.2); provider codes are stored as given. */
export const AMOUNT_MISMATCH_FAILURE = 'AMOUNT_MISMATCH';

/** `pay_state_event.aggregate_type` of a payment attempt and of a refund (money spec §3). */
export const PAYMENT_ATTEMPT_AGGREGATE = 'pay_payment_attempt';
export const REFUND_AGGREGATE = 'pay_refund';

/**
 * Why a capture is refunded automatically (`pay_refund.reason` of an AUTOMATIC refund; money spec §6.3, PD-31):
 * captured after the deadline, after another attempt confirmed the booking, or when the booking no longer awaits payment.
 */
export const AUTOMATIC_REFUND_REASONS = [
  'LATE_CAPTURE',
  'DUPLICATE_CAPTURE',
  'BOOKING_NOT_AWAITING_PAYMENT',
] as const;
export type AutomaticRefundReason = (typeof AUTOMATIC_REFUND_REASONS)[number];

/** `pay_refund.kind` (schema §6.1). At most one AUTOMATIC refund per payment attempt (partial unique index). */
export const REFUND_KINDS = [
  'AUTOMATIC',
  'CANCELLATION',
  'OUTCOME',
  'MANUAL',
  'DUES_OVERPAYMENT',
  'FEE_REVERSAL',
] as const;
export type RefundKind = (typeof REFUND_KINDS)[number];

/** `pay_refund.status` (schema §6.1; architecture §7.1 refund). */
export const REFUND_STATUSES = [
  'REQUESTED',
  'SUBMITTED',
  'SUCCEEDED',
  'FAILED',
  'UNKNOWN',
] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/**
 * Refund transitions (money spec §3, §7; architecture §7.1, §8.6; P5-05). SUBMITTED → final or UNKNOWN; UNKNOWN →
 * final (resubmission with the same ref keeps UNKNOWN); FAILED → SUBMITTED is the retry with a new attempt and ref
 * while `attempt_no < CFG-REFUND-RETRIES`; FAILED → SUCCEEDED when the provider later reports success on an earlier
 * ref of the same refund (T-RFD-03, money spec §7.6).
 */
export const REFUND_TRANSITIONS = {
  REQUESTED: ['SUBMITTED'],
  SUBMITTED: ['SUCCEEDED', 'FAILED', 'UNKNOWN'],
  UNKNOWN: ['SUCCEEDED', 'FAILED'],
  FAILED: ['SUBMITTED', 'SUCCEEDED'],
} as const satisfies Partial<Record<RefundStatus, readonly RefundStatus[]>>;

/** True when money spec §3 allows `from → to` for a refund. */
export function isRefundTransition(from: RefundStatus, to: RefundStatus): boolean {
  const allowed = (REFUND_TRANSITIONS as Partial<Record<RefundStatus, readonly RefundStatus[]>>)[
    from
  ];
  return allowed?.includes(to) ?? false;
}

/** Refund states swept by `money.poll-pending` and `money.resolve-unknown` (money spec §2.1 due index). */
export const REFUND_DUE_STATUSES = [
  'UNKNOWN',
  'FAILED',
  'SUBMITTED',
] as const satisfies readonly RefundStatus[];

/** `pay_beneficiary.kind` (schema §6.1). */
export const BENEFICIARY_KINDS = ['UPI', 'BANK'] as const;
export type BeneficiaryKind = (typeof BENEFICIARY_KINDS)[number];

/** `pay_beneficiary.status` (schema §6.1). At most one VERIFIED per person (partial unique index). */
export const BENEFICIARY_STATUSES = ['PENDING', 'VERIFIED', 'FAILED', 'REPLACED'] as const;
export type BeneficiaryStatus = (typeof BENEFICIARY_STATUSES)[number];

/**
 * Beneficiary transitions (money spec §3, §12; P5-08): PENDING → VERIFIED (validation, name match, payee) or FAILED
 * (the provider rejected the account, or a newer start superseded it); VERIFIED → REPLACED when a newer one is verified.
 */
export const BENEFICIARY_TRANSITIONS = {
  PENDING: ['VERIFIED', 'FAILED'],
  VERIFIED: ['REPLACED'],
} as const satisfies Partial<Record<BeneficiaryStatus, readonly BeneficiaryStatus[]>>;

/** True when money spec §3 allows `from → to` for a beneficiary. */
export function isBeneficiaryTransition(from: BeneficiaryStatus, to: BeneficiaryStatus): boolean {
  const allowed = (
    BENEFICIARY_TRANSITIONS as Partial<Record<BeneficiaryStatus, readonly BeneficiaryStatus[]>>
  )[from];
  return allowed?.includes(to) ?? false;
}

/** The safe extra `reason` of `BENEFICIARY_INVALID` (money spec §12.1 step 2, §16). */
export const BENEFICIARY_INVALID_REASONS = [
  'ACCOUNT_INVALID',
  'ACCOUNT_CLOSED',
  'UNSUPPORTED',
] as const;
export type BeneficiaryInvalidReason = (typeof BENEFICIARY_INVALID_REASONS)[number];

/** Format checks of `POST /me/beneficiaries` (money spec §12.1 step 1): UPI `handle@psp`, IFSC, 9–18 digit account. */
export const UPI_ID_PATTERN = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const BANK_ACCOUNT_NUMBER_PATTERN = /^[0-9]{9,18}$/;

/** `pay_cash_confirmation.stage` (schema §6.1). */
export const CASH_CONFIRMATION_STAGES = ['PICKUP', 'DELIVERY'] as const;
export type CashConfirmationStage = (typeof CASH_CONFIRMATION_STAGES)[number];

/** `pay_dues_payment_link.status` (schema §6.1). At most one OPEN link per person (partial unique index). */
export const DUES_LINK_STATUSES = ['OPEN', 'PAID', 'EXPIRED', 'CANCELLED'] as const;
export type DuesLinkStatus = (typeof DUES_LINK_STATUSES)[number];

/** `pay_payable_item.person_role` (schema §6.1). */
export const PAYABLE_ITEM_ROLES = ['TRAVELER', 'SENDER'] as const;
export type PayableItemRole = (typeof PAYABLE_ITEM_ROLES)[number];

/** `pay_payable_item.source` (schema §6.1). DUES_FUNDED items name their contingent credit. */
export const PAYABLE_ITEM_SOURCES = [
  'EARNING',
  'COMP_SHARE',
  'DUES_FUNDED',
  'SENDER_COMPENSATION',
  'CASH_REFUND',
  'FEE_REVERSAL',
] as const;
export type PayableItemSource = (typeof PAYABLE_ITEM_SOURCES)[number];

/** `pay_payable_item.funding`, `pay_payout_leg.funding` (schema §6.1). */
export const PAYOUT_FUNDINGS = ['ESCROW', 'MERCHANT'] as const;
export type PayoutFunding = (typeof PAYOUT_FUNDINGS)[number];

/** `pay_payable_item.status` (schema §6.1; architecture §7.1 payable item). */
export const PAYABLE_ITEM_STATUSES = [
  'PENDING_WINDOW',
  'ON_HOLD',
  'ELIGIBLE',
  'IN_PAYOUT',
  'PAID',
  'VOID',
] as const;
export type PayableItemStatus = (typeof PAYABLE_ITEM_STATUSES)[number];

/** `pay_state_event.aggregate_type` of a payable item (money spec §3). */
export const PAYABLE_ITEM_AGGREGATE = 'pay_payable_item';

/**
 * Payable-item transitions (money spec §3; architecture §7.1, §8.7; PRD v2.4 §6.3). `[*] → PENDING_WINDOW | ELIGIBLE
 * | ON_HOLD` is the insert. ON_HOLD returns to ELIGIBLE when `eligible_at` is set, else to PENDING_WINDOW. The payout
 * rows (`ELIGIBLE → IN_PAYOUT → PAID`, `IN_PAYOUT → ELIGIBLE`) are written by P8.
 */
export const PAYABLE_ITEM_TRANSITIONS = {
  PENDING_WINDOW: ['ELIGIBLE', 'ON_HOLD', 'VOID'],
  ELIGIBLE: ['ON_HOLD', 'VOID', 'IN_PAYOUT'],
  ON_HOLD: ['PENDING_WINDOW', 'ELIGIBLE', 'VOID'],
  IN_PAYOUT: ['PAID', 'ELIGIBLE'],
} as const satisfies Partial<Record<PayableItemStatus, readonly PayableItemStatus[]>>;

/** True when money spec §3 allows `from → to` for a payable item. */
export function isPayableItemTransition(from: PayableItemStatus, to: PayableItemStatus): boolean {
  const allowed = (
    PAYABLE_ITEM_TRANSITIONS as Partial<Record<PayableItemStatus, readonly PayableItemStatus[]>>
  )[from];
  return allowed?.includes(to) ?? false;
}

/** The states a payable item may be created in (money spec §8.1 `start`; ON_HOLD follows from an active hold). */
export const PAYABLE_ITEM_START_STATUSES = [
  'PENDING_WINDOW',
  'ELIGIBLE',
] as const satisfies readonly PayableItemStatus[];
export type PayableItemStart = (typeof PAYABLE_ITEM_START_STATUSES)[number];

/** `pay_hold.type` (schema §6.1). */
export const HOLD_TYPES = [
  'DISPUTE',
  'RISK',
  'RECONCILIATION',
  'MANUAL',
  'EARLY_DELIVERY',
] as const;
export type HoldType = (typeof HOLD_TYPES)[number];

/** `pay_hold.target_type` (schema §6.1). */
export const HOLD_TARGET_TYPES = ['BOOKING', 'PERSON', 'PAYABLE_ITEM'] as const;
export type HoldTargetType = (typeof HOLD_TARGET_TYPES)[number];

/**
 * `pay_release_instruction.kind` (schema §6.1). PLATFORM_SHARE and RETAINED: one per booking (partial unique index,
 * money spec OP-5 e); DEDUCTIONS belongs to a payout (P8).
 */
export const RELEASE_INSTRUCTION_KINDS = ['PLATFORM_SHARE', 'RETAINED', 'DEDUCTIONS'] as const;
export type ReleaseInstructionKind = (typeof RELEASE_INSTRUCTION_KINDS)[number];

/** `pay_state_event.aggregate_type` of a release instruction (money spec §3). */
export const RELEASE_INSTRUCTION_AGGREGATE = 'pay_release_instruction';

/** The booking release instructions callers plan (money spec §8.3); DEDUCTIONS is planned by the P8 payout run. */
export const BOOKING_RELEASE_KINDS = [
  'PLATFORM_SHARE',
  'RETAINED',
] as const satisfies readonly ReleaseInstructionKind[];
export type BookingReleaseKind = (typeof BOOKING_RELEASE_KINDS)[number];

/** `pay_release_instruction.status` (schema §6.1; architecture §7.1 release instruction). */
export const RELEASE_INSTRUCTION_STATUSES = [
  'PLANNED',
  'SUBMITTED',
  'DONE',
  'FAILED',
  'UNKNOWN',
] as const;
export type ReleaseInstructionStatus = (typeof RELEASE_INSTRUCTION_STATUSES)[number];

/**
 * Release-instruction transitions (money spec §3, §9; architecture §7.1, §8.7; P5-06a). PLANNED → SUBMITTED (the
 * submission); SUBMITTED → final or UNKNOWN; UNKNOWN → final (resubmission with the same ref keeps UNKNOWN); FAILED →
 * SUBMITTED is the retry with a new attempt and ref while `attempt_no < CFG-REFUND-RETRIES`; FAILED → DONE when the
 * provider later reports success on an earlier ref of the same instruction (money spec §9.1).
 */
export const RELEASE_INSTRUCTION_TRANSITIONS = {
  PLANNED: ['SUBMITTED'],
  SUBMITTED: ['DONE', 'FAILED', 'UNKNOWN'],
  UNKNOWN: ['DONE', 'FAILED'],
  FAILED: ['SUBMITTED', 'DONE'],
} as const satisfies Partial<Record<ReleaseInstructionStatus, readonly ReleaseInstructionStatus[]>>;

/** True when money spec §3 allows `from → to` for a release instruction. */
export function isReleaseInstructionTransition(
  from: ReleaseInstructionStatus,
  to: ReleaseInstructionStatus,
): boolean {
  const allowed = (
    RELEASE_INSTRUCTION_TRANSITIONS as Partial<
      Record<ReleaseInstructionStatus, readonly ReleaseInstructionStatus[]>
    >
  )[from];
  return allowed?.includes(to) ?? false;
}

/** `pay_reconciliation_item.type` (schema §6.1; `RETRIES_EXHAUSTED` from money spec OP-6). */
export const RECONCILIATION_ITEM_TYPES = [
  'ORPHAN_CAPTURE',
  'MISSING_AT_PROVIDER',
  'AMOUNT_MISMATCH',
  'SETTLEMENT_PENDING',
  'FEE_VARIANCE',
  'STATUS_MISMATCH',
  'ESCROW_RESIDUAL',
  'RETRIES_EXHAUSTED',
] as const;
export type ReconciliationItemType = (typeof RECONCILIATION_ITEM_TYPES)[number];

/** `pay_reconciliation_item.status` (schema §6.1). At most one OPEN item per type and provider reference. */
export const RECONCILIATION_ITEM_STATUSES = ['OPEN', 'RESOLVED'] as const;
export type ReconciliationItemStatus = (typeof RECONCILIATION_ITEM_STATUSES)[number];

/** `pay_reconciliation_item.target_type` (money spec §2.1, OP-5 f): the money row the item is about. */
export const RECONCILIATION_TARGET_TYPES = [
  'PAYMENT_ATTEMPT',
  'REFUND',
  'RELEASE_INSTRUCTION',
  'DUES_PAYMENT_LINK',
] as const;
export type ReconciliationTargetType = (typeof RECONCILIATION_TARGET_TYPES)[number];

/** `pay_provider_call.kind` (schema §6.1). */
export const PROVIDER_CALL_KINDS = [
  'ORDER',
  'REFUND',
  'TRANSFER',
  'PAYOUT',
  'PAYMENT_LINK',
  'LINK_CANCEL',
  'VALIDATE',
  'REGISTER_PAYEE',
] as const;
export type ProviderCallKind = (typeof PROVIDER_CALL_KINDS)[number];

/** `pay_provider_call.outcome` (schema §6.1). */
export const PROVIDER_CALL_OUTCOMES = ['OK', 'FAILED', 'TIMEOUT', 'NOT_FOUND'] as const;
export type ProviderCallOutcome = (typeof PROVIDER_CALL_OUTCOMES)[number];

// --- Ledger (schema §6.2; architecture §8.5) ------------------------------------------------------------------

/** `ldg_account.type` (schema §6.2). */
export const LEDGER_ACCOUNT_TYPES = [
  'ASSET',
  'LIABILITY',
  'REVENUE',
  'EXPENSE',
  'CONTRA_EXPENSE',
  'EQUITY',
] as const;
export type LedgerAccountType = (typeof LEDGER_ACCOUNT_TYPES)[number];

/**
 * Where an account's rows live (money spec §4.1; schema §6.2 sub-ledger rules): GLOBAL accounts have one row
 * (`party_id`, `booking_id` NULL); PER_PARTY rows name a person; PER_BOOKING rows a booking (plus the global
 * `provider_escrow` row for money not yet matched to a booking, E24 and E4f).
 */
export const LEDGER_ACCOUNT_SCOPES = ['GLOBAL', 'PER_PARTY', 'PER_BOOKING'] as const;
export type LedgerAccountScope = (typeof LEDGER_ACCOUNT_SCOPES)[number];

/**
 * The chart of accounts (architecture §8.5.3) with type and scope. `ldg_account.code` CHECK; the P5-01 migration
 * seeds one global row per account (money spec §4.1).
 */
export const LEDGER_ACCOUNTS = {
  provider_escrow: { type: 'ASSET', scope: 'PER_BOOKING' },
  provider_merchant_balance: { type: 'ASSET', scope: 'GLOBAL' },
  bank_operating: { type: 'ASSET', scope: 'GLOBAL' },
  bank_reserve: { type: 'ASSET', scope: 'GLOBAL' },
  traveler_dues_receivable: { type: 'ASSET', scope: 'PER_PARTY' },
  sender_dues_receivable: { type: 'ASSET', scope: 'PER_PARTY' },
  customer_funds_held: { type: 'LIABILITY', scope: 'PER_BOOKING' },
  traveler_earnings_pending: { type: 'LIABILITY', scope: 'PER_PARTY' },
  traveler_earnings_contingent: { type: 'LIABILITY', scope: 'PER_PARTY' },
  traveler_earnings_payable: { type: 'LIABILITY', scope: 'PER_PARTY' },
  sender_payable: { type: 'LIABILITY', scope: 'PER_PARTY' },
  refunds_in_transit: { type: 'LIABILITY', scope: 'GLOBAL' },
  payout_clearing: { type: 'LIABILITY', scope: 'GLOBAL' },
  gst_payable: { type: 'LIABILITY', scope: 'GLOBAL' },
  tds_payable: { type: 'LIABILITY', scope: 'GLOBAL' },
  suspense: { type: 'LIABILITY', scope: 'GLOBAL' },
  commission_revenue: { type: 'REVENUE', scope: 'GLOBAL' },
  cancellation_fee_revenue: { type: 'REVENUE', scope: 'GLOBAL' },
  missed_handover_fee_revenue: { type: 'REVENUE', scope: 'GLOBAL' },
  bad_debt_recovery: { type: 'REVENUE', scope: 'GLOBAL' },
  gateway_fees: { type: 'EXPENSE', scope: 'GLOBAL' },
  compensation_expense: { type: 'EXPENSE', scope: 'GLOBAL' },
  bad_debt_expense: { type: 'EXPENSE', scope: 'GLOBAL' },
  compensation_recovery: { type: 'CONTRA_EXPENSE', scope: 'GLOBAL' },
  owner_funding: { type: 'EQUITY', scope: 'GLOBAL' },
} as const satisfies Record<string, { type: LedgerAccountType; scope: LedgerAccountScope }>;
export type LedgerAccountCode = keyof typeof LEDGER_ACCOUNTS;
export const LEDGER_ACCOUNT_CODES = Object.keys(LEDGER_ACCOUNTS) as LedgerAccountCode[];

/**
 * Posting rule codes (architecture §8.5.4; there is no E16, E18 or E19): `ldg_journal_entry.rule` CHECK. E7, E23R
 * and E25R are reversal journals with their own codes; any other reversal reuses the reversed entry's code.
 */
export const LEDGER_RULES = [
  'E1',
  'E2',
  'E3',
  'E4',
  'E4f',
  'E5',
  'E6',
  'E6d',
  'E7',
  'E8',
  'E9',
  'E10',
  'E11',
  'E12',
  'E13',
  'E14',
  'E15',
  'E17',
  'E20',
  'E21',
  'E22',
  'E23',
  'E23R',
  'E24',
  'E25',
  'E25R',
  'E26',
  'E27',
  'E28',
  'E29',
] as const;
export type LedgerRule = (typeof LEDGER_RULES)[number];

/** `ldg_dues_item.role` (schema §6.2). */
export const DUES_ROLES = ['SENDER', 'TRAVELER'] as const;
export type DuesRole = (typeof DUES_ROLES)[number];

/** `ldg_dues_item.source` (schema §6.2). At most one COD_OUTBOUND item per booking (E25, partial unique index). */
export const DUES_SOURCES = [
  'CASH_COMMISSION',
  'CANCELLATION_FEE',
  'MISSED_HANDOVER_FEE',
  'COD_OUTBOUND',
  'RETURN_LEG',
  'COMPENSATION_RECOVERY',
  'CASH_PRICE_BACK',
  'PAID_SHARE_RECOVERY',
  'OTHER',
] as const;
export type DuesSource = (typeof DUES_SOURCES)[number];

/** `ldg_dues_allocation.source_type` (schema §6.2): what paid a dues item. */
export const DUES_ALLOCATION_SOURCE_TYPES = ['LINK', 'PAYOUT_LEG', 'COMPENSATION_NETTING'] as const;
export type DuesAllocationSourceType = (typeof DUES_ALLOCATION_SOURCE_TYPES)[number];

/** `ldg_contingent_credit.status` (schema §6.2; architecture §7.1 contingent credit). */
export const CONTINGENT_CREDIT_STATUSES = ['OPEN', 'PARTIALLY_FUNDED', 'FUNDED', 'LAPSED'] as const;
export type ContingentCreditStatus = (typeof CONTINGENT_CREDIT_STATUSES)[number];
