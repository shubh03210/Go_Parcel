// Marketplace statements of pending-sync reports (custody spec §7.1, §7.3; marketplace spec §2.1; schema §8.2; P6-04).
// One PENDING report per (booking, type): partial UNIQUE `bkg_pending_report_pending_key` (migration
// 20270101140000_pending_reports). Times come from the injected clock.
import type {
  ActorType,
  PendingReportStage,
  PendingReportStatus,
  PendingReportType,
} from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface PendingReportRow {
  id: string;
  booking_id: string;
  stage: PendingReportStage;
  type: PendingReportType;
  reporter_actor_type: ActorType;
  reporter_actor_id: string | null;
  reported_at: Date;
  apply_at: Date;
  status: PendingReportStatus;
}

const COLUMNS = `
  id::text, booking_id::text, stage, type, reporter_actor_type, reporter_actor_id::text, reported_at, apply_at, status`;

/**
 * §7.1: holds one report; nothing when the booking already has a PENDING report of the type. $1 id, $2 now,
 * $3 booking, $4 stage, $5 type, $6 reporter type, $7 reporter id, $8 apply_at.
 */
export const insertPendingReport = defineSql<
  [string, Date, string, PendingReportStage, PendingReportType, ActorType, string | null, Date],
  PendingReportRow
>(`
  INSERT INTO app.bkg_pending_report
    (id, created_at, updated_at, booking_id, stage, type, reporter_actor_type, reporter_actor_id, reported_at, apply_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3::uuid, $4, $5, $6, $7::uuid, $2::timestamptz, $8::timestamptz)
  ON CONFLICT (booking_id, type) WHERE status = 'PENDING' DO NOTHING
  RETURNING ${COLUMNS}`);

/** The PENDING report of a type on a booking, if any. */
export const pendingReportOf = defineSql<[string, PendingReportType], PendingReportRow>(`
  SELECT ${COLUMNS} FROM app.bkg_pending_report WHERE booking_id = $1::uuid AND type = $2 AND status = 'PENDING'`);

export const pendingReportById = defineSql<[string], PendingReportRow>(`
  SELECT ${COLUMNS} FROM app.bkg_pending_report WHERE id = $1::uuid`);

/** §7.3 `listDue`: PENDING reports with `apply_at ≤ now`, deadline order (index `bkg_pending_report_apply_due_idx`). */
export const duePendingReportIds = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.bkg_pending_report
   WHERE status = 'PENDING' AND apply_at <= $1::timestamptz
   ORDER BY apply_at, id LIMIT $2`);

/** §7.3: PENDING → SUPERSEDED, once. $1 id, $2 now. */
export const supersedePendingReport = defineSql<[string, Date], { id: string }>(`
  UPDATE app.bkg_pending_report
     SET status = 'SUPERSEDED', updated_at = $2::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING'
  RETURNING id::text`);

/** The stage's sync deadline moved later (a trip delay, custody §4.2): the report follows it. $1 id, $2 apply_at, $3 now. */
export const rebasePendingReport = defineSql<[string, Date, Date]>(`
  UPDATE app.bkg_pending_report
     SET apply_at = $2::timestamptz, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'PENDING'`);

/** PENDING reports left on one stage of a booking (OP-11: `report_pending_at` is cleared when none is left). */
export const pendingCountOnStage = defineSql<[string, PendingReportStage], { n: number }>(`
  SELECT count(*)::int AS n FROM app.bkg_pending_report
   WHERE booking_id = $1::uuid AND stage = $2 AND status = 'PENDING'`);

/**
 * The delivery monitor (custody spec §13, P6-09a; `pendingReports.listForMonitor`): the reports of the listed bookings,
 * only PENDING ones when $2 is true; oldest first. $1 booking ids, $2 pending only.
 */
export const pendingReportsForMonitor = defineSql<[string[], boolean], PendingReportRow>(`
  SELECT ${COLUMNS} FROM app.bkg_pending_report
   WHERE booking_id = ANY($1::uuid[]) AND (NOT $2::boolean OR status = 'PENDING')
   ORDER BY reported_at, id`);
