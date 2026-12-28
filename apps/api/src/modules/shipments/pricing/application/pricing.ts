// Pricing use cases (shipments spec §8.3, §8.5, §14; PRICE-001 … PRICE-003; arch §8.4; Plan P3-07):
//   snapshot()       — the effective band and price set (tables, OP-10) and the four rule keys, taken once;
//   priceLegs()      — `pricing.priceForMatch`: the same calculation as a quote, nothing written (marketplace P4);
//   createQuote()    — `pricing.createQuote` on the caller's transaction: route distance from the trip's stops,
//                      never the city pair (PRICE-001), one append-only `prc_quote` row;
//   getQuote(), isUsable() — PRICE-003: the TTL limits only creating a request or offer (PD-15).
import {
  type PaymentMethod,
  PRICE_RULE_CONFIG_KEYS,
  type QuoteUnavailableReason,
  type SizeClass,
  type StopDistanceSource,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config, ConfigNotSetError } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { NetworkTrips } from '../../../network/contracts/index.js';
import { ShipmentRecords } from '../../shipments/application/shipment-records.js';
import { isUuid } from '../../shipments/domain/shipment-rules.js';
import { configVersion, price, type PricingConfig } from '../domain/price.js';
import {
  bandsAt,
  insertQuote,
  pricesAt,
  quoteById,
  type QuoteRow,
} from '../infrastructure/pricing.sql.js';

const MINUTE_MS = 60_000;

/** The pricing inputs in force now, with the composite `config_version` of §8.5. */
export interface PricingSnapshot {
  readonly cfg: PricingConfig;
  /** `PRICE_TABLE@<v>;CFG-DISTANCE-BANDS@<v>;CFG-COMMISSION-PCT@<v>;…` (OP-12). */
  readonly configVersion: string;
}

export interface Leg {
  readonly sizeClass: SizeClass;
  readonly distanceM: number;
  readonly paymentMethod: PaymentMethod;
}

/** The price of one leg, or why there is none (`NOT_PRICED` while the pricing config has no value, OP-9). */
export type LegPrice =
  | {
      readonly available: true;
      readonly band: string;
      readonly pricePaise: number;
      readonly commissionPaise: number;
      readonly gstPaise: number;
      readonly earningPaise: number;
      readonly configVersion: string;
    }
  | { readonly available: false; readonly reason: QuoteUnavailableReason };

export interface QuoteInput {
  readonly shipmentId: string;
  readonly tripId: string;
  readonly pickupStopId: string;
  readonly deliveryStopId: string;
  readonly paymentMethod: PaymentMethod;
}

/** A `prc_quote` row (§8.3). */
export interface Quote {
  readonly id: string;
  readonly shipmentId: string;
  readonly tripId: string;
  readonly pickupStopId: string;
  readonly deliveryStopId: string;
  readonly distanceM: number;
  readonly distanceSource: StopDistanceSource;
  readonly band: string;
  readonly pricePaise: number;
  readonly commissionPaise: number;
  readonly gstPaise: number;
  readonly earningPaise: number;
  readonly paymentMethod: PaymentMethod;
  readonly configVersion: string;
  readonly validUntil: Date;
  readonly createdAt: Date;
}

const toQuote = (row: QuoteRow): Quote => ({
  id: row.id,
  shipmentId: row.shipment_id,
  tripId: row.trip_id,
  pickupStopId: row.pickup_stop_id,
  deliveryStopId: row.delivery_stop_id,
  distanceM: row.distance_m,
  distanceSource: row.distance_source,
  band: row.band_code,
  pricePaise: row.price_paise,
  commissionPaise: row.commission_paise,
  gstPaise: row.gst_paise,
  earningPaise: row.earning_paise,
  paymentMethod: row.payment_method,
  configVersion: row.config_version,
  validUntil: row.valid_until,
  createdAt: row.created_at,
});

const invalid = (path: string, code: string): DomainError =>
  new DomainError('VALIDATION_FAILED', { errors: [{ path, code }] });

/** `pricing.isUsable` (PRICE-003, PD-15): only for creating a request or offer; accept never re-prices. */
export function isUsable(quote: Pick<Quote, 'validUntil'>, now: Date): boolean {
  return now.getTime() < quote.validUntil.getTime();
}

