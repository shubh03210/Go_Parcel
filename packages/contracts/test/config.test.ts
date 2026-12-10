// Configuration registry (architecture §12; platform spec §6.1, test T-CFG-01): the registry and PRD
// Appendix A must list exactly the same keys with the same status, and every PRD value must parse.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONFIG,
  CONFIG_KEYS,
  PILOT_REQUIRED_CONFIG,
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
