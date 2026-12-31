// Payable items, holds and booking release instructions (money spec §8; schema §6.1 `pay_payable_item`, `pay_hold`,
// `pay_release_instruction`; P5-06). Time is a parameter from the injected clock (platform spec §3.2).
import type {
  BookingReleaseKind,
  HoldTargetType,
  HoldType,
  PayableItemRole,
  PayableItemSource,
  PayableItemStatus,
  PayoutFunding,
  ReleaseInstructionStatus,
} from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface PayableItemRow {
  id: string;
  person_id: string;
  person_role: PayableItemRole;
  source: PayableItemSource;
  funding: PayoutFunding;
  booking_id: string | null;
  amount_paise: number;
  eligible_at: Date | null;
  status: PayableItemStatus;
  contingent_credit_id: string | null;
  journal_entry_id: string;
  created_at: Date;
}

const ITEM_COLUMNS = `id::text, person_id::text, person_role, source, funding, booking_id::text, amount_paise,
  eligible_at, status, contingent_credit_id::text, journal_entry_id::text, created_at`;

/**
 * A new item (money spec §8.1). $1 id, $2 now, $3 person, $4 role, $5 source, $6 funding, $7 booking, $8 amount,
 * $9 eligible_at, $10 status, $11 contingent credit, $12 journal entry.
 */
export const insertPayableItem = defineSql<
  [
    string,
    Date,
    string,
    PayableItemRole,
    PayableItemSource,
    PayoutFunding,
    string | null,
    number,
    Date | null,
    PayableItemStatus,
    string | null,
    string,
  ]
>(`
  INSERT INTO app.pay_payable_item
    (id, created_at, updated_at, person_id, person_role, source, funding, booking_id, amount_paise, eligible_at,
     status, contingent_credit_id, journal_entry_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6, $7::uuid, $8, $9::timestamptz, $10,
    $11::uuid, $12::uuid)`);

export const payableItemsByIds = defineSql<[string[]], PayableItemRow>(`
  SELECT ${ITEM_COLUMNS} FROM app.pay_payable_item WHERE id = ANY($1::uuid[]) ORDER BY id`);

/** The items a hold target covers (§8.2): a booking's, a person's, or the one item. $1 target type, $2 target id. */
export const payableItemsOfTarget = defineSql<[HoldTargetType, string], PayableItemRow>(`
  SELECT ${ITEM_COLUMNS} FROM app.pay_payable_item
   WHERE CASE $1 WHEN 'BOOKING' THEN booking_id = $2::uuid
                 WHEN 'PERSON' THEN person_id = $2::uuid
                 ELSE id = $2::uuid END
   ORDER BY id`);

/** `listForPerson` (§8.1): newest first. */
export const payableItemsOfPerson = defineSql<[string], PayableItemRow>(`
  SELECT ${ITEM_COLUMNS} FROM app.pay_payable_item WHERE person_id = $1::uuid
   ORDER BY created_at DESC, id DESC`);

/**
 * The conditional status change (money spec §3): from `$2` only. $1 id, $3 to, $4 now, $5 eligible_at (kept when
 * NULL). Zero rows = the item was not in `$2`.
 */
export const transitionPayableItem = defineSql<
  [string, PayableItemStatus, PayableItemStatus, Date, Date | null],
  { id: string }
