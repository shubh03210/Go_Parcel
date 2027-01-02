// Booking statements (marketplace spec §2.1, §3, §5; schema §8.2). Times are parameters from the injected clock
// (platform spec §3.2). Status changes are conditional on the current status (arch §7.1).
import type {
  BookingCancelReason,
  BookingInitiator,
  BookingOpsAttention,
  BookingStatus,
  PaymentMethod,
} from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

export interface BookingRow {
  id: string;
  short_code: string;
  shipment_id: string;
  trip_id: string;
  sender_id: string;
  traveler_id: string;
  initiator: BookingInitiator;
  pickup_stop_id: string;
  delivery_stop_id: string;
  quote_id: string;
  price_paise: number;
  commission_paise: number;
  gst_paise: number;
  earning_paise: number;
  declared_value_paise: number;
  payment_method: PaymentMethod;
  short_halt_ack: boolean;
  status: BookingStatus;
  cancel_reason: BookingCancelReason | null;
  request_expires_at: Date | null;
  payment_due_at: Date | null;
  accepted_at: Date | null;
  confirmed_at: Date | null;
  ops_attention: BookingOpsAttention | null;
  confirmed_attempt_id: string | null;
  /** Set once the delivery exists (custody, P6-02); the party screens link to it (P6-09). */
  delivery_id: string | null;
}

const BOOKING_COLUMNS = `
  id::text, short_code, shipment_id::text, trip_id::text, sender_id::text, traveler_id::text, initiator,
  pickup_stop_id::text, delivery_stop_id::text, quote_id::text, price_paise, commission_paise, gst_paise,
  earning_paise, declared_value_paise,
  payment_method, short_halt_ack, status, cancel_reason, request_expires_at, payment_due_at, accepted_at,
  confirmed_at, ops_attention, confirmed_attempt_id::text, delivery_id::text`;

export const bookingById = defineSql<[string], BookingRow>(`
  SELECT ${BOOKING_COLUMNS} FROM app.bkg_booking WHERE id = $1::uuid`);

/** §5.1 step 7 / §5.2 step 4: live requests (REQUESTED by the sender) or live offers (OFFERED) of a parcel. */
export const countPendingOfShipment = defineSql<[string, BookingStatus], { n: number }>(`
  SELECT count(*)::int AS n FROM app.bkg_booking WHERE shipment_id = $1::uuid AND status = $2`);

/** OP-13: the live REQUESTED/OFFERED booking of one leg (at most one: partial unique index). */
export const pendingOfLeg = defineSql<
  [string, string, string, string],
  { id: string; status: BookingStatus }
>(`
  SELECT id::text, status FROM app.bkg_booking
   WHERE shipment_id = $1::uuid AND trip_id = $2::uuid AND pickup_stop_id = $3::uuid AND delivery_stop_id = $4::uuid
     AND status IN ('REQUESTED', 'OFFERED')`);

export const shortCodeTaken = defineSql<[string], { id: string }>(`
  SELECT id::text FROM app.bkg_booking WHERE short_code = $1`);

export const insertBooking = defineSql<
  [
    id: string,
    now: Date,
    shortCode: string,
    shipmentId: string,
    tripId: string,
    senderId: string,
    travelerId: string,
    initiator: BookingInitiator,
    pickupStopId: string,
    deliveryStopId: string,
    quoteId: string,
    pricePaise: number,
    commissionPaise: number,
    gstPaise: number,
    earningPaise: number,
    declaredValuePaise: number,
    configSnapshot: string,
    paymentMethod: PaymentMethod,
    shortHaltAck: boolean,
    status: BookingStatus,
    requestExpiresAt: Date,
  ]
>(`
  INSERT INTO app.bkg_booking
    (id, created_at, updated_at, short_code, shipment_id, trip_id, sender_id, traveler_id, initiator, pickup_stop_id,
     delivery_stop_id, quote_id, price_paise, commission_paise, gst_paise, earning_paise, declared_value_paise,
     config_snapshot, payment_method, short_halt_ack, status, request_expires_at)
  VALUES ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8, $9::uuid,
          $10::uuid, $11::uuid, $12, $13, $14, $15, $16, $17::jsonb, $18, $19, $20, $21::timestamptz)`);

/** A status change (arch §7.1): zero rows when the booking is no longer in `from`. */
export const transitionBooking = defineSql<
  [string, BookingStatus, BookingStatus, BookingCancelReason | null, Date],
  { id: string }
