// Custody tables and the support-case core (Plan P6-01; schema §8.1, §8.4, §9; docs/approved/modules/custody.md §2,
// §11): T-DB-CUS-01 — CHECK lists equal the contracts, each CHECK and unique rejects a bad row by direct SQL (second
// delivery per booking, second code per side, two open OTPs per `(delivery, purpose)`, duplicate token hash, two open
// review items per `(type, delivery)`, a support case with neither user nor delivery, …), the due and partial indexes,
// the foreign keys (incl. `bkg_booking.delivery_id` and `ops_review_item.delivery_id`; none on
// `cur_delivery.booking_id`), append-only tables refusing UPDATE/DELETE (trigger and grant) and the grants;
// T-DB-CUS-02 — the orphan checks `custody.delivery-booking` and `money.cash-delivery`. The registry (T-DB-05), the
// grant rule for every table (T-DB-03) and the append-only rule (T-DB-04) are also checked in database.test.ts; the
// `bkg_booking.delivery_id` FK with a real booking row in marketplace-tables.test.ts.
import { createHash, randomUUID } from 'node:crypto';
import {
  ACTOR_TYPES,
  CLAIM_REPORT_TYPES,
  CUSTODY_EVENT_TYPES,
  CUSTODY_SENSITIVE_ACCESS_KINDS,
  CUSTODY_STATE_AGGREGATES,
  DELIVERY_STATUSES,
  EVIDENCE_ACCESS_REASONS,
  EVIDENCE_STAGES,
  EVIDENCE_STATUSES,
  EXCEPTION_CAUSES,
  HANDOVER_CLAIM_PARTIES,
  HANDOVER_SIDES,
  HANDOVER_STAGES,
  MISSED_CHOICES,
  MISSED_CHOICE_BY,
  RECIPIENT_OTP_PURPOSES,
  RECIPIENT_REPORT_TYPES,
  EXCEPTION_REPORT_CAUSES,
  SUPPORT_AUTHOR_TYPES,
  SUPPORT_CASE_CATEGORIES,
  SUPPORT_CASE_RAISED_BY_TYPES,
  SUPPORT_CASE_STATUSES,
  VERIFIED_BY_SIDES,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CUSTODY_ORPHAN_CHECKS } from '../../src/modules/custody/infrastructure/orphan-checks.js';
import { MONEY_ORPHAN_CHECKS } from '../../src/modules/money/infrastructure/orphan-checks.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { CHECK, NOW, UNIQUE, insertRow, randomBytes, rows, sqlState } from '../support/rows';

const FOREIGN_KEY = '23503';
const APPEND_REJECTED = 'P0001';
const NO_PRIVILEGE = '42501';
const LATER = new Date(NOW.getTime() + 6 * 3_600_000);

const APPEND_TABLES = [
  'cur_handover_claim',
  'cur_custody_event',
  'cur_evidence_access',
  'cur_sensitive_access',
  'cur_recipient_report',
  'cur_exception_report',
  'cur_state_event',
  'ops_support_message',
];
const MUTABLE_TABLES = [
  'cur_delivery',
  'cur_handover_stage',
  'cur_handover_code',
  'cur_evidence',
  'cur_recipient_otp',
  'cur_recipient_session',
  'ops_support_case',
];

/** A 32-byte SHA-256 standing in for a recipient token hash or a photo checksum. */
const sha256 = (): Buffer => createHash('sha256').update(randomUUID()).digest();

interface Parties {
  senderId: string;
  travelerId: string;
  shipmentId: string;
  tripId: string;
  pickupStopId: string;
  deliveryStopId: string;
  placeId: string;
}