>(`
  UPDATE app.pay_payable_item
     SET status = $3, updated_at = $4::timestamptz, version = version + 1,
         eligible_at = COALESCE($5::timestamptz, eligible_at)
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/** `makeEligible` on an ON_HOLD item (§8.1): only `eligible_at` is set, once. $1 id, $2 now. */
export const setEligibleAtOnHold = defineSql<[string, Date], { id: string }>(`
  UPDATE app.pay_payable_item SET eligible_at = $2::timestamptz, updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'ON_HOLD' AND eligible_at IS NULL
  RETURNING id::text`);

export interface HoldRow {
  id: string;
  type: HoldType;
  target_type: HoldTargetType;
  target_id: string;
  reason: string;
  source_ref: string | null;
  placed_by_actor_type: string;
  placed_by_actor_id: string | null;
  created_at: Date;
  released_at: Date | null;
}

const HOLD_COLUMNS = `id::text, type, target_type, target_id::text, reason, source_ref, placed_by_actor_type,
  placed_by_actor_id::text, created_at, released_at`;

export const holdById = defineSql<[string], HoldRow>(`
  SELECT ${HOLD_COLUMNS} FROM app.pay_hold WHERE id = $1::uuid`);

/**
 * A new active hold (§8.2). The partial unique `(type, target_type, target_id, source_ref) WHERE released_at IS NULL`
 * makes a second hold with the same owner reference a no-op (empty result). $1 id, $2 now, $3 type, $4 target type,
 * $5 target id, $6 reason, $7 source ref, $8 actor type, $9 actor id.
 */
export const insertHold = defineSql<
  [string, Date, HoldType, HoldTargetType, string, string, string | null, string, string | null],
  { id: string }
>(`
  INSERT INTO app.pay_hold
    (id, created_at, updated_at, type, target_type, target_id, reason, source_ref, placed_by_actor_type,
     placed_by_actor_id)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4, $5::uuid, $6, $7, $8, $9::uuid)
  ON CONFLICT (type, target_type, target_id, source_ref) WHERE released_at IS NULL AND source_ref IS NOT NULL
  DO NOTHING
  RETURNING id::text`);

/** The active hold with this owner reference (the idempotent `place`). */
export const activeHoldBySourceRef = defineSql<
  [HoldType, HoldTargetType, string, string],
  HoldRow
>(`
  SELECT ${HOLD_COLUMNS} FROM app.pay_hold
   WHERE type = $1 AND target_type = $2 AND target_id = $3::uuid AND source_ref = $4 AND released_at IS NULL`);

/** `activeFor(target)` (§8.2): the active holds placed on the target itself, oldest first. */
export const activeHoldsOnTarget = defineSql<[HoldTargetType, string], HoldRow>(`
  SELECT ${HOLD_COLUMNS} FROM app.pay_hold
   WHERE target_type = $1 AND target_id = $2::uuid AND released_at IS NULL
   ORDER BY created_at, id`);

/**
 * The active holds that apply to an item (BR-17): on its booking, on its person, or on the item. `$4` excludes one
 * hold (the one being released). $1 item id, $2 person, $3 booking.
 */
export const activeHoldsForItem = defineSql<
  [string, string, string | null, string | null],
  { id: string }
>(`
  SELECT id::text FROM app.pay_hold
   WHERE released_at IS NULL AND ($4::uuid IS NULL OR id <> $4::uuid)
     AND ((target_type = 'PAYABLE_ITEM' AND target_id = $1::uuid)
       OR (target_type = 'PERSON' AND target_id = $2::uuid)
       OR (target_type = 'BOOKING' AND target_id = $3::uuid))`);

/** The release (§8.2), from active only. $1 id, $2 now, $3 actor type, $4 actor id. Zero rows = already released. */
export const releaseHold = defineSql<[string, Date, string, string | null], { id: string }>(`
  UPDATE app.pay_hold
     SET released_at = $2::timestamptz, released_by_actor_type = $3, released_by_actor_id = $4::uuid,
         updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND released_at IS NULL
  RETURNING id::text`);

export interface ReleaseInstructionRow {
  id: string;
  ref: string;
  kind: BookingReleaseKind;
  booking_id: string;
  amount_paise: number;
  attempt_no: number;
  status: ReleaseInstructionStatus;
}

/**
 * A booking release instruction PLANNED (§8.3), `ref = release:<bookingId>:<kind>`, attempt 1. A second plan for the
 * same `(booking, kind)` inserts nothing (partial unique). $1 id, $2 now, $3 kind, $4 booking, $5 amount.
 */
export const insertReleaseInstruction = defineSql<
  [string, Date, BookingReleaseKind, string, number],
  { id: string; ref: string }
>(`
  INSERT INTO app.pay_release_instruction
    (id, created_at, updated_at, ref, kind, booking_id, amount_paise, attempt_no, status)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, 'release:' || $4::text || ':' || $3, $3, $4::uuid, $5, 1,
    'PLANNED')
  ON CONFLICT (booking_id, kind) WHERE kind IN ('PLATFORM_SHARE', 'RETAINED') DO NOTHING
  RETURNING id::text, ref`);

export const releaseInstructionOfBooking = defineSql<
  [string, BookingReleaseKind],
  ReleaseInstructionRow
>(`
  SELECT id::text, ref, kind, booking_id::text, amount_paise, attempt_no, status
    FROM app.pay_release_instruction WHERE booking_id = $1::uuid AND kind = $2`);
