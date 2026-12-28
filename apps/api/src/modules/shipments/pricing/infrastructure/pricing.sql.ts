// Pricing statements (shipments spec §2.1, §8; schema §7.2): the effective band and price sets, the projection of
// the config keys into them (OP-10) and the append-only quotes. `prc_*` rows are never locked (§2.3); concurrent
// projections are serialised by a transaction advisory lock. Time is always a parameter from the injected clock.
import type { PaymentMethod, SizeClass, StopDistanceSource } from '@goparcel/contracts';
import { defineSql } from '../../../../platform/db/index.js';

/** Serialises `shipments.sync-price-config` runs (the two keys usually change together: two events). */
export const lockPriceSync = defineSql<[], { locked: number }>(
  `SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('shipments.sync-price-config'))`,
);

/** The open price set's version and start (all its rows share both), or no row before the first projection. */
export const openPriceSet = defineSql<[], { config_version: string; effective_from: Date }>(
  `SELECT config_version, effective_from FROM app.prc_price_table
    WHERE effective_to IS NULL ORDER BY effective_from DESC LIMIT 1`,
);

export const closeBands = defineSql<[Date]>(
  `UPDATE app.prc_distance_band SET effective_to = $1, updated_at = $1, version = version + 1
    WHERE effective_to IS NULL`,
);

export const closePrices = defineSql<[Date]>(
  `UPDATE app.prc_price_table SET effective_to = $1, updated_at = $1, version = version + 1
    WHERE effective_to IS NULL`,
);

export const insertBand = defineSql<[string, Date, string, number, number | null, Date]>(
  `INSERT INTO app.prc_distance_band (id, created_at, updated_at, code, min_m, max_m, effective_from)
   VALUES ($1::uuid, $2, $2, $3, $4, $5, $6)`,
);

export const insertPrice = defineSql<[string, Date, SizeClass, string, number, Date, string]>(
  `INSERT INTO app.prc_price_table
     (id, created_at, updated_at, size_class, band_id, price_paise, effective_from, config_version)
   VALUES ($1::uuid, $2, $2, $3, $4::uuid, $5, $6, $7)`,
);

/** Bands in force at `$1`, lowest first. */
export const bandsAt = defineSql<[Date], { code: string; min_m: number; max_m: number | null }>(
  `SELECT code, min_m, max_m FROM app.prc_distance_band
    WHERE effective_from <= $1 AND (effective_to IS NULL OR effective_to > $1)
    ORDER BY min_m`,
);

/** Prices in force at `$1`, with their band code and the set's config version. */
export const pricesAt = defineSql<
  [Date],
  { size_class: SizeClass; band: string; price_paise: number; config_version: string }
>(
  `SELECT p.size_class, b.code AS band, p.price_paise, p.config_version
     FROM app.prc_price_table p JOIN app.prc_distance_band b ON b.id = p.band_id
    WHERE p.effective_from <= $1 AND (p.effective_to IS NULL OR p.effective_to > $1)
    ORDER BY p.size_class, b.min_m`,
);

export interface QuoteRow {
  id: string;
  created_at: Date;
  shipment_id: string;
  trip_id: string;
  pickup_stop_id: string;
  delivery_stop_id: string;
  distance_m: number;
  distance_source: StopDistanceSource;
  band_code: string;
  price_paise: number;
  commission_paise: number;
  gst_paise: number;
  earning_paise: number;
  payment_method: PaymentMethod;
  config_version: string;
  valid_until: Date;
}

const QUOTE_COLUMNS = `id::text, created_at, shipment_id::text, trip_id::text, pickup_stop_id::text,
  delivery_stop_id::text, distance_m, distance_source, band_code, price_paise, commission_paise, gst_paise,
  earning_paise, payment_method, config_version, valid_until`;

export const insertQuote = defineSql<
  [
    string,
    Date,
    string,
    string,
    string,
    string,
    number,
    StopDistanceSource,
    string,
    number,
    number,
    number,
    number,
    PaymentMethod,
    string,
    Date,
  ],
  QuoteRow
>(
  `INSERT INTO app.prc_quote (id, created_at, shipment_id, trip_id, pickup_stop_id, delivery_stop_id, distance_m,
     distance_source, band_code, price_paise, commission_paise, gst_paise, earning_paise, payment_method,
     config_version, valid_until)
   VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
   RETURNING ${QUOTE_COLUMNS}`,
);

export const quoteById = defineSql<[string], QuoteRow>(
  `SELECT ${QUOTE_COLUMNS} FROM app.prc_quote WHERE id = $1::uuid`,
);
