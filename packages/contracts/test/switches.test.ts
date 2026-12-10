// Switch keys (architecture §7.7): the contracts list equals the architecture's list.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCOPED_SWITCH, SWITCH_KEYS, isSwitchKey } from '../src/switches.js';

describe('switch keys', () => {
  it('equal the keys listed in architecture §7.7', () => {
    const arch = readFileSync(
      resolve(__dirname, '../../../docs/approved/architecture/GOPARCEL_ARCHITECTURE.md'),
      'utf8',
    );
    const line =
      arch.split('\n').find((l) => l.startsWith('- Keys (in `packages/contracts`)')) ?? '';
    const named = [...line.matchAll(/`(SWITCH-[A-Z0-9-]+)`/g)].map((m) => m[1]);
    expect([...SWITCH_KEYS].sort()).toEqual([...named].sort());
  });

  it('only the city-pair switch is scoped', () => {
    expect(SCOPED_SWITCH).toBe('SWITCH-CITY-PAIR');
    expect(isSwitchKey('SWITCH-PAYOUTS')).toBe(true);
    expect(isSwitchKey('SWITCH-NOPE')).toBe(false);
  });
});
