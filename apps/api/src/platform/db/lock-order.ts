// Canonical lock order (architecture §7.2, AD-12). `Db.lockSet()` sorts by `rank`, so every flow locks rows
// in the same order and deadlocks between flows cannot form. Sub-ranks (x.1, x.2 …) encode "then its …"
// rows inside one rank. Kernel rows (`plt_switch`, `plt_messaging_incident`) are plain reads, never locked.
//
// `key` is the column the caller passes values for; `orderBy` makes Postgres take the locks in a fixed order
// inside one table (ascending key, then the rest of a composite key).

export interface LockTarget {
  readonly rank: number;
  readonly key: string;
  readonly orderBy: string;
}

const byId = (rank: number): LockTarget => ({ rank, key: 'id', orderBy: 'id' });
const by = (rank: number, key: string, orderBy = key): LockTarget => ({ rank, key, orderBy });

export const LOCK_ORDER = {
  // 0 — the case row of a higher module that starts the flow (one per flow)
  dsp_dispute: byId(0),
  dsp_custody_resolution_case: byId(0),
  bkg_cancellation_review: byId(0),
  ops_support_case: byId(0),
  ops_review_item: byId(0),
  adm_pending_approval: byId(0),
  // 0.5 — a staff member, then their role grants (access spec §2.4, OP-4: after the rank-0 approval; staff flows
  // never lock user rows). Session revocation after a role removal is a plain conditional UPDATE.
  idn_staff_user: byId(0.5),
  idn_staff_role_grant: by(0.6, 'staff_user_id', 'staff_user_id, id'),
  // 1 — the user, then its restriction rows, KYC record, profile and saved recipients (access spec §2.4, OP-4;
  // one row each per user except restrictions and saved recipients, so all are keyed by user_id)
  idn_user: byId(1),
  idn_restriction: by(1.1, 'user_id', 'user_id, id'),
  kyc_record: by(1.2, 'user_id'),
  usr_profile: by(1.3, 'user_id'),
  usr_saved_recipient: by(1.4, 'user_id', 'user_id, id'),
  // 2 — serialises one Travel Partner's accepts; then the traveler's vehicle and its documents (network spec §2.3,
  // OP-2: vehicle commands, and trip publish FOR SHARE on the trip's vehicle)
  trv_traveler_profile: by(2, 'user_id'),
  trv_vehicle: byId(2.1),
  trv_vehicle_document: by(2.2, 'vehicle_id', 'vehicle_id, id'),
  shp_shipment: byId(3),
  bkg_booking: byId(4),
  bkg_pending_report: byId(5),
  // 6 — the trip; its stop and ticket-proof rows change only under this lock and are never locked themselves
  // (network spec §2.3, OP-2)
  rte_trip: byId(6),
  // 7 — weight, then capacity (S, M, L)
  rte_trip_weight: by(7, 'trip_id'),
  rte_trip_capacity: by(7.1, 'trip_id', 'trip_id, size_class'),
  cur_delivery: byId(8),
  // 9 — the stage, then its code rows
  cur_handover_stage: byId(9),
  cur_handover_code: by(9.1, 'handover_stage_id', 'handover_stage_id, side'),
  // 10 — payment attempt, then cash confirmation
  pay_payment_attempt: byId(10),
  pay_cash_confirmation: byId(10.1),
  pay_refund: byId(11),
  pay_payable_item: byId(12),
  pay_hold: byId(13),
  // 14 — payout, leg, items, release instruction
  pay_payout: byId(14),
  pay_payout_leg: byId(14.1),
  pay_payout_item: by(14.2, 'payout_leg_id', 'payout_leg_id, payable_item_id'),
  pay_release_instruction: byId(14.3),
  pay_dues_payment_link: byId(15),
  // 16 — dues items, then their allocations
  ldg_dues_item: byId(16),
  ldg_dues_allocation: by(16.1, 'dues_item_id', 'dues_item_id, id'),
  ldg_contingent_credit: byId(17),
  // 17.5 — traveler gross per financial year (arch §8.15, custody spec OP-6; P6-03): after credits, before balances
  pay_person_fy_gross: by(17.5, 'person_id', 'person_id, fy'),
  // 18 — party balances, always last (ascending account id)
  ldg_party_balance: by(18, 'account_id'),
} as const satisfies Record<string, LockTarget>;

export type LockOrder = Readonly<Record<string, LockTarget>>;
export type LockedTable = keyof typeof LOCK_ORDER;
