// The pure price function and its helpers (Plan P3-07; shipments spec §8.1, §8.2, §8.3; PRICE-001, PRICE-002,
// PRICE-003; arch §8.4): T-PRC-02 band edges, T-PRC-05 cash rounding, T-PRC-06 worked examples and the rounding
// properties (P3-11), the unit parts of T-PRC-07 (minimum earning) and T-PRC-08 (quote TTL), and the projection
// checks of OP-10. Property tests use a seeded generator, so a failure always replays.
import {
  PAYMENT_METHODS,
  SIZE_CLASSES,
  type ConfigValue,
  type StoredConfigKey,
} from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import { loadConfigFile } from '../../scripts/config-apply.mts';
import { isUsable, Pricing } from '../../src/modules/shipments/pricing/application/pricing.js';
import { projectPriceConfig } from '../../src/modules/shipments/pricing/domain/price-config.js';
import {
  bandFor,
  configVersion,
  price,
  type PriceBand,
  type PriceEntry,
  type PriceRules,
  type Priced,
  type PricingConfig,
  roundHalfUp,
} from '../../src/modules/shipments/pricing/domain/price.js';

const configValue = <K extends StoredConfigKey>(key: K): ConfigValue<K> => {
  const entry = loadConfigFile().get(key);
  if (entry === undefined) throw new Error(`${key} is not in config.yaml`);
  return entry.value as ConfigValue<K>;
};

/** The alpha-draft values of config.yaml (P3-02, OP-9), as the handler projects them. */
const alpha = (): PricingConfig => {
  const projected = projectPriceConfig(
    configValue('CFG-DISTANCE-BANDS'),
    configValue('PRICE_TABLE'),
  );
  if ('problems' in projected) throw new Error(projected.problems.join('; '));
  return {
    ...projected,
    rules: {
      commissionBp: configValue('CFG-COMMISSION-PCT'),
      minCommissionPaise: configValue('CFG-MIN-COMMISSION'),
      gstBp: configValue('CFG-GST-RATE'),
      minEarningPaise: configValue('CFG-MIN-TRAVELER-EARNING'),
    },
  };
};

const RULES: PriceRules = {
  commissionBp: 1500,
  minCommissionPaise: 1500,
  gstBp: 1800,
  minEarningPaise: 5000,
};

/** One size, one band per entry: a config whose S price in band `code` is `pricePaise`. */
const flat = (pricePaise: number, rules: PriceRules = RULES): PricingConfig => ({
  bands: [{ code: 'ALL', minM: 0, maxM: null }],
  prices: [{ sizeClass: 'S', band: 'ALL', pricePaise }],
  rules,
});

const priced = (result: ReturnType<typeof price>): Priced => {
  if ('unpriced' in result) throw new Error(`unpriced: ${result.unpriced}`);
  return result;
};

/** mulberry32: a small seeded generator. */
function generator(seed: number): (min: number, max: number) => number {
  let a = seed;
  return (min, max) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const unit = ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    return min + Math.floor(unit * (max - min + 1));
  };
}