>(`
  UPDATE app.bkg_booking
     SET status = $3, cancel_reason = $4, version = version + 1, updated_at = $5::timestamptz
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/** Accept §6.1 step 7: the ids of a parcel's REQUESTED/OFFERED bookings, to lock them (rank 4, ascending id). */
export const pendingIdsOfShipment = defineSql<[string], { id: string }>(`
  SELECT id::text FROM app.bkg_booking
   WHERE shipment_id = $1::uuid AND status IN ('REQUESTED', 'OFFERED')
   ORDER BY id`);

/** `sweep-requests` (§10.1): REQUESTED/OFFERED bookings past `request_expires_at`, oldest first (own due index). */
export const dueRequestIds = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.bkg_booking
   WHERE status IN ('REQUESTED', 'OFFERED') AND request_expires_at <= $1::timestamptz
   ORDER BY request_expires_at, id
   LIMIT $2`);

/** `sweep-payment-due` (money spec §6.4; index `bkg_booking_payment_due_idx`): AAP past `payment_due_at`. */
export const duePaymentIds = defineSql<[Date, number], { id: string }>(`
  SELECT id::text FROM app.bkg_booking
   WHERE status = 'ACCEPTED_AWAITING_PAYMENT' AND payment_due_at <= $1::timestamptz
   ORDER BY payment_due_at, id
   LIMIT $2`);

/**
 * Online confirmation (money spec §6.3 row 1, §6.4 step 3, OP-4): ACCEPTED_AWAITING_PAYMENT → CONFIRMED with
 * `confirmed_at` and the confirming attempt. $1 id, $2 now, $3 attempt id. Zero rows = no longer AAP.
 */
export const confirmOnlineBooking = defineSql<[string, Date, string], { id: string }>(`
  UPDATE app.bkg_booking
     SET status = 'CONFIRMED', confirmed_at = $2::timestamptz, confirmed_attempt_id = $3::uuid,
         version = version + 1, updated_at = $2::timestamptz
   WHERE id = $1::uuid AND status = 'ACCEPTED_AWAITING_PAYMENT'
  RETURNING id::text`);

/** `sweep-trip-progress` (§10.3, OP-25): the trip's live bookings — AAP, CONFIRMED, IN_FULFILMENT — read unlocked. */
export const liveIdsOfTrip = defineSql<[string], { id: string }>(`
  SELECT id::text FROM app.bkg_booking
   WHERE trip_id = $1::uuid AND status IN ('ACCEPTED_AWAITING_PAYMENT', 'CONFIRMED', 'IN_FULFILMENT')
   ORDER BY id`);

/**
 * Accept §6.1 step 14 (arch §7.3): REQUESTED/OFFERED → ACCEPTED_AWAITING_PAYMENT (`payment_due_at`) or CONFIRMED
 * (`confirmed_at`), with `accepted_at` and the short-halt acknowledgement, in one statement (the payment-due CHECK).
 * Zero rows when the booking is no longer in `from`.
 */
export const acceptBooking = defineSql<
  [
    id: string,
    from: BookingStatus,
    to: BookingStatus,
    now: Date,
    paymentDueAt: Date | null,
    confirmedAt: Date | null,
    shortHaltAck: boolean,
  ],
  { id: string }
>(`
  UPDATE app.bkg_booking
     SET status = $3, accepted_at = $4::timestamptz, payment_due_at = $5::timestamptz,
         confirmed_at = $6::timestamptz, short_halt_ack = short_halt_ack OR $7,
         version = version + 1, updated_at = $4::timestamptz
   WHERE id = $1::uuid AND status = $2
  RETURNING id::text`);

/** One `bkg_state_event` per transition (§2.5; aggregate type `booking`). */
export const insertBookingStateEvent = defineSql<
  [string, Date, string, BookingStatus | null, BookingStatus, string, string, string | null, string]
>(`
  INSERT INTO app.bkg_state_event
    (id, created_at, aggregate_type, aggregate_id, from_status, to_status, cause, actor_type, actor_id, request_id)
  VALUES ($1::uuid, $2::timestamptz, 'booking', $3::uuid, $4, $5, $6, $7, $8::uuid, $9)`);

/** The booking's timeline (§13.2): status, cause and time; actor ids are never returned. */
export const timelineOfBooking = defineSql<
  [string],
  { to_status: BookingStatus; cause: string; created_at: Date }
>(`
  SELECT to_status, cause, created_at FROM app.bkg_state_event
   WHERE aggregate_type = 'booking' AND aggregate_id = $1::uuid
   ORDER BY created_at, id`);