@Injectable()
export class Pricing {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly records: ShipmentRecords,
    private readonly trips: NetworkTrips,
  ) {}

  /** The effective set and rules, or `null` while any of them has no value (alpha before the values, OP-9). */
  async snapshot(): Promise<PricingSnapshot | null> {
    const now = this.clock.now();
    const bands = await this.db.query(bandsAt, now);
    const prices = await this.db.query(pricesAt, now);
    const tableVersion = prices[0]?.config_version;
    if (bands.length === 0 || tableVersion === undefined) return null;
    const rules = await this.config.snapshot(PRICE_RULE_CONFIG_KEYS).catch((error: unknown) => {
      if (error instanceof ConfigNotSetError) return null;
      throw error;
    });
    if (rules === null) return null;
    const value = (key: (typeof PRICE_RULE_CONFIG_KEYS)[number]): number =>
      rules.find((r) => r.key === key)?.value as number;
    return {
      cfg: {
        bands: bands.map((b) => ({ code: b.code, minM: b.min_m, maxM: b.max_m })),
        prices: prices.map((p) => ({
          sizeClass: p.size_class,
          band: p.band,
          pricePaise: p.price_paise,
        })),
        rules: {
          commissionBp: value('CFG-COMMISSION-PCT'),
          minCommissionPaise: value('CFG-MIN-COMMISSION'),
          gstBp: value('CFG-GST-RATE'),
          minEarningPaise: value('CFG-MIN-TRAVELER-EARNING'),
        },
      },
      configVersion: `${tableVersion};${configVersion(rules)}`,
    };
  }

  /** One leg on a snapshot; `BELOW_MIN_EARNING` is "not offered at that price" (PRICE-002). */
  priceLeg(snapshot: PricingSnapshot | null, leg: Leg): LegPrice {
    if (snapshot === null) return { available: false, reason: 'NOT_PRICED' };
    const result = price(leg.sizeClass, leg.distanceM, leg.paymentMethod, snapshot.cfg);
    if ('unpriced' in result) return { available: false, reason: result.unpriced };
    if (!result.meetsMinEarning) return { available: false, reason: 'BELOW_MIN_EARNING' };
    return {
      available: true,
      band: result.band,
      pricePaise: result.P,
      commissionPaise: result.C,
      gstPaise: result.G,
      earningPaise: result.E,
      configVersion: snapshot.configVersion,
    };
  }

  /** `pricing.priceForMatch` (§8.3): one snapshot for every leg; nothing is written. */
  async priceLegs(legs: readonly Leg[]): Promise<LegPrice[]> {
    const snapshot = await this.snapshot();
    return legs.map((leg) => this.priceLeg(snapshot, leg));
  }

  /** `pricing.createQuote` (§8.3) on the caller's transaction. */
  async createQuote(input: QuoteInput): Promise<Quote> {
    return this.db.tx(async () => {
      const shipment = await this.records.row(input.shipmentId);
      if (shipment.size_class === null) throw invalid('shipmentId', 'size_required');
      const facts = await this.trips.getFacts(input.tripId);
      const pickup = facts.stops.find((s) => s.id === input.pickupStopId);
      const delivery = facts.stops.find((s) => s.id === input.deliveryStopId);
      if (pickup === undefined) throw invalid('pickupStopId', 'not_on_trip');
      if (delivery === undefined) throw invalid('deliveryStopId', 'not_on_trip');
      if (pickup.seq >= delivery.seq) throw invalid('deliveryStopId', 'not_after_pickup');
      if (pickup.cumDistanceM === null) throw invalid('pickupStopId', 'no_distance');
      if (delivery.cumDistanceM === null || delivery.distanceSource === null) {
        throw invalid('deliveryStopId', 'no_distance');
      }
      // arch §8.2: the route distance between the two stops; OP-12: a fallback on either stop marks the pair.
      const distanceM = delivery.cumDistanceM - pickup.cumDistanceM;
      if (distanceM <= 0) throw invalid('deliveryStopId', 'no_distance');
      const distanceSource: StopDistanceSource =
        pickup.distanceSource === 'CITY_PAIR_FALLBACK' ||
        delivery.distanceSource === 'CITY_PAIR_FALLBACK'
          ? 'CITY_PAIR_FALLBACK'
          : delivery.distanceSource;

      const leg = this.priceLeg(await this.snapshot(), {
        sizeClass: shipment.size_class,
        distanceM,
        paymentMethod: input.paymentMethod,
      });
      if (!leg.available) {
        this.metrics.emit('pricing.unpriced_total', 1, 'Count', { reason: leg.reason });
        throw new DomainError('QUOTE_UNAVAILABLE', { reason: leg.reason });
      }
      const now = this.clock.now();
      const ttlMinutes = await this.config.get('CFG-QUOTE-TTL');
      const [row] = await this.db.query(
        insertQuote,
        uuidv7(),
        now,
        input.shipmentId,
        input.tripId,
        input.pickupStopId,
        input.deliveryStopId,
        distanceM,
        distanceSource,
        leg.band,
        leg.pricePaise,
        leg.commissionPaise,
        leg.gstPaise,
        leg.earningPaise,
        input.paymentMethod,
        leg.configVersion,
        new Date(now.getTime() + ttlMinutes * MINUTE_MS),
      );
      if (row === undefined) throw new Error('prc_quote insert returned no row');
      this.metrics.emit('pricing.quote_created_total', 1, 'Count', { source: distanceSource });
      return toQuote(row);
    });
  }

  /** `pricing.getQuote` (§8.3): `NOT_FOUND` when absent. */
  async getQuote(quoteId: string): Promise<Quote> {
    const [row] = isUuid(quoteId) ? await this.db.query(quoteById, quoteId) : [];
    if (row === undefined) throw new DomainError('NOT_FOUND');
    return toQuote(row);
  }
}