describe('price function (P3-07)', () => {
  it('roundHalfUp works on integers only and rounds ties up', () => {
    expect(roundHalfUp(15, 10)).toBe(2);
    expect(roundHalfUp(14, 10)).toBe(1);
    expect(roundHalfUp(25, 10)).toBe(3);
    expect(roundHalfUp(0, 7)).toBe(0);
    expect(() => roundHalfUp(1.5, 10)).toThrow(RangeError);
    expect(() => roundHalfUp(-1, 10)).toThrow(RangeError);
    expect(() => roundHalfUp(1, 0)).toThrow(RangeError);
  });

  it('T-PRC-02: band edges — min_m inclusive, max_m exclusive, the last band open; out of bands → OUT_OF_BANDS; no table entry → NO_PRICE', () => {
    const cfg = alpha();
    const band = (m: number) => priced(price('S', m, 'ONLINE', cfg)).band;
    expect(band(0)).toBe('D0_100');
    expect(band(99_999)).toBe('D0_100');
    expect(band(100_000)).toBe('D100_250');
    expect(band(249_999)).toBe('D100_250');
    expect(band(250_000)).toBe('D250_500');
    expect(band(499_999)).toBe('D250_500');
    expect(band(500_000)).toBe('D500_PLUS');
    expect(band(5_000_000)).toBe('D500_PLUS');
    expect(priced(price('M', 100_000, 'ONLINE', cfg)).P).toBe(19_900);

    const gapped: PriceBand[] = [
      { code: 'NEAR', minM: 10_000, maxM: 50_000 },
      { code: 'FAR', minM: 50_000, maxM: 80_000 },
    ];
    const prices: PriceEntry[] = [{ sizeClass: 'S', band: 'NEAR', pricePaise: 5000 }];
    const cfg2: PricingConfig = { bands: gapped, prices, rules: RULES };
    expect(price('S', 9_999, 'ONLINE', cfg2)).toEqual({ unpriced: 'OUT_OF_BANDS' });
    expect(price('S', 80_000, 'ONLINE', cfg2)).toEqual({ unpriced: 'OUT_OF_BANDS' });
    expect(price('S', 60_000, 'ONLINE', cfg2)).toEqual({ unpriced: 'NO_PRICE' });
    expect(price('M', 20_000, 'ONLINE', cfg2)).toEqual({ unpriced: 'NO_PRICE' });
    expect(bandFor(gapped, 10_000)?.code).toBe('NEAR');
    expect(bandFor(gapped, 50_000)?.code).toBe('FAR');
  });

  it('T-PRC-05: P = 12,345 paise — ONLINE stays 12,345; CASH_PICKUP and COD round up to 13,000; a multiple of ₹10 stays', () => {
    expect(priced(price('S', 1, 'ONLINE', flat(12_345))).P).toBe(12_345);
    expect(priced(price('S', 1, 'CASH_PICKUP', flat(12_345))).P).toBe(13_000);
    expect(priced(price('S', 1, 'COD', flat(12_345))).P).toBe(13_000);
    for (const method of PAYMENT_METHODS) {
      expect(priced(price('S', 1, method, flat(13_000))).P).toBe(13_000);
    }
    expect(priced(price('S', 1, 'COD', flat(12_001))).P).toBe(13_000);
  });

  it('T-PRC-05: property (P3-11 rounding) — a cash price is the least multiple of ₹10 that is ≥ P; ONLINE keeps P', () => {
    const rand = generator(20_261_229);
    for (let run = 0; run < 3_000; run += 1) {
      const P = rand(1, 2_000_000);
      expect(priced(price('S', 1, 'ONLINE', flat(P))).P).toBe(P);
      for (const method of ['CASH_PICKUP', 'COD'] as const) {
        const cash = priced(price('S', 1, method, flat(P))).P;
        expect(cash % 1_000, `${method} ${String(P)}`).toBe(0);
        expect(cash).toBeGreaterThanOrEqual(P);
        expect(cash - P).toBeLessThan(1_000);
      }
    }
  });

  it('T-PRC-02: property (P3-11 distance) — the band found contains the distance, no band contains an out-of-bands distance, and a longer distance never gets an earlier band', () => {
    const rand = generator(1_214);
    for (let run = 0; run < 500; run += 1) {
      // 1 … 6 ascending bands with optional gaps; the last one open or closed.
      const bands: PriceBand[] = [];
      let start = rand(0, 1) === 0 ? 0 : rand(1, 50_000);
      const count = rand(1, 6);
      for (let i = 0; i < count; i += 1) {
        const end = start + rand(1, 300_000);
        const last = i === count - 1;
        bands.push({
          code: `B${String(i)}`,
          minM: start,
          maxM: last && rand(0, 1) === 0 ? null : end,
        });
        start = end + (rand(0, 2) === 0 ? rand(1, 20_000) : 0);
      }
      const cfg: PricingConfig = {
        bands,
        prices: bands.map((b, i) => ({ sizeClass: 'S', band: b.code, pricePaise: 10_000 + i })),
        rules: RULES,
      };
      let previous = -1;
      let distance = 0;
      for (let step = 0; step < 40; step += 1) {
        distance += rand(0, 60_000);
        const containing = bands.filter(
          (b) => b.minM <= distance && (b.maxM === null || distance < b.maxM),
        );
        expect(containing.length).toBeLessThanOrEqual(1);
        const result = price('S', distance, 'ONLINE', cfg);
        const band = containing[0];
        if (band === undefined) {
          expect(result).toEqual({ unpriced: 'OUT_OF_BANDS' });
          expect(bandFor(bands, distance)).toBeUndefined();
        } else {
          expect(priced(result).band).toBe(band.code);
          const index = bands.indexOf(band);
          expect(index).toBeGreaterThanOrEqual(previous);
          previous = index;
        }
      }
    }
  });

  it('T-PRC-06: worked examples — commission, GST on the commission, earning; the minimum-commission branch and half-up ties', () => {
    const at = (P: number) => priced(price('S', 1, 'ONLINE', flat(P)));
    // Minimum commission: 15 % of ₹99 is ₹14.85 < ₹15.
    expect(at(9_900)).toEqual({
      band: 'ALL',
      P: 9_900,
      C: 1_500,
      G: 270,
      E: 8_130,
      meetsMinEarning: true,
    });
    // 15 % of ₹149 = 2,235; GST 402.3 → 402.
    expect(at(14_900)).toMatchObject({ C: 2_235, G: 402, E: 12_263 });
    // Commission tie: 12,350 × 15 % = 1,852.5 → 1,853; GST 333.54 → 334.
    expect(at(12_350)).toMatchObject({ C: 1_853, G: 334, E: 10_163 });
    // GST tie: 13,500 × 15 % = 2,025; 2,025 × 18 % = 364.5 → 365.
    expect(at(13_500)).toMatchObject({ C: 2_025, G: 365, E: 11_110 });
    // Cash: ₹123.45 → ₹130 before the split.
    expect(priced(price('S', 1, 'COD', flat(12_345)))).toMatchObject({
      P: 13_000,
      C: 1_950,
      G: 351,
      E: 10_699,
    });
  });

  it('T-PRC-06: property (P3-11 rounding) — C + G + E = P, C ≥ CFG-MIN-COMMISSION, all ≥ 0 when meetsMinEarning, C and G monotone in P', () => {
    const rand = generator(20_261_228);
    for (let run = 0; run < 2_000; run += 1) {
      const rules: PriceRules = {
        commissionBp: rand(0, 5_000),
        minCommissionPaise: rand(0, 5_000),
        gstBp: rand(0, 2_800),
        minEarningPaise: rand(0, 10_000),
      };
      const P = rand(1, 2_000_000);
      const method = PAYMENT_METHODS[rand(0, 2)] ?? 'ONLINE';
      const a = priced(price('S', 1, method, flat(P, rules)));
      expect(a.C + a.G + a.E).toBe(a.P);
      expect(a.C).toBeGreaterThanOrEqual(rules.minCommissionPaise);
      expect(a.G).toBeGreaterThanOrEqual(0);
      expect(a.meetsMinEarning).toBe(a.E >= rules.minEarningPaise);
      if (a.meetsMinEarning) {
        for (const part of [a.P, a.C, a.G, a.E]) expect(part).toBeGreaterThanOrEqual(0);
      }
      for (const step of [1, 100]) {
        const b = priced(price('S', 1, 'ONLINE', flat(a.P + step, rules)));
        const base = priced(price('S', 1, 'ONLINE', flat(a.P, rules)));
        expect(b.C).toBeGreaterThanOrEqual(base.C);
        expect(b.G).toBeGreaterThanOrEqual(base.G);
        if (step === 100) expect(b.E).toBeGreaterThanOrEqual(base.E);
      }
    }
  });

  it('T-PRC-06 / OP-9: property — with the alpha values every size, distance and method leaves the traveler at least CFG-MIN-TRAVELER-EARNING after cash rounding', () => {
    const cfg = alpha();
    const rand = generator(9);
    for (let run = 0; run < 3_000; run += 1) {
      const size = SIZE_CLASSES[rand(0, SIZE_CLASSES.length - 1)] ?? 'S';
      const method = PAYMENT_METHODS[rand(0, PAYMENT_METHODS.length - 1)] ?? 'ONLINE';
      const result = priced(price(size, rand(1, 3_000_000), method, cfg));
      expect(result.meetsMinEarning, `${size} ${method} ${String(result.P)}`).toBe(true);
      expect(result.E).toBeGreaterThanOrEqual(cfg.rules.minEarningPaise);
      expect(result.C + result.G + result.E).toBe(result.P);
    }
  });

  it('T-PRC-07 (unit): earning below CFG-MIN-TRAVELER-EARNING → meetsMinEarning false → the leg is not offered (BELOW_MIN_EARNING)', () => {
    const rules = { ...RULES, minEarningPaise: 8_131 };
    expect(priced(price('S', 1, 'ONLINE', flat(9_900, rules)))).toMatchObject({
      E: 8_130,
      meetsMinEarning: false,
    });
    expect(
      priced(price('S', 1, 'ONLINE', flat(9_900, { ...rules, minEarningPaise: 8_130 }))),
    ).toMatchObject({
      meetsMinEarning: true,
    });
    // A minimum commission above the price: negative earning, never offered.
    expect(priced(price('S', 1, 'ONLINE', flat(1_000, rules)))).toMatchObject({
      C: 1_500,
      E: -770,
      meetsMinEarning: false,
    });
    const pricing = new Pricing(
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
    );
    const snapshot = { cfg: flat(9_900, rules), configVersion: 'v' };
    const leg = { sizeClass: 'S', distanceM: 1, paymentMethod: 'ONLINE' } as const;
    expect(pricing.priceLeg(snapshot, leg)).toEqual({
      available: false,
      reason: 'BELOW_MIN_EARNING',
    });
    expect(pricing.priceLeg(null, leg)).toEqual({ available: false, reason: 'NOT_PRICED' });
    expect(pricing.priceLeg({ ...snapshot, cfg: flat(9_900) }, leg)).toEqual({
      available: true,
      band: 'ALL',
      pricePaise: 9_900,
      commissionPaise: 1_500,
      gstPaise: 270,
      earningPaise: 8_130,
      configVersion: 'v',
    });
  });

  it('T-PRC-08 (unit): isUsable is true until valid_until and false from it on', () => {
    const validUntil = new Date('2026-12-28T10:30:00Z');
    expect(isUsable({ validUntil }, new Date('2026-12-28T10:29:59.999Z'))).toBe(true);
    expect(isUsable({ validUntil }, validUntil)).toBe(false);
    expect(isUsable({ validUntil }, new Date('2026-12-28T11:00:00Z'))).toBe(false);
  });

  it('§8.5: config_version is KEY@version joined by semicolons, in the given order', () => {
    expect(
      configVersion([
        { key: 'PRICE_TABLE', version: 3 },
        { key: 'CFG-DISTANCE-BANDS', version: 1 },
      ]),
    ).toBe('PRICE_TABLE@3;CFG-DISTANCE-BANDS@1');
  });

  it('OP-10: the projection refuses a price for an unknown band and duplicate entries, naming codes only', () => {
    const bands = configValue('CFG-DISTANCE-BANDS');
    const table = configValue('PRICE_TABLE');
    const unknown = projectPriceConfig(bands, [
      ...table,
      { sizeClass: 'S', band: 'D9_X', pricePaise: 123_456 },
    ]);
    expect(unknown).toEqual({
      problems: ['PRICE_TABLE: S×D9_X names a band that CFG-DISTANCE-BANDS does not have'],
    });
    const twice = projectPriceConfig(bands, [
      ...table,
      { sizeClass: 'S' as const, band: 'D0_100', pricePaise: 777 },
    ]);
    expect('problems' in twice && twice.problems.join()).toMatch(/S×D0_100 appears twice/);
    expect(JSON.stringify(twice)).not.toContain('777');
    const ok = projectPriceConfig(bands, table);
    expect('bands' in ok && ok.bands.at(-1)).toEqual({
      code: 'D500_PLUS',
      minM: 500_000,
      maxM: null,
    });
  });
});
