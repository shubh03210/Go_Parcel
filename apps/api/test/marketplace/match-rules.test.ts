// Pure matching rules (marketplace spec §4; P4-02): arrival and departure (rules 3–4, OP-16), the custody-cap tier
// (rule 9, OP-1), the short-halt flag (PD-24), ranking (MATCH-002, PD-50), result keys (OP-18), the declared-value
// band (OP-12) and the list cursor. The HTTP behaviour is in matching.test.ts.
import {
  DECLARED_VALUE_BANDS,
  declaredValueBand,
  PAYMENT_METHOD_SWITCH,
  PAYMENT_METHODS,
  SWITCH_KEYS,
  TRAVEL_MODE_SWITCH,
  TRAVEL_MODES,
} from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import {
  arrivalAt,
  custodyCap,
  decodeCursor,
  departureAt,
  earliestDeparture,
  encodeCursor,
  isShortHalt,
  MATCH_ORDER,
  OPEN_PARCEL_ORDER,
  parseResultKey,
  type RankFacts,
  resultKeyOf,
  withinCustodyCap,
} from '../../src/modules/marketplace/matching/domain/match-rules.js';

const T = (h: number): Date => new Date(Date.UTC(2026, 11, 30, h));
const ALPHA_TIERS = [
  { minCompletedDeliveries: 0, capPaise: 500_000 },
  { minCompletedDeliveries: 5, capPaise: 1_000_000 },
  { minCompletedDeliveries: 20, capPaise: 2_000_000 },
];

