// Configuration registry (architecture §12; platform spec §6.1, test T-CFG-01): the registry and PRD
// Appendix A must list exactly the same keys with the same status, and every PRD value must parse.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONFIG,
  CONFIG_KEYS,
  PILOT_REQUIRED_CONFIG,
  alphaDraftConfigKeys,
  isAlphaDraftValue,
  isStoredConfigKey,
  parseConfigValue,
  pilotRequiredConfigKeys,
  type ConfigStatus,
} from '../src/config.js';

const approved = (p: string): string =>
  readFileSync(resolve(__dirname, '../../../docs/approved', p), 'utf8');

/** `{ key, status }` for every row of PRD Appendix A. */
function prdAppendixA(): { key: string; status: ConfigStatus }[] {
  const prd = approved('product/GOPARCEL_MASTER_PRD.md');
  const start = prd.indexOf('# APPENDIX A');
  expect(start, 'PRD Appendix A not found').toBeGreaterThan(0);
  const end = prd.indexOf('\n# ', start + 1);
  const rows = prd
    .slice(start, end === -1 ? undefined : end)
    .split('\n')
    .filter((line) => /^\|\s*(CFG-|PRICE_TABLE)/.test(line));
  return rows.map((line) => {
    const cells = line.split('|').map((c) => c.trim());
    const key = (cells[1] ?? '').replace(/\s*\(.*\)$/, '');
    const rawStatus = (cells[3] ?? '').replace(/\*/g, '');
    const status: ConfigStatus = /\bTBD\b/.test(rawStatus)
      ? 'TBD'
      : rawStatus.startsWith('CONFIRMED')
        ? 'CONFIRMED'
        : 'PROPOSED';
    return { key, status };
  });
}

