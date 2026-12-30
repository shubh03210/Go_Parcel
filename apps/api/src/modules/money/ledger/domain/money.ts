// The in-house `Money` helper (TRD §3 "Money", TD-06; money spec §0): amounts are integer paise held as safe
// integers, never floating point, and no money library. Percentages round half up (arch §8.5.4, TRD); allocation
// proportions round down to the paisa (arch §8.5.4 allocation rule). Products are computed in BigInt so that
// `amount × rate` never loses precision, whatever the amount.

/** Basis points in 100 % (rates are stored in basis points, as `CFG-*-PCT`). */
export const BASIS_POINTS = 10_000;

export class MoneyError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

function paise(value: number, what = 'amount'): bigint {
  if (!Number.isSafeInteger(value))
    throw new MoneyError(`${what} must be integer paise, got ${String(value)}`);
  return BigInt(value);
}

function toNumber(value: bigint): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n))
    throw new MoneyError(`result ${value.toString()} is outside safe integer paise`);
  return n;
}

export const Money = {
  /** Throws unless `value` is an integer number of paise (any sign). */
  assert(value: number, what = 'amount'): number {
    paise(value, what);
    return value;
  },

  /** Throws unless `value` is integer paise > 0. */
  assertPositive(value: number, what = 'amount'): number {
    if (paise(value, what) <= 0n)
      throw new MoneyError(`${what} must be > 0 paise, got ${String(value)}`);
    return value;
  },

  /** Throws unless `value` is integer paise ≥ 0. */
  assertNonNegative(value: number, what = 'amount'): number {
    if (paise(value, what) < 0n)
      throw new MoneyError(`${what} must be ≥ 0 paise, got ${String(value)}`);
    return value;
  },

  add(...values: readonly number[]): number {
    return toNumber(values.reduce((sum, v) => sum + paise(v), 0n));
  },

  subtract(a: number, b: number): number {
    return toNumber(paise(a) - paise(b));
  },

  negate(a: number): number {
    return toNumber(-paise(a));
  },

  min(a: number, b: number): number {
    return paise(a) <= paise(b) ? a : b;
  },

  /** `amount × bp / 10 000`, rounded half up; for amount ≥ 0 and bp ≥ 0. */
  percentHalfUp(amount: number, bp: number): number {
    const a = paise(amount);
    if (a < 0n) throw new MoneyError('percentHalfUp needs an amount ≥ 0');
    if (!Number.isSafeInteger(bp) || bp < 0)
      throw new MoneyError('percentHalfUp needs basis points ≥ 0');
    const scale = BigInt(BASIS_POINTS);
    return toNumber((a * BigInt(bp) * 2n + scale) / (scale * 2n));
  },

  /**
   * `amount × part / whole`, rounded **down** to the paisa (allocation proportions, arch §8.5.4): the share of a
   * contingent credit funded when `part` of its `whole` dues item is paid. `part = whole` gives `amount` exactly
   * (the remainder lands on full payment).
   */
  proportionDown(amount: number, part: number, whole: number): number {
    const a = paise(amount);
    const p = paise(part, 'part');
    const w = paise(whole, 'whole');
    if (a < 0n || p < 0n || w <= 0n || p > w) {
      throw new MoneyError('proportionDown needs amount ≥ 0 and 0 ≤ part ≤ whole, whole > 0');
    }
    return toNumber((a * p) / w);
  },
} as const;
