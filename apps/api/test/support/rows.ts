// Row builders for database tests (P3-01 onward): insert a row with sensible defaults and return its id.
// Every value goes through a query parameter; geography columns take WKT text ('POINT(lon lat)').
import { randomUUID } from 'node:crypto';
import type pg from 'pg';

export const NOW = new Date('2026-12-13T10:00:00Z');

/** 64 random bytes standing in for a ciphertext or blind index. */
export function randomBytes(): Buffer {
  return Buffer.from([0, 1, 2, 3].map(() => randomUUID().replaceAll('-', '')).join(''), 'hex');
}

/** `INSERT INTO app.<table> (<keys>) VALUES (…)`; returns the row's `id` (or `null` for tables without one). */
export async function insertRow(
  client: pg.Client,
  table: string,
  row: Record<string, unknown>,
): Promise<string> {
  const keys = Object.keys(row);
  const sql = `INSERT INTO app.${table} (${keys.map((k) => `"${k}"`).join(', ')})
               VALUES (${keys.map((_, i) => `$${String(i + 1)}`).join(', ')})`;
  await client.query(sql, Object.values(row));
  return typeof row['id'] === 'string' ? row['id'] : '';
}

const std = (): Record<string, unknown> => ({ id: randomUUID(), updated_at: NOW });

export const rows = {
  user: (c: pg.Client, over: Record<string, unknown> = {}) =>
    insertRow(c, 'idn_user', { ...std(), status: 'ACTIVE', phone_hmac: randomBytes(), ...over }),

  staff: (c: pg.Client) =>
    insertRow(c, 'idn_staff_user', {
      ...std(),
      name: 'Test Staff',
      phone_enc: randomBytes(),
      phone_hmac: randomBytes(),
    }),

  city: (c: pg.Client, over: Record<string, unknown> = {}) =>
    insertRow(c, 'rte_city', {
      ...std(),
      name: `City ${randomUUID().slice(0, 8)}`,
      state: 'Test State',
      centroid: 'POINT(77.2 28.6)',
      ...over,
    }),

  place: (c: pg.Client, cityId: string, over: Record<string, unknown> = {}) =>
    insertRow(c, 'rte_place', {
      ...std(),
      city_id: cityId,
      type: 'BUS_STAND',
      name: 'Test place',
      location: 'POINT(77.2 28.6)',
      ...over,
    }),

  trip: (c: pg.Client, travelerId: string, over: Record<string, unknown> = {}) =>
    insertRow(c, 'rte_trip', { ...std(), traveler_id: travelerId, mode: 'BUS', ...over }),

  stop: (c: pg.Client, tripId: string, placeId: string, over: Record<string, unknown> = {}) =>
    insertRow(c, 'rte_trip_stop', {
      ...std(),
      trip_id: tripId,
      seq: 0,
      place_id: placeId,
      ...over,
    }),

  vehicle: (c: pg.Client, ownerId: string, over: Record<string, unknown> = {}) =>
    insertRow(c, 'trv_vehicle', {
      ...std(),
      owner_id: ownerId,
      registration_enc: randomBytes(),
      registration_hmac: randomBytes(),
      make_model: 'Maruti Swift',
      colour: 'White',
      ...over,
    }),

  category: (c: pg.Client, over: Record<string, unknown> = {}) =>
    insertRow(c, 'shp_category', {
      ...std(),
      code: `CAT_${randomUUID().slice(0, 8).toUpperCase()}`,
      name: 'Documents',
      ...over,
    }),

  shipment: (c: pg.Client, senderId: string, over: Record<string, unknown> = {}) =>
    insertRow(c, 'shp_shipment', { ...std(), sender_id: senderId, ...over }),
};

/** Fields of a parcel that passed publish (shipments spec §5.2), for rows in a state after DRAFT. */
export function publishedShipment(
  originCityId: string,
  destinationCityId: string,
  categoryId: string,
): Record<string, unknown> {
  return {
    status: 'OPEN',
    origin_city_id: originCityId,
    destination_city_id: destinationCityId,
    size_class: 'S',
    weight_g: 500,
    category_id: categoryId,
    description: 'Two books',
    declared_value_paise: 100_000,
    window_start: NOW,
    window_end: new Date(NOW.getTime() + 3 * 86_400_000),
    recipient_name_enc: randomBytes(),
    recipient_phone_enc: randomBytes(),
    recipient_phone_hmac: randomBytes(),
    recipient_consent: true,
    payment_method: 'ONLINE',
    published_at: NOW,
    expires_at: new Date(NOW.getTime() + 3 * 86_400_000),
  };
}

/** Columns a trip needs once it leaves DRAFT (network spec OP-5). */
export function scheduledTrip(startIso: string, endIso: string): Record<string, unknown> {
  return {
    travel_date: startIso.slice(0, 10),
    first_departure_at: new Date(startIso),
    last_arrival_at: new Date(endIso),
  };
}

export async function sqlState(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    return (error as { code?: string }).code ?? 'no-code';
  }
  return 'ok';
}

export const UNIQUE = '23505';
export const CHECK = '23514';
export const EXCLUSION = '23P01';