/** Cascade enumeration (§12.2, P4-07): the bookings in `statuses` where the user is a party (sender or traveler). */
export const bookingIdsOfParty = defineSql<[string, BookingStatus[]], { id: string }>(`
  SELECT id::text FROM app.bkg_booking
   WHERE (sender_id = $1::uuid OR traveler_id = $1::uuid) AND status = ANY($2::text[])
   ORDER BY id`);

/** Cascade trip item (§12.2 step 2): a trip's REQUESTED/OFFERED bookings with their parcels, to lock both in order. */
export const pendingOfTrip = defineSql<[string], { id: string; shipment_id: string }>(`
  SELECT id::text, shipment_id::text FROM app.bkg_booking
   WHERE trip_id = $1::uuid AND status IN ('REQUESTED', 'OFFERED')
   ORDER BY id`);

/**
 * Cascade step 4 (§12.2, AUTH-005 AC 1): flag a CONFIRMED or IN_FULFILMENT booking for custody resolution, only while
 * the flag is NULL. Zero rows when already flagged or no longer in those states. Not a status change.
 */
export const flagCustodyResolution = defineSql<[string, Date], { id: string }>(`
  UPDATE app.bkg_booking
     SET ops_attention = 'CUSTODY_RESOLUTION', version = version + 1, updated_at = $2::timestamptz
   WHERE id = $1::uuid AND ops_attention IS NULL AND status IN ('CONFIRMED', 'IN_FULFILMENT')
  RETURNING id::text`);

/**
 * `GET /bookings` (§13.1, P4-09): the user's bookings, newest first (UUIDv7 ids), filtered by role, statuses, parcel
 * and trip; `after` is the last id of the previous page. Indexes (sender_id, status), (traveler_id, status).
 */
export const listBookingsOfUser = defineSql<
  [
    userId: string,
    role: 'SENDER' | 'TRAVELER' | null,
    statuses: BookingStatus[] | null,
    shipmentId: string | null,
    tripId: string | null,
    after: string | null,
    limit: number,
  ],
  BookingRow
>(`
  SELECT ${BOOKING_COLUMNS} FROM app.bkg_booking
   WHERE CASE $2::text
           WHEN 'SENDER' THEN sender_id = $1::uuid
           WHEN 'TRAVELER' THEN traveler_id = $1::uuid
           ELSE (sender_id = $1::uuid OR traveler_id = $1::uuid)
         END
     AND ($3::text[] IS NULL OR status = ANY($3::text[]))
     AND ($4::uuid IS NULL OR shipment_id = $4::uuid)
     AND ($5::uuid IS NULL OR trip_id = $5::uuid)
     AND ($6::uuid IS NULL OR id < $6::uuid)
   ORDER BY id DESC
   LIMIT $7`);

/**
 * The booking's delivery (custody spec §4.1, OP-1; P6-02): set once, in the transaction that made the booking
 * CONFIRMED (or the backfill). $1 booking, $2 delivery, $3 now.
 */
export const setBookingDelivery = defineSql<[string, string, Date], { id: string }>(`
  UPDATE app.bkg_booking SET delivery_id = $2::uuid, updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND (delivery_id IS NULL OR delivery_id = $2::uuid)
  RETURNING id::text`);

/**
 * §4.7 backfill (custody spec OP-25; marketplace OP-33): CONFIRMED bookings without a delivery, oldest first.
 * $1 limit.
 */
export const confirmedWithoutDelivery = defineSql<[number], { id: string }>(`
  SELECT id::text FROM app.bkg_booking
   WHERE status = 'CONFIRMED' AND delivery_id IS NULL ORDER BY confirmed_at NULLS FIRST, id LIMIT $1`);

/** The delivery monitor's booking facts (custody spec §13, P6-09a): short code, payment method, status. $1 ids. */
export const bookingFactsForMonitor = defineSql<
  [string[]],
  { id: string; short_code: string; payment_method: PaymentMethod; status: BookingStatus }
>(`
  SELECT id::text, short_code, payment_method, status FROM app.bkg_booking WHERE id = ANY($1::uuid[])`);

/** The trip's bookings that have a delivery (custody spec §12.2, P6-09 `GET /trips/{id}/handovers`). $1 trip id. */
export const deliveriesOfTrip = defineSql<
  [string],
  {
    id: string;
    short_code: string;
    sender_id: string;
    delivery_id: string;
    pickup_stop_id: string;
    delivery_stop_id: string;
    payment_method: PaymentMethod;
    price_paise: number;
  }
>(`
  SELECT id::text, short_code, sender_id::text, delivery_id::text, pickup_stop_id::text, delivery_stop_id::text,
         payment_method, price_paise
    FROM app.bkg_booking WHERE trip_id = $1::uuid AND delivery_id IS NOT NULL ORDER BY id`);