describe('custody tables and the support-case core (P6-01)', () => {
  let db: MigratedDatabase;
  let owner: pg.Client;
  let worker: pg.Client;
  let staffId: string;

  beforeAll(async () => {
    db = await startMigratedDatabase();
    [owner, worker] = await Promise.all([db.connect('owner'), db.connect('worker')]);
    staffId = await rows.staff(worker);
  }, 240_000);

  afterAll(async () => {
    await Promise.all([owner, worker].map((c) => c.end()));
    await db.stop();
  });

  /** Two users, a draft parcel, and a trip with two stops. */
  async function parties(): Promise<Parties> {
    const senderId = await rows.user(worker);
    const travelerId = await rows.user(worker);
    const shipmentId = await rows.shipment(worker, senderId);
    const tripId = await rows.trip(worker, travelerId);
    const cityId = await rows.city(worker);
    const placeId = await rows.place(worker, cityId);
    const pickupStopId = await rows.stop(worker, tripId, placeId, { seq: 0 });
    const deliveryStopId = await rows.stop(worker, tripId, await rows.place(worker, cityId), {
      seq: 1,
    });
    return { senderId, travelerId, shipmentId, tripId, pickupStopId, deliveryStopId, placeId };
  }

  const delivery = (p: Parties, over: Record<string, unknown> = {}) =>
    insertRow(worker, 'cur_delivery', {
      id: randomUUID(),
      updated_at: NOW,
      booking_id: randomUUID(),
      shipment_id: p.shipmentId,
      trip_id: p.tripId,
      sender_id: p.senderId,
      traveler_id: p.travelerId,
      status: 'PENDING_PICKUP',
      pickup_stop_id: p.pickupStopId,
      delivery_stop_id: p.deliveryStopId,
      expected_arrival_at: LATER,
      recipient_token_hash: sha256(),
      recipient_token_enc: randomBytes(),
      ...over,
    });

  /** A delivery with fresh parties. */
  const newDelivery = async (over: Record<string, unknown> = {}) => delivery(await parties(), over);

  const stage = (deliveryId: string, over: Record<string, unknown> = {}) =>
    insertRow(worker, 'cur_handover_stage', {
      id: randomUUID(),
      updated_at: NOW,
      delivery_id: deliveryId,
      stage: 'PICKUP',
      seat_reveal_at: NOW,
      window_starts_at: NOW,
      sync_due_at: LATER,
      ...over,
    });

  const code = (stageId: string, over: Record<string, unknown> = {}) =>
    insertRow(worker, 'cur_handover_code', {
      id: randomUUID(),
      updated_at: NOW,
      handover_stage_id: stageId,
      side: 'COUNTERPARTY',
      code_enc: randomBytes(),
      code_hmac: randomBytes(),
      ...over,
    });

  const otp = (deliveryId: string, over: Record<string, unknown> = {}) =>
    insertRow(worker, 'cur_recipient_otp', {
      id: randomUUID(),
      updated_at: NOW,
      delivery_id: deliveryId,
      purpose: 'VIEW',
      code_hmac: randomBytes(),
      expires_at: LATER,
      max_attempts: 5,
      ...over,
    });

  const session = (deliveryId: string, over: Record<string, unknown> = {}) =>
    insertRow(worker, 'cur_recipient_session', {
      id: randomUUID(),
      updated_at: NOW,
      delivery_id: deliveryId,
      session_hmac: randomBytes(),
      ...over,
    });

  const evidence = (deliveryId: string, over: Record<string, unknown> = {}) =>
    insertRow(worker, 'cur_evidence', {
      id: randomUUID(),
      updated_at: NOW,
      delivery_id: deliveryId,
      stage: 'PICKUP',
      uploaded_by_actor_type: 'USER',
      due_at: LATER,
      ...over,
    });

  const supportCase = (over: Record<string, unknown> = {}) =>
    insertRow(worker, 'ops_support_case', {
      id: randomUUID(),
      updated_at: NOW,
      raised_by_type: 'USER',
      category: 'OTHER',
      ...over,
    });

  const message = (caseId: string, over: Record<string, unknown> = {}) =>
    insertRow(worker, 'ops_support_message', {
      id: randomUUID(),
      created_at: NOW,
      case_id: caseId,
      author_type: 'SYSTEM',
      body_enc: randomBytes(),
      ...over,
    });

  const reviewItem = (over: Record<string, unknown>) =>
    insertRow(worker, 'ops_review_item', {
      id: randomUUID(),
      updated_at: NOW,
      type: 'RELIABILITY_REVIEW',
      source_event_id: randomUUID(),
      sla_due_at: LATER,
      ...over,
    });

  describe('T-DB-CUS-01 CHECK value lists equal the contracts lists', () => {
    const cases: [string, string, readonly string[]][] = [
      ['cur_delivery', 'cur_delivery_status_chk', DELIVERY_STATUSES],
      ['cur_delivery', 'cur_delivery_exception_cause_chk', EXCEPTION_CAUSES],
      ['cur_delivery', 'cur_delivery_missed_choice_chk', MISSED_CHOICES],
      ['cur_delivery', 'cur_delivery_missed_choice_by_chk', MISSED_CHOICE_BY],
      ['cur_handover_stage', 'cur_handover_stage_stage_chk', HANDOVER_STAGES],
      ['cur_handover_stage', 'cur_handover_stage_verified_by_side_chk', VERIFIED_BY_SIDES],
      ['cur_handover_code', 'cur_handover_code_side_chk', HANDOVER_SIDES],
      ['cur_handover_claim', 'cur_handover_claim_party_chk', HANDOVER_CLAIM_PARTIES],
      ['cur_custody_event', 'cur_custody_event_type_chk', CUSTODY_EVENT_TYPES],
      ['cur_custody_event', 'cur_custody_event_actor_type_chk', ACTOR_TYPES],
      ['cur_evidence', 'cur_evidence_stage_chk', EVIDENCE_STAGES],
      ['cur_evidence', 'cur_evidence_status_chk', EVIDENCE_STATUSES],
      ['cur_evidence', 'cur_evidence_uploaded_by_chk', ACTOR_TYPES],
      ['cur_evidence_access', 'cur_evidence_access_reason_chk', EVIDENCE_ACCESS_REASONS],
      ['cur_recipient_otp', 'cur_recipient_otp_purpose_chk', RECIPIENT_OTP_PURPOSES],
      ['cur_sensitive_access', 'cur_sensitive_access_kind_chk', CUSTODY_SENSITIVE_ACCESS_KINDS],
      ['cur_sensitive_access', 'cur_sensitive_access_viewer_chk', ACTOR_TYPES],
      ['cur_recipient_report', 'cur_recipient_report_type_chk', RECIPIENT_REPORT_TYPES],
      ['cur_exception_report', 'cur_exception_report_cause_chk', EXCEPTION_REPORT_CAUSES],
      ['cur_state_event', 'cur_state_event_aggregate_type_chk', CUSTODY_STATE_AGGREGATES],
      ['cur_state_event', 'cur_state_event_actor_type_chk', ACTOR_TYPES],
      ['ops_support_case', 'ops_support_case_raised_by_chk', SUPPORT_CASE_RAISED_BY_TYPES],
      ['ops_support_case', 'ops_support_case_category_chk', SUPPORT_CASE_CATEGORIES],
      ['ops_support_case', 'ops_support_case_status_chk', SUPPORT_CASE_STATUSES],
      ['ops_support_message', 'ops_support_message_author_type_chk', SUPPORT_AUTHOR_TYPES],
    ];

    it.each(cases)('%s %s', async (table, name, list) => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
          WHERE c.conrelid = $1::regclass AND c.conname = $2`,
        [`app.${table}`, name],
      );
      expect(defs).toHaveLength(1);
      const values = [...(defs[0]?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1]);
      expect(values.sort()).toEqual([...list].sort());
    });

    it('custody flags: the array CHECK lists exactly LATE_SYNC, EARLY_DELIVERY, OPS_CODE, OFFLINE', async () => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'cur_custody_event_flags_chk'`,
      );
      const values = [...(defs[0]?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1]);
      expect(values.sort()).toEqual(['EARLY_DELIVERY', 'LATE_SYNC', 'OFFLINE', 'OPS_CODE']);
    });

    it('recipient report types are the DISP-001 claim types plus CANNOT_FIND_TRAVELER and OTHER (§10.6)', () => {
      expect(RECIPIENT_REPORT_TYPES).toEqual([
        ...CLAIM_REPORT_TYPES,
        'CANNOT_FIND_TRAVELER',
        'OTHER',
      ]);
    });
  });

  describe('T-DB-CUS-01 cur_delivery', () => {
    it('defaults: not early, version 0; the P7 columns and the link expiry stay NULL', async () => {
      const id = await newDelivery();
      const { rows: found } = await owner.query(
        `SELECT early_delivery_flag, version, exception_cause, missed_choice, collection_place_id, terminal_at,
                recipient_link_expires_at, overdue_alerted_at FROM app.cur_delivery WHERE id = $1`,
        [id],
      );
      expect(found[0]).toEqual({
        early_delivery_flag: false,
        version: 0,
        exception_cause: null,
        missed_choice: null,
        collection_place_id: null,
        terminal_at: null,
        recipient_link_expires_at: null,
        overdue_alerted_at: null,
      });
    });

    it('a second delivery for one booking, or a duplicate token hash → unique violation (BR-05)', async () => {
      const p = await parties();
      const bookingId = randomUUID();
      const tokenHash = sha256();
      await delivery(p, { booking_id: bookingId, recipient_token_hash: tokenHash });
      expect(await sqlState(delivery(p, { booking_id: bookingId }))).toBe(UNIQUE);
      expect(await sqlState(delivery(p, { recipient_token_hash: tokenHash }))).toBe(UNIQUE);
      expect(await sqlState(delivery(p))).toBe('ok');
    });

    it('status and cause lists; EXCEPTION needs a cause; token hash is 32 bytes; stops and parties differ', async () => {
      const p = await parties();
      expect(await sqlState(delivery(p, { status: 'SHIPPED' }))).toBe(CHECK);
      expect(await sqlState(delivery(p, { exception_cause: 'STOLEN' }))).toBe(CHECK);
      expect(await sqlState(delivery(p, { status: 'EXCEPTION' }))).toBe(CHECK);
      expect(
        await sqlState(delivery(p, { status: 'EXCEPTION', exception_cause: 'LOSS_REPORTED' })),
      ).toBe('ok');
      expect(await sqlState(delivery(p, { recipient_token_hash: randomBytes() }))).toBe(CHECK);
      expect(await sqlState(delivery(p, { delivery_stop_id: p.pickupStopId }))).toBe(CHECK);
      expect(await sqlState(delivery(p, { traveler_id: p.senderId }))).toBe(CHECK);
    });

    it('missed choice: list, chooser list, recorded whole (PD-51); link expiry only once terminal', async () => {
      const p = await parties();
      const choice = {
        missed_choice: 'LATER_STOP',
        missed_choice_by: 'SENDER',
        missed_choice_at: NOW,
      };
      expect(await sqlState(delivery(p, choice))).toBe('ok');
      expect(await sqlState(delivery(p, { ...choice, missed_choice: 'HOME' }))).toBe(CHECK);
      expect(await sqlState(delivery(p, { ...choice, missed_choice_by: 'TRAVELER' }))).toBe(CHECK);
      expect(await sqlState(delivery(p, { ...choice, missed_choice_at: null }))).toBe(CHECK);
      expect(await sqlState(delivery(p, { recipient_link_expires_at: LATER }))).toBe(CHECK);
      expect(
        await sqlState(
          delivery(p, { status: 'DELIVERED', terminal_at: NOW, recipient_link_expires_at: LATER }),
        ),
      ).toBe('ok');
    });

    it('foreign keys: shipment, trip, sender, traveler, stops, collection place; booking_id has none (OP-1, schema §9.2)', async () => {
      const p = await parties();
      for (const column of [
        'shipment_id',
        'trip_id',
        'sender_id',
        'traveler_id',
        'pickup_stop_id',
        'delivery_stop_id',
        'collection_place_id',
      ]) {
        expect(await sqlState(delivery(p, { [column]: randomUUID() })), column).toBe(FOREIGN_KEY);
      }
      expect(await sqlState(delivery(p, { collection_place_id: p.placeId }))).toBe('ok');
      // No booking with this id exists: accepted (the orphan check reports it, T-DB-CUS-02)
      expect(await sqlState(delivery(p, { booking_id: randomUUID() }))).toBe('ok');
    });
  });

  describe('T-DB-CUS-01 cur_handover_stage and cur_handover_code', () => {
    it('defaults: round 1, attempts 0, regenerated 0, not verified, no pending report', async () => {
      const id = await stage(await newDelivery());
      const { rows: found } = await owner.query(
        `SELECT round, attempts, regenerated_count, verified_at, locked_at, report_pending_at, sync_alerted_at
           FROM app.cur_handover_stage WHERE id = $1`,
        [id],
      );
      expect(found[0]).toEqual({
        round: 1,
        attempts: 0,
        regenerated_count: 0,
        verified_at: null,
        locked_at: null,
        report_pending_at: null,
        sync_alerted_at: null,
      });
    });

    it('one row per (delivery, stage, round); stage list; round ≥ 1; verified time and side together; counters ≥ 0; delivery FK', async () => {
      const deliveryId = await newDelivery();
      await stage(deliveryId);
      expect(await sqlState(stage(deliveryId))).toBe(UNIQUE);
      expect(await sqlState(stage(deliveryId, { stage: 'DELIVERY' }))).toBe('ok');
      expect(await sqlState(stage(deliveryId, { round: 2 }))).toBe('ok');
      expect(await sqlState(stage(deliveryId, { stage: 'HANDOFF' }))).toBe(CHECK);
      expect(await sqlState(stage(deliveryId, { stage: 'RETURN', round: 0 }))).toBe(CHECK);
      expect(await sqlState(stage(deliveryId, { round: 3, verified_at: NOW }))).toBe(CHECK);
      expect(await sqlState(stage(deliveryId, { round: 3, verified_by_side: 'TRAVELER' }))).toBe(
        CHECK,
      );
      expect(
        await sqlState(
          stage(deliveryId, { round: 3, verified_at: NOW, verified_by_side: 'SENDER' }),
        ),
      ).toBe(CHECK);
      expect(
        await sqlState(
          stage(deliveryId, { round: 3, verified_at: NOW, verified_by_side: 'OPS_CODE' }),
        ),
      ).toBe('ok');
      expect(await sqlState(stage(deliveryId, { round: 4, attempts: -1 }))).toBe(CHECK);
      expect(await sqlState(stage(deliveryId, { round: 4, regenerated_count: -1 }))).toBe(CHECK);
      expect(await sqlState(stage(randomUUID()))).toBe(FOREIGN_KEY);
    });

    it('a second code for one side of a stage round → unique violation; side list; stage FK', async () => {
      const stageId = await stage(await newDelivery());
      await code(stageId);
      expect(await sqlState(code(stageId))).toBe(UNIQUE);
      expect(await sqlState(code(stageId, { side: 'TRAVELER' }))).toBe('ok');
      expect(await sqlState(code(await stage(await newDelivery()), { side: 'SENDER' }))).toBe(
        CHECK,
      );
      expect(await sqlState(code(randomUUID()))).toBe(FOREIGN_KEY);
    });

    it('an ops-issued code (PD-29) is the counterparty code with an expiry and a staff member; others have neither', async () => {
      const ops = { ops_issued: true, ops_expires_at: LATER, ops_issued_by_staff_id: staffId };
      const fresh = async () => stage(await newDelivery());
      expect(await sqlState(code(await fresh(), ops))).toBe('ok');
      expect(await sqlState(code(await fresh(), { ...ops, side: 'TRAVELER' }))).toBe(CHECK);
      expect(await sqlState(code(await fresh(), { ...ops, ops_expires_at: null }))).toBe(CHECK);
      expect(await sqlState(code(await fresh(), { ...ops, ops_issued_by_staff_id: null }))).toBe(
        CHECK,
      );
      expect(await sqlState(code(await fresh(), { ops_expires_at: LATER }))).toBe(CHECK);
      expect(
        await sqlState(code(await fresh(), { ...ops, ops_issued_by_staff_id: randomUUID() })),
      ).toBe(FOREIGN_KEY);
    });
  });

  describe('T-DB-CUS-01 claims, custody events, evidence, sensitive access, state events', () => {
    it('cur_handover_claim: party list; device time may be NULL; stage FK', async () => {
      const stageId = await stage(await newDelivery());
      const claim = (over: Record<string, unknown>) =>
        insertRow(worker, 'cur_handover_claim', {
          id: randomUUID(),
          created_at: NOW,
          handover_stage_id: stageId,
          claimed_by_party: 'SENDER',
          claimed_at: NOW,
          ...over,
        });
      expect(await sqlState(claim({}))).toBe('ok');
      expect(await sqlState(claim({ claimed_at: null }))).toBe('ok');
      expect(await sqlState(claim({ claimed_by_party: 'STAFF' }))).toBe(CHECK);
      expect(await sqlState(claim({ handover_stage_id: randomUUID() }))).toBe(FOREIGN_KEY);
    });

    it('cur_custody_event: type and actor lists; flags only from CUSTODY_FLAGS, empty by default; delivery FK', async () => {
      const deliveryId = await newDelivery();
      const event = (over: Record<string, unknown>) =>
        insertRow(worker, 'cur_custody_event', {
          id: randomUUID(),
          created_at: NOW,
          delivery_id: deliveryId,
          type: 'PICKED_UP',
          actor_type: 'USER',
          actor_id: randomUUID(),
          verified_at: NOW,
          ...over,
        });
      const id = await event({});
      const { rows: found } = await owner.query(
        `SELECT flags FROM app.cur_custody_event WHERE id = $1`,
        [id],
      );
      expect(found[0]).toEqual({ flags: [] });
      expect(await sqlState(event({ flags: ['LATE_SYNC', 'OFFLINE'] }))).toBe('ok');
      expect(await sqlState(event({ flags: ['LATE_SYNC', 'FAST'] }))).toBe(CHECK);
      expect(await sqlState(event({ type: 'SHIPPED' }))).toBe(CHECK);
      expect(await sqlState(event({ actor_type: 'ROBOT' }))).toBe(CHECK);
      expect(await sqlState(event({ delivery_id: randomUUID() }))).toBe(FOREIGN_KEY);
    });

    it('cur_evidence: stage, status, uploader lists; PENDING by default; a stored photo has object, checksum, size, upload time', async () => {
      const deliveryId = await newDelivery();
      const id = await evidence(deliveryId);
      const { rows: found } = await owner.query(
        `SELECT status, legal_hold, object_key, flagged_at FROM app.cur_evidence WHERE id = $1`,
        [id],
      );
      expect(found[0]).toEqual({
        status: 'PENDING',
        legal_hold: false,
        object_key: null,
        flagged_at: null,
      });
      const stored = {
        status: 'STORED',
        object_key: `evidence/${deliveryId}/x.jpg`,
        sha256: sha256(),
        size_bytes: 120_000,
        uploaded_at: NOW,
      };
      expect(await sqlState(evidence(deliveryId, stored))).toBe('ok');
      expect(await sqlState(evidence(deliveryId, { ...stored, status: 'INTEGRITY_FAILED' }))).toBe(
        'ok',
      );
      for (const column of ['object_key', 'sha256', 'size_bytes', 'uploaded_at']) {
        expect(await sqlState(evidence(deliveryId, { ...stored, [column]: null })), column).toBe(
          CHECK,
        );
      }
      expect(await sqlState(evidence(deliveryId, { ...stored, sha256: randomBytes() }))).toBe(
        CHECK,
      );
      expect(await sqlState(evidence(deliveryId, { ...stored, size_bytes: 0 }))).toBe(CHECK);
      expect(await sqlState(evidence(deliveryId, { stage: 'SELFIE' }))).toBe(CHECK);
      expect(await sqlState(evidence(deliveryId, { status: 'UPLOADED' }))).toBe(CHECK);
      expect(await sqlState(evidence(deliveryId, { uploaded_by_actor_type: 'ROBOT' }))).toBe(CHECK);
      expect(await sqlState(evidence(randomUUID()))).toBe(FOREIGN_KEY);
    });

    it('cur_evidence_access: reason list (OP-36); evidence and staff FKs', async () => {
      const evidenceId = await evidence(await newDelivery());
      const access = (over: Record<string, unknown>) =>
        insertRow(worker, 'cur_evidence_access', {
          id: randomUUID(),
          created_at: NOW,
          evidence_id: evidenceId,
          staff_user_id: staffId,
          reason_code: 'DISPUTE',
          ...over,
        });
      expect(await sqlState(access({ note: 'dispute review' }))).toBe('ok');
      expect(await sqlState(access({ reason_code: 'CURIOUS' }))).toBe(CHECK);
      expect(await sqlState(access({ evidence_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(access({ staff_user_id: randomUUID() }))).toBe(FOREIGN_KEY);
    });

    it('cur_sensitive_access and cur_state_event: kind, viewer, aggregate and actor lists; delivery FK', async () => {
      const deliveryId = await newDelivery();
      const read = (over: Record<string, unknown>) =>
        insertRow(worker, 'cur_sensitive_access', {
          id: randomUUID(),
          created_at: NOW,
          delivery_id: deliveryId,
          kind: 'CODE_DISPLAY',
          viewer_actor_type: 'USER',
          viewer_actor_id: randomUUID(),
          purpose: 'ui',
          ...over,
        });
      expect(await sqlState(read({}))).toBe('ok');
      expect(await sqlState(read({ kind: 'CONTACT_DECRYPT' }))).toBe(CHECK);
      expect(await sqlState(read({ viewer_actor_type: 'ROBOT' }))).toBe(CHECK);
      expect(await sqlState(read({ delivery_id: randomUUID() }))).toBe(FOREIGN_KEY);
      const event = (over: Record<string, unknown>) =>
        insertRow(worker, 'cur_state_event', {
          id: randomUUID(),
          created_at: NOW,
          aggregate_type: 'delivery',
          aggregate_id: deliveryId,
          to_status: 'PENDING_PICKUP',
          cause: 'CONFIRMED',
          actor_type: 'SYSTEM',
          request_id: 'req-test',
          ...over,
        });
      expect(await sqlState(event({}))).toBe('ok');
      expect(await sqlState(event({ aggregate_type: 'handover_stage' }))).toBe('ok');
      expect(await sqlState(event({ aggregate_type: 'booking' }))).toBe(CHECK);
      expect(await sqlState(event({ actor_type: 'ROBOT' }))).toBe(CHECK);
    });
  });

  describe('T-DB-CUS-01 recipient OTP, session and report', () => {
    it('two open OTPs for one (delivery, purpose) → unique violation; an ended one does not count; the other purpose may be open', async () => {
      const deliveryId = await newDelivery();
      const first = await otp(deliveryId);
      expect(await sqlState(otp(deliveryId))).toBe(UNIQUE);
      expect(await sqlState(otp(deliveryId, { purpose: 'CODE_REGEN' }))).toBe('ok');
      await worker.query(`UPDATE app.cur_recipient_otp SET superseded_at = $2 WHERE id = $1`, [
        first,
        NOW,
      ]);
      expect(await sqlState(otp(deliveryId))).toBe('ok');
      expect(await sqlState(otp(await newDelivery()))).toBe('ok');
    });

    it('purpose list; 0 ≤ attempts ≤ max; at most one end; delivery FK; delivery_failed_at column', async () => {
      const deliveryId = await newDelivery();
      expect(await sqlState(otp(deliveryId, { purpose: 'LOGIN' }))).toBe(CHECK);
      expect(await sqlState(otp(deliveryId, { attempts: 6 }))).toBe(CHECK);
      expect(await sqlState(otp(deliveryId, { attempts: -1 }))).toBe(CHECK);
      expect(await sqlState(otp(deliveryId, { consumed_at: NOW, locked_at: NOW }))).toBe(CHECK);
      expect(await sqlState(otp(deliveryId, { consumed_at: NOW, delivery_failed_at: NOW }))).toBe(
        'ok',
      );
      expect(await sqlState(otp(randomUUID()))).toBe(FOREIGN_KEY);
    });

    it('cur_recipient_session: session_hmac unique; delivery FK', async () => {
      const deliveryId = await newDelivery();
      const hmac = randomBytes();
      await session(deliveryId, { session_hmac: hmac });
      expect(await sqlState(session(deliveryId, { session_hmac: hmac }))).toBe(UNIQUE);
      expect(await sqlState(session(randomUUID()))).toBe(FOREIGN_KEY);
    });

    it('cur_recipient_report (OP-7): type list; claimed amount > 0 or NULL; delivery and session FKs', async () => {
      const deliveryId = await newDelivery();
      const sessionId = await session(deliveryId);
      const report = (over: Record<string, unknown>) =>
        insertRow(worker, 'cur_recipient_report', {
          id: randomUUID(),
          created_at: NOW,
          delivery_id: deliveryId,
          session_id: sessionId,
          type: 'DAMAGED',
          description_enc: randomBytes(),
          ...over,
        });
      expect(await sqlState(report({ claimed_amount_paise: 50_000 }))).toBe('ok');
      expect(await sqlState(report({ type: 'OTHER' }))).toBe('ok');
      expect(await sqlState(report({ type: 'LATE' }))).toBe(CHECK);
      expect(await sqlState(report({ claimed_amount_paise: 0 }))).toBe(CHECK);
      expect(await sqlState(report({ delivery_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(report({ session_id: randomUUID() }))).toBe(FOREIGN_KEY);
    });
  });

  describe('T-DB-CUS-01 P6-03 additions (OP-18, OP-31)', () => {
    it('cur_exception_report: cause list; delivery and reporter FKs', async () => {
      const deliveryId = await newDelivery();
      const reporter = await rows.user(worker);
      const report = (over: Record<string, unknown>) =>
        insertRow(worker, 'cur_exception_report', {
          id: randomUUID(),
          created_at: NOW,
          delivery_id: deliveryId,
          cause: 'LOSS_REPORTED',
          description_enc: randomBytes(),
          reported_by_user_id: reporter,
          ...over,
        });
      expect(await sqlState(report({}))).toBe('ok');
      expect(await sqlState(report({ cause: 'RECIPIENT_MISSED' }))).toBe(CHECK);
      expect(await sqlState(report({ delivery_id: randomUUID() }))).toBe(FOREIGN_KEY);
      expect(await sqlState(report({ reported_by_user_id: randomUUID() }))).toBe(FOREIGN_KEY);
    });

    it('ldg_dues_item: one CASH_COMMISSION item per booking (E8/E9 defence in depth)', async () => {
      const { rows: idx } = await owner.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'ldg_dues_item_cash_commission_booking_key'`,
      );
      expect(idx[0]?.indexdef).toMatch(
        /UNIQUE INDEX .*\(booking_id\) WHERE \(source = 'CASH_COMMISSION'::text\)/,
      );
    });
  });

  describe('T-DB-CUS-01 ops_support_case and ops_support_message (OP-17)', () => {
    it('a case with neither user nor delivery → check violation; a recipient case names its delivery; defaults OPEN', async () => {
      const userId = await rows.user(worker);
      const deliveryId = await newDelivery();
      expect(await sqlState(supportCase({}))).toBe(CHECK);
      const id = await supportCase({ user_id: userId });
      const { rows: found } = await owner.query(
        `SELECT status, assigned_staff_id, resolved_at, source_event_id, version FROM app.ops_support_case
          WHERE id = $1`,
        [id],
      );
      expect(found[0]).toEqual({
        status: 'OPEN',
        assigned_staff_id: null,
        resolved_at: null,
        source_event_id: null,
        version: 0,
      });
      expect(
        await sqlState(
          supportCase({
            raised_by_type: 'RECIPIENT',
            delivery_id: deliveryId,
            category: 'RECIPIENT_REPORT',
          }),
        ),
      ).toBe('ok');
      expect(await sqlState(supportCase({ raised_by_type: 'RECIPIENT', user_id: userId }))).toBe(
        CHECK,
      );
    });

    it('raised-by, category and status lists; RESOLVED/CLOSED need resolved_at; source_event_id unique (replay-safe)', async () => {
      const userId = await rows.user(worker);
      const base = { user_id: userId };
      expect(await sqlState(supportCase({ ...base, raised_by_type: 'SYSTEM' }))).toBe(CHECK);
      expect(await sqlState(supportCase({ ...base, category: 'REFUND' }))).toBe(CHECK);
      expect(await sqlState(supportCase({ ...base, status: 'ESCALATED' }))).toBe(CHECK);
      expect(await sqlState(supportCase({ ...base, status: 'RESOLVED' }))).toBe(CHECK);
      expect(await sqlState(supportCase({ ...base, status: 'CLOSED' }))).toBe(CHECK);
      expect(await sqlState(supportCase({ ...base, status: 'CLOSED', resolved_at: NOW }))).toBe(
        'ok',
      );
      const sourceEventId = randomUUID();
      await supportCase({ ...base, source_event_id: sourceEventId });
      expect(await sqlState(supportCase({ ...base, source_event_id: sourceEventId }))).toBe(UNIQUE);
      // Cases without a source event (user or staff opened) do not collide
      expect(await sqlState(supportCase(base))).toBe('ok');
    });

    it('foreign keys: user, delivery, booking, trip, assigned staff', async () => {
      const userId = await rows.user(worker);
      for (const column of [
        'user_id',
        'delivery_id',
        'booking_id',
        'trip_id',
        'assigned_staff_id',
      ]) {
        expect(
          await sqlState(supportCase({ user_id: userId, [column]: randomUUID() })),
          column,
        ).toBe(FOREIGN_KEY);
      }
      expect(await sqlState(supportCase({ user_id: userId, assigned_staff_id: staffId }))).toBe(
        'ok',
      );
    });

    it('ops_support_message: author list; only SYSTEM has no author id; case FK', async () => {
      const caseId = await supportCase({ user_id: await rows.user(worker) });
      expect(await sqlState(message(caseId))).toBe('ok');
      expect(await sqlState(message(caseId, { author_type: 'USER' }))).toBe(CHECK);
      expect(
        await sqlState(message(caseId, { author_type: 'RECIPIENT', author_id: randomUUID() })),
      ).toBe('ok');
      expect(
        await sqlState(message(caseId, { author_type: 'PROVIDER', author_id: randomUUID() })),
      ).toBe(CHECK);
      expect(await sqlState(message(randomUUID()))).toBe(FOREIGN_KEY);
    });
  });

  describe('T-DB-CUS-01 forward FKs and the open review item per (type, delivery)', () => {
    it('ops_review_item.delivery_id → cur_delivery, indexed; two open items per (type, delivery) → unique violation', async () => {
      const userId = await rows.user(worker);
      const deliveryId = await newDelivery();
      expect(await sqlState(reviewItem({ user_id: userId, delivery_id: randomUUID() }))).toBe(
        FOREIGN_KEY,
      );
      const first = await reviewItem({
        type: 'ROUTE_DISTANCE_FALLBACK',
        trip_id: await rows.trip(worker, userId),
        delivery_id: deliveryId,
      });
      expect(
        await sqlState(
          reviewItem({
            type: 'ROUTE_DISTANCE_FALLBACK',
            trip_id: await rows.trip(worker, userId),
            delivery_id: deliveryId,
          }),
        ),
      ).toBe(UNIQUE);
      // Another type, another delivery, or no delivery: no conflict
      expect(await sqlState(reviewItem({ user_id: userId, delivery_id: deliveryId }))).toBe('ok');
      expect(
        await sqlState(
          reviewItem({
            type: 'ROUTE_DISTANCE_FALLBACK',
            trip_id: await rows.trip(worker, userId),
            delivery_id: await newDelivery(),
          }),
        ),
      ).toBe('ok');
      // A closed item does not count
      await worker.query(`UPDATE app.ops_review_item SET status = 'CLOSED' WHERE id = $1`, [first]);
      expect(
        await sqlState(
          reviewItem({
            type: 'ROUTE_DISTANCE_FALLBACK',
            trip_id: await rows.trip(worker, userId),
            delivery_id: deliveryId,
          }),
        ),
      ).toBe('ok');
      const { rows: idx } = await owner.query(
        `SELECT 1 FROM pg_indexes WHERE schemaname = 'app' AND indexname = 'ops_review_item_delivery_id_idx'`,
      );
      expect(idx).toHaveLength(1);
    });

    it('foreign keys of the custody and support tables, and the two forward FKs (bkg_booking, ops_review_item)', async () => {
      const { rows: fks } = await owner.query<{ table: string; column: string; target: string }>(
        `SELECT t.relname AS table, a.attname AS column, (SELECT relname FROM pg_class WHERE oid = c.confrelid) AS target
           FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          WHERE c.contype = 'f' AND (t.relname LIKE 'cur\\_%' OR t.relname LIKE 'ops\\_support\\_%'
             OR (c.confrelid = 'app.cur_delivery'::regclass)) ORDER BY 1, 2`,
      );
      expect(fks.map((f) => `${f.table}.${f.column} → ${f.target}`)).toEqual([
        'bkg_booking.delivery_id → cur_delivery',
        'cur_custody_event.delivery_id → cur_delivery',
        'cur_delivery.collection_place_id → rte_place',
        'cur_delivery.delivery_stop_id → rte_trip_stop',
        'cur_delivery.pickup_stop_id → rte_trip_stop',
        'cur_delivery.sender_id → idn_user',
        'cur_delivery.shipment_id → shp_shipment',
        'cur_delivery.traveler_id → idn_user',
        'cur_delivery.trip_id → rte_trip',
        'cur_evidence.delivery_id → cur_delivery',
        'cur_evidence_access.evidence_id → cur_evidence',
        'cur_evidence_access.staff_user_id → idn_staff_user',
        'cur_exception_report.delivery_id → cur_delivery',
        'cur_exception_report.reported_by_user_id → idn_user',
        'cur_handover_claim.handover_stage_id → cur_handover_stage',
        'cur_handover_code.handover_stage_id → cur_handover_stage',
        'cur_handover_code.ops_issued_by_staff_id → idn_staff_user',
        'cur_handover_stage.delivery_id → cur_delivery',
        'cur_recipient_otp.delivery_id → cur_delivery',
        'cur_recipient_report.delivery_id → cur_delivery',
        'cur_recipient_report.session_id → cur_recipient_session',
        'cur_recipient_session.delivery_id → cur_delivery',
        'cur_sensitive_access.delivery_id → cur_delivery',
        'ops_review_item.delivery_id → cur_delivery',
        'ops_support_case.assigned_staff_id → idn_staff_user',
        'ops_support_case.booking_id → bkg_booking',
        'ops_support_case.delivery_id → cur_delivery',
        'ops_support_case.trip_id → rte_trip',
        'ops_support_case.user_id → idn_user',
        'ops_support_message.case_id → ops_support_case',
      ]);
    });

    it('due and partial indexes: overdue, reveal, sync (once per stage), photo (once per slot), open OTP, open review item per delivery', async () => {
      const { rows: defs } = await owner.query<{ name: string; def: string }>(
        `SELECT indexname AS name, indexdef AS def FROM pg_indexes WHERE schemaname = 'app' AND indexname = ANY($1)`,
        [
          [
            'cur_delivery_overdue_due_idx',
            'cur_handover_stage_reveal_due_idx',
            'cur_handover_stage_sync_due_idx',
            'cur_evidence_photo_due_idx',
            'cur_recipient_otp_one_open_key',
            'ops_review_item_open_delivery_key',
          ],
        ],
      );
      const def = (name: string) => defs.find((d) => d.name === name)?.def ?? '';
      expect(def('cur_delivery_overdue_due_idx')).toMatch(
        /\(expected_arrival_at\) WHERE \(\(status = 'IN_TRANSIT'::text\) AND \(overdue_alerted_at IS NULL\)\)/,
      );
      expect(def('cur_handover_stage_reveal_due_idx')).toMatch(
        /\(seat_reveal_at\) WHERE \(seat_revealed_at IS NULL\)/,
      );
      expect(def('cur_handover_stage_sync_due_idx')).toMatch(
        /\(sync_due_at\) WHERE \(\(verified_at IS NULL\) AND \(sync_alerted_at IS NULL\)\)/,
      );
      expect(def('cur_evidence_photo_due_idx')).toMatch(
        /\(due_at\) WHERE \(\(status = 'PENDING'::text\) AND \(flagged_at IS NULL\)\)/,
      );
      expect(def('cur_recipient_otp_one_open_key')).toMatch(
        /UNIQUE INDEX .*\(delivery_id, purpose\) WHERE/,
      );
      expect(def('ops_review_item_open_delivery_key')).toMatch(
        /UNIQUE INDEX .*\(type, delivery_id\) WHERE .*delivery_id IS NOT NULL/,
      );
    });

    it('plain indexes: cur_delivery (trip_id), (sender_id), (traveler_id), (status, updated_at); support case (status, created_at)', async () => {
      const { rows: defs } = await owner.query<{ def: string }>(
        `SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'app'
            AND tablename IN ('cur_delivery', 'ops_support_case')`,
      );
      const columns = defs.map((d) => /\(([^)]*)\)/.exec(d.def)?.[1]);
      for (const cols of [
        'trip_id',
        'sender_id',
        'traveler_id',
        'status, updated_at',
        'status, created_at',
      ]) {
        expect(columns, cols).toContain(cols);
      }
    });
  });

  describe('T-DB-CUS-01 append tables refuse UPDATE and DELETE (trigger and grant; custody spec §2.2)', () => {
    it.each(APPEND_TABLES)('%s', async (table) => {
      // One row in each append table
      const deliveryId = await newDelivery();
      const stageId = await stage(deliveryId);
      const evidenceId = await evidence(deliveryId);
      const sessionId = await session(deliveryId);
      const reporterId = await rows.user(worker);
      const caseId = await supportCase({ delivery_id: deliveryId, raised_by_type: 'RECIPIENT' });
      const base = { id: randomUUID(), created_at: NOW };
      const insert: Record<string, Record<string, unknown>> = {
        cur_handover_claim: { ...base, handover_stage_id: stageId, claimed_by_party: 'TRAVELER' },
        cur_custody_event: {
          ...base,
          delivery_id: deliveryId,
          type: 'PICKED_UP',
          actor_type: 'USER',
        },
        cur_evidence_access: {
          ...base,
          evidence_id: evidenceId,
          staff_user_id: staffId,
          reason_code: 'LEGAL',
        },
        cur_sensitive_access: {
          ...base,
          delivery_id: deliveryId,
          kind: 'RECIPIENT_LINK_READ',
          viewer_actor_type: 'SYSTEM',
          purpose: 'notification:x',
        },
        cur_recipient_report: {
          ...base,
          delivery_id: deliveryId,
          session_id: sessionId,
          type: 'OTHER',
          description_enc: randomBytes(),
        },
        cur_exception_report: {
          ...base,
          delivery_id: deliveryId,
          cause: 'DAMAGE_REPORTED',
          description_enc: randomBytes(),
          reported_by_user_id: reporterId,
        },
        cur_state_event: {
          ...base,
          aggregate_type: 'evidence',
          aggregate_id: evidenceId,
          to_status: 'PENDING',
          cause: 'UPLOAD_URL',
          actor_type: 'USER',
          request_id: 'req-test',
        },
        ops_support_message: {
          ...base,
          case_id: caseId,
          author_type: 'RECIPIENT',
          author_id: deliveryId,
          body_enc: randomBytes(),
        },
      };
      await insertRow(worker, table, insert[table] ?? {});
      expect(await sqlState(worker.query(`UPDATE app.${table} SET id = id`))).toBe(NO_PRIVILEGE);
      expect(await sqlState(worker.query(`DELETE FROM app.${table}`))).toBe(NO_PRIVILEGE);
      expect(await sqlState(owner.query(`UPDATE app.${table} SET id = id`))).toBe(APPEND_REJECTED);
      expect(await sqlState(owner.query(`DELETE FROM app.${table}`))).toBe(APPEND_REJECTED);
    });

    it('grants: mutable tables SELECT, INSERT, UPDATE; append tables SELECT, INSERT; no DELETE anywhere', async () => {
      const privileges = async (table: string, role: string) =>
        (
          await owner.query<{ privs: string[] }>(
            `SELECT array(SELECT p FROM unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
                           WHERE has_table_privilege($2, $1::regclass, p)) AS privs`,
            [`app.${table}`, role],
          )
        ).rows[0]?.privs;
      for (const role of ['api_rw', 'worker_rw']) {
        for (const table of MUTABLE_TABLES) {
          expect(await privileges(table, role), `${table} ${role}`).toEqual([
            'SELECT',
            'INSERT',
            'UPDATE',
          ]);
        }
        for (const table of APPEND_TABLES) {
          expect(await privileges(table, role), `${table} ${role}`).toEqual(['SELECT', 'INSERT']);
        }
      }
    });
  });

  describe('T-DB-CUS-02 orphan checks (custody spec §2.2; schema §9.2)', () => {
    it('custody.delivery-booking and money.cash-delivery each report a broken reference', async () => {
      const orphanDelivery = await newDelivery({ booking_id: randomUUID() });
      const confirmation = await insertRow(worker, 'pay_cash_confirmation', {
        id: randomUUID(),
        updated_at: NOW,
        delivery_id: randomUUID(),
        stage: 'PICKUP',
        amount_paise: 14_900,
        confirmed_by_user_id: await rows.user(worker),
      });
      const intact = await insertRow(worker, 'pay_cash_confirmation', {
        id: randomUUID(),
        updated_at: NOW,
        delivery_id: orphanDelivery,
        stage: 'PICKUP',
        amount_paise: 14_900,
        confirmed_by_user_id: await rows.user(worker),
      });
      expect(CUSTODY_ORPHAN_CHECKS.map((c) => c.name)).toEqual(['custody.delivery-booking']);
      const cashCheck = MONEY_ORPHAN_CHECKS.find((c) => c.name === 'money.cash-delivery');
      const custodyCheck = CUSTODY_ORPHAN_CHECKS[0];
      expect(cashCheck).toBeDefined();
      const found = async (sql: string) =>
        (await owner.query<{ id: string }>(sql)).rows.map((r) => r.id);
      expect(await found(custodyCheck?.sql ?? '')).toContain(orphanDelivery);
      const cash = await found(cashCheck?.sql ?? '');
      expect(cash).toContain(confirmation);
      expect(cash).not.toContain(intact);
    });
  });
});
