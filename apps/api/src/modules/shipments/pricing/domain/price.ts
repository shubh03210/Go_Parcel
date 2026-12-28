// The pure price function (shipments spec §8.1; PRICE-001, PRICE-002; arch §8.4). Integer paise only, no floating
// point: rates are basis points and every division rounds half up on integers.
//   band = the band with min_m ≤ distance < max_m (max_m null = open-ended)           → else OUT_OF_BANDS
//   P    = price table (size class × band); cash methods round up to ₹10             → else NO_PRICE
//   C    = max(roundHalfUp(P × CFG-COMMISSION-PCT / 10000), CFG-MIN-COMMISSION)
//   G    = roundHalfUp(C × CFG-GST-RATE / 10000)
//   E    = P − C − G  (so P = C + G + E exactly);  meetsMinEarning = E ≥ CFG-MIN-TRAVELER-EARNING
import {
  CASH_PAYMENT_METHODS,
  CASH_ROUNDING_PAISE,
  type PaymentMethod,
  type SizeClass,
  type UnpricedReason,
} from '@goparcel/contracts';

/** One distance band of the effective set (`prc_distance_band`). */
export interface PriceBand {
  readonly code: string;
  readonly minM: number;
  /** Exclusive upper bound; `null` = open-ended (the last band). */
  readonly maxM: number | null;
}

/** One price of the effective set (`prc_price_table`), by band code. */
export interface PriceEntry {
  readonly sizeClass: SizeClass;
  readonly band: string;
  readonly pricePaise: number;
}

/** The four rule values, from one `config.snapshot`. */
export interface PriceRules {
  /** `CFG-COMMISSION-PCT`, basis points. */
  readonly commissionBp: number;
  /** `CFG-MIN-COMMISSION`, paise. */
  readonly minCommissionPaise: number;
  /** `CFG-GST-RATE`, basis points (on the commission). */
  readonly gstBp: number;
  /** `CFG-MIN-TRAVELER-EARNING`, paise. */
  readonly minEarningPaise: number;
}

/** Everything one price needs, taken once per call (§8.1). */
export interface PricingConfig {
  readonly bands: readonly PriceBand[];
  readonly prices: readonly PriceEntry[];
  readonly rules: PriceRules;
}

export interface Priced {
  readonly band: string;
  /** Price the sender pays. */
  readonly P: number;
  /** Platform commission. */
  readonly C: number;
  /** GST on the commission. */
  readonly G: number;
  /** Traveler earning. */
  readonly E: number;
  readonly meetsMinEarning: boolean;
}

export type PriceResult = Priced | { readonly unpriced: UnpricedReason };

const BASIS_POINTS = 10_000;

/** `numerator / denominator` rounded half up, for non-negative safe integers and a positive denominator. */
export function roundHalfUp(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || numerator < 0) {
    throw new RangeError('roundHalfUp needs a non-negative safe integer');
  }
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new RangeError('roundHalfUp needs a positive safe integer denominator');
  }
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

/** `amount` rounded up to a multiple of `step` (integers). */
export function roundUpTo(amount: number, step: number): number {
  return Math.ceil(amount / step) * step;
}

/** The band containing `distanceM` (`min_m` inclusive, `max_m` exclusive), or undefined. */
export function bandFor(bands: readonly PriceBand[], distanceM: number): PriceBand | undefined {
  return bands.find((b) => distanceM >= b.minM && (b.maxM === null || distanceM < b.maxM));
}

export function isCashMethod(method: PaymentMethod): boolean {
  return (CASH_PAYMENT_METHODS as readonly PaymentMethod[]).includes(method);
}

/** Commission, GST and earning of a price `P` (steps 3–6). */
export function split(P: number, rules: PriceRules): Omit<Priced, 'band'> {
  const C = Math.max(roundHalfUp(P * rules.commissionBp, BASIS_POINTS), rules.minCommissionPaise);
  const G = roundHalfUp(C * rules.gstBp, BASIS_POINTS);
  const E = P - C - G;
  return { P, C, G, E, meetsMinEarning: E >= rules.minEarningPaise };
}

/** `price(sizeClass, distanceM, paymentMethod, cfg)` (§8.1). */
export function price(
  sizeClass: SizeClass,
  distanceM: number,
  paymentMethod: PaymentMethod,
  cfg: PricingConfig,
): PriceResult {
  const band = bandFor(cfg.bands, distanceM);
  if (band === undefined) return { unpriced: 'OUT_OF_BANDS' };
  const entry = cfg.prices.find((p) => p.sizeClass === sizeClass && p.band === band.code);
  if (entry === undefined) return { unpriced: 'NO_PRICE' };
  const P = isCashMethod(paymentMethod)
    ? roundUpTo(entry.pricePaise, CASH_ROUNDING_PAISE)
    : entry.pricePaise;
  return { band: band.code, ...split(P, cfg.rules) };
}

/** `KEY@version;…` in the given key order (`prc_price_table.config_version`, `prc_quote.config_version`; §8.5). */
export function configVersion(
  entries: readonly { readonly key: string; readonly version: number }[],
): string {
  return entries.map((e) => `${e.key}@${String(e.version)}`).join(';');
}