describe('configuration registry', () => {
  const prd = prdAppendixA();

  it('T-CFG-01: registry keys are exactly the PRD Appendix A keys', () => {
    expect(prd.length).toBeGreaterThan(80);
    expect([...CONFIG_KEYS].sort()).toEqual(prd.map((r) => r.key).sort());
  });

  it('T-CFG-01: each key has the PRD status', () => {
    for (const { key, status } of prd) {
      expect(CONFIG[key as keyof typeof CONFIG].status, key).toBe(status);
    }
  });

  it('every proposed value parses with its schema; TBD keys have no proposed value', () => {
    for (const key of CONFIG_KEYS) {
      if (!isStoredConfigKey(key)) continue;
      const def = CONFIG[key];
      if (def.status === 'TBD') expect('proposed' in def, key).toBe(false);
      if ('proposed' in def) expect(() => parseConfigValue(key, def.proposed), key).not.toThrow();
      else expect(def.status, `${key} has no value`).toBe('TBD');
    }
  });

  it('alpha-draft values are only on TBD keys and parse (shipments OP-9, network OP-22, marketplace OP-1)', () => {
    const keys = alphaDraftConfigKeys();
    expect([...keys].sort()).toEqual(
      [
        'CFG-DISTANCE-BANDS',
        'CFG-MIN-COMMISSION',
        'CFG-MIN-TRAVELER-EARNING',
        'CFG-MODE-WEIGHT-CAP',
        'CFG-SIZE-DIMENSIONS',
        'CFG-TRAVELER-CUSTODY-VALUE-CAP',
        'PRICE_TABLE',
      ].sort(),
    );
    for (const key of keys) {
      const def = CONFIG[key];
      expect(def.status, key).toBe('TBD');
      expect(pilotRequiredConfigKeys(), key).toContain(key);
      if ('alphaDraft' in def)
        expect(() => parseConfigValue(key, def.alphaDraft), key).not.toThrow();
    }
  });

  it('P4-01: the alpha-draft custody cap is ₹5,000 / ₹10,000 / ₹20,000 from 0 / 5 / 20 completed deliveries (marketplace OP-1)', () => {
    expect(
      parseConfigValue(
        'CFG-TRAVELER-CUSTODY-VALUE-CAP',
        CONFIG['CFG-TRAVELER-CUSTODY-VALUE-CAP'].alphaDraft,
      ),
    ).toEqual([
      { minCompletedDeliveries: 0, capPaise: 500_000 },
      { minCompletedDeliveries: 5, capPaise: 1_000_000 },
      { minCompletedDeliveries: 20, capPaise: 2_000_000 },
    ]);
  });

  it('the alpha-draft price table covers every size class and band once', () => {
    const bands = parseConfigValue('CFG-DISTANCE-BANDS', CONFIG['CFG-DISTANCE-BANDS'].alphaDraft);
    const prices = parseConfigValue('PRICE_TABLE', CONFIG.PRICE_TABLE.alphaDraft);
    expect(bands.map((b) => [b.fromM, b.toM])).toEqual([
      [0, 100_000],
      [100_000, 250_000],
      [250_000, 500_000],
      [500_000, null],
    ]);
    const cells = prices.map((p) => `${p.sizeClass}/${p.band}`);
    expect(new Set(cells).size).toBe(12);
    for (const size of ['S', 'M', 'L'] as const) {
      const row = bands.map((b) => prices.find((p) => p.sizeClass === size && p.band === b.code));
      expect(
        row.every((p) => p !== undefined),
        size,
      ).toBe(true);
    }
    expect(prices.filter((p) => p.sizeClass === 'S').map((p) => p.pricePaise)).toEqual([
      9900, 14_900, 19_900, 24_900,
    ]);
    expect(prices.filter((p) => p.sizeClass === 'L').map((p) => p.pricePaise)).toEqual([
      19_900, 27_900, 37_900, 47_900,
    ]);
  });

  it('isAlphaDraftValue ignores object key order and rejects other values', () => {
    expect(
      isAlphaDraftValue('CFG-MODE-WEIGHT-CAP', { CAR: 30_000, BUS: 15_000, TRAIN: 15_000 }),
    ).toBe(true);
    expect(
      isAlphaDraftValue('CFG-MODE-WEIGHT-CAP', { CAR: 30_000, BUS: 15_000, TRAIN: 14_000 }),
    ).toBe(false);
    expect(isAlphaDraftValue('CFG-MIN-COMMISSION', 1500)).toBe(true);
    expect(isAlphaDraftValue('CFG-OTP-TTL', 5)).toBe(false);
  });

  it('the Stage P list matches architecture §12 and covers every TBD key', () => {
    const arch = approved('architecture/GOPARCEL_ARCHITECTURE.md');
    const line = arch.split('\n').find((l) => l.includes('**Stage P startup check:**')) ?? '';
    const named = [...line.matchAll(/`((?:CFG-[A-Z0-9-]+)|PRICE_TABLE)`/g)].map((m) => m[1]);
    expect([...PILOT_REQUIRED_CONFIG].sort()).toEqual([...new Set(named)].sort());
    const required = pilotRequiredConfigKeys();
    for (const key of CONFIG_KEYS) {
      if (isStoredConfigKey(key) && CONFIG[key].status === 'TBD') expect(required).toContain(key);
    }
    expect(required).toContain('CFG-TRAVELER-CLAIM-TOTAL');
    expect(required).toContain('CFG-PRIVACY-REQUEST-SLA-DAYS');
    expect(required).not.toContain('CFG-MIN-PAYMENT-HOLD');
  });

  it('the derived key is not stored', () => {
    expect(isStoredConfigKey('CFG-MIN-PAYMENT-HOLD')).toBe(false);
    expect(isStoredConfigKey('CFG-PAY-WINDOW')).toBe(true);
  });

  it('structured values are validated', () => {
    const bands = [
      { code: 'B1', fromM: 0, toM: 100_000 },
      { code: 'B2', fromM: 100_000, toM: null },
    ];
    expect(() => parseConfigValue('CFG-DISTANCE-BANDS', bands)).not.toThrow();
    expect(() =>
      parseConfigValue('CFG-DISTANCE-BANDS', [
        { code: 'B1', fromM: 0, toM: 100_000 },
        { code: 'B2', fromM: 120_000, toM: null },
      ]),
    ).toThrow();
    expect(() =>
      parseConfigValue('CFG-DISTANCE-BANDS', [{ code: 'B1', fromM: 0, toM: 100_000 }]),
    ).toThrow();
    // Size classes carry a weight limit (shipments OP-2).
    const size = { lengthMm: 300, widthMm: 200, heightMm: 100, maxWeightG: 2000 };
    expect(() =>
      parseConfigValue('CFG-SIZE-DIMENSIONS', { S: size, M: size, L: size }),
    ).not.toThrow();
    const withoutWeight = { lengthMm: 300, widthMm: 200, heightMm: 100 };
    expect(() =>
      parseConfigValue('CFG-SIZE-DIMENSIONS', { S: withoutWeight, M: size, L: size }),
    ).toThrow();
    expect(() => parseConfigValue('CFG-COMMISSION-PCT', 15)).not.toThrow();
    expect(() => parseConfigValue('CFG-COMMISSION-PCT', 10_001)).toThrow();
    expect(() => parseConfigValue('CFG-COMMISSION-PCT', 15.5)).toThrow();
    expect(() =>
      parseConfigValue('CFG-PAYOUT-RUN-SCHEDULE', { frequency: 'DAILY', timeIst: '24:00' }),
    ).toThrow();
    expect(() =>
      parseConfigValue('CFG-TRAVELER-CUSTODY-VALUE-CAP', [
        { minCompletedDeliveries: 0, capPaise: 500_000 },
        { minCompletedDeliveries: 0, capPaise: 1_000_000 },
      ]),
    ).toThrow();
  });
});