describe('match rules (P4-02)', () => {
  it('T-MTC-02 (unit): arrival = latest estimate else schedule; departure = earlier of schedule and estimate; online adds the pay window (OP-16)', () => {
    const none = { schedArrival: null, schedDeparture: null, estArrival: null, estDeparture: null };
    expect(arrivalAt({ ...none, schedArrival: T(10) })).toEqual(T(10));
    expect(arrivalAt({ ...none, schedArrival: T(10), estArrival: T(12) })).toEqual(T(12));
    expect(arrivalAt({ ...none, schedArrival: T(10), estArrival: T(9) })).toEqual(T(9));
    expect(departureAt({ ...none, schedDeparture: T(10), estDeparture: T(12) })).toEqual(T(10));
    expect(departureAt({ ...none, schedDeparture: T(10), estDeparture: T(8) })).toEqual(T(8));
    expect(departureAt({ ...none, estDeparture: T(8) })).toEqual(T(8));
    expect(departureAt(none)).toBeNull();
    expect(earliestDeparture(T(0), false, 2, 15)).toEqual(T(2));
    expect(earliestDeparture(T(0), true, 2, 15)).toEqual(new Date(T(2).getTime() + 15 * 60_000));
  });

  it('T-MTC-06 (unit): the cap is the last tier the completed deliveries reach; exposure + declared value must fit; no tiers fail closed', () => {
    expect(custodyCap(ALPHA_TIERS, 0)).toBe(500_000);
    expect(custodyCap(ALPHA_TIERS, 4)).toBe(500_000);
    expect(custodyCap(ALPHA_TIERS, 5)).toBe(1_000_000);
    expect(custodyCap(ALPHA_TIERS, 19)).toBe(1_000_000);
    expect(custodyCap(ALPHA_TIERS, 20)).toBe(2_000_000);
    expect(custodyCap([...ALPHA_TIERS].reverse(), 7)).toBe(1_000_000);
    expect(custodyCap([], 50)).toBe(0);
    expect(withinCustodyCap(400_000, 100_000, 500_000)).toBe(true);
    expect(withinCustodyCap(400_001, 100_000, 500_000)).toBe(false);
  });

  it('T-MTC-09 (unit): short halt below the warning at either stop; an unknown halt is not short', () => {
    expect(isShortHalt(2, 10, 5)).toBe(true);
    expect(isShortHalt(10, 4, 5)).toBe(true);
    expect(isShortHalt(5, 5, 5)).toBe(false);
    expect(isShortHalt(null, null, 5)).toBe(false);
  });

  it('T-MTC-13 (unit): arrival → reliability → rating (unrated last) → published → key; rating and price sorts; exact averages', () => {
    const base: RankFacts = {
      arrival: T(10),
      marks: 0,
      ratingCount: 0,
      ratingSum: 0,
      pricePaise: 14_900,
      publishedAt: T(0),
      resultKey: 'k',
    };
    const r = (key: string, over: Partial<RankFacts>): RankFacts => ({
      ...base,
      resultKey: key,
      ...over,
    });
    const list = [
      r('late', { arrival: T(11), ratingCount: 1, ratingSum: 4, pricePaise: 9_900 }),
      r('marked', { marks: 1, ratingCount: 1, ratingSum: 5 }),
      r('unrated-new', { publishedAt: T(2) }),
      r('unrated-old', { publishedAt: T(1) }),
      r('three', { ratingCount: 1, ratingSum: 3 }),
      // 9/2 = 4.5 beats 4.4 (22/5); both round to 4.5 / 4.4, compared exactly.
      r('avg-4.5', { ratingCount: 2, ratingSum: 9 }),
      r('avg-4.4', { ratingCount: 5, ratingSum: 22 }),
      r('unpublished', { publishedAt: null }),
    ];
    const keys = (sort: keyof typeof MATCH_ORDER) =>
      [...list].sort(MATCH_ORDER[sort]).map((x) => x.resultKey);
    expect(keys('arrival')).toEqual([
      'avg-4.5',
      'avg-4.4',
      'three',
      'unrated-old',
      'unrated-new',
      'unpublished',
      'marked',
      'late',
    ]);
    expect(keys('rating')).toEqual([
      'marked',
      'avg-4.5',
      'avg-4.4',
      'late',
      'three',
      'unrated-old',
      'unrated-new',
      'unpublished',
    ]);
    expect(keys('price')[0]).toBe('late');
    // Ties broken by the key, whatever the input order.
    const a = r('a', {});
    const b = r('b', {});
    expect([b, a].sort(MATCH_ORDER.arrival).map((x) => x.resultKey)).toEqual(['a', 'b']);
    expect([b, a].sort(OPEN_PARCEL_ORDER).map((x) => x.resultKey)).toEqual(['a', 'b']);
  });

  it('T-MTC-15 (unit): declared-value bands (OP-12) and the switch of each payment method and mode', () => {
    expect(declaredValueBand(100)).toBe('UP_TO_1000');
    expect(declaredValueBand(100_000)).toBe('UP_TO_1000');
    expect(declaredValueBand(100_001)).toBe('UP_TO_2500');
    expect(declaredValueBand(250_000)).toBe('UP_TO_2500');
    expect(declaredValueBand(250_001)).toBe('UP_TO_5000');
    expect(declaredValueBand(500_000)).toBe('UP_TO_5000');
    expect(DECLARED_VALUE_BANDS.at(-1)?.maxPaise).toBe(500_000);
    for (const method of PAYMENT_METHODS) {
      expect(SWITCH_KEYS).toContain(PAYMENT_METHOD_SWITCH[method]);
    }
    for (const mode of TRAVEL_MODES) expect(SWITCH_KEYS).toContain(TRAVEL_MODE_SWITCH[mode]);
  });

  it('T-MTC-11 (unit): result keys (OP-18) and cursors are opaque, bound to their sort, and refuse tampering', () => {
    const [t, a, b] = [
      '0193b0a0-0000-7000-8000-000000000001',
      '0193b0a0-0000-7000-8000-000000000002',
      '0193b0a0-0000-7000-8000-000000000003',
    ];
    const key = resultKeyOf(t, a, b);
    expect(parseResultKey(key)).toEqual({ id: t, pickupStopId: a, deliveryStopId: b });
    expect(parseResultKey(`${t}.${a}`)).toBeNull();
    expect(parseResultKey(`${t}.${a}.${b}.x`)).toBeNull();
    const cursor = encodeCursor('price', 20);
    expect(decodeCursor(cursor, 'price')).toBe(20);
    expect(decodeCursor(cursor, 'arrival')).toBeNull();
    expect(decodeCursor('nonsense', 'price')).toBeNull();
    expect(
      decodeCursor(Buffer.from('{"v":"price","o":-1}').toString('base64url'), 'price'),
    ).toBeNull();
    expect(decodeCursor(encodeCursor('open', 40), 'open')).toBe(40);
  });
});
