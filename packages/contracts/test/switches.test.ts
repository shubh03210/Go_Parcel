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
    // The line ends with a note on a removed key ("(`SWITCH-OTP-FORCE-SMS` was removed by PD-59.)"): only the
    // list before such a note counts (platform spec §14.10).
    const list = line.split(/\(`SWITCH-[A-Z0-9-]+` was removed/)[0] ?? '';
    const named = [...list.matchAll(/`(SWITCH-[A-Z0-9-]+)`/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(0);
    expect([...SWITCH_KEYS].sort()).toEqual([...named].sort());
  });

  it('T-MSG-11: SWITCH-OTP-FORCE-SMS is gone (PD-59)', () => {
    expect(isSwitchKey('SWITCH-OTP-FORCE-SMS')).toBe(false);
  });

  it('only the city-pair switch is scoped', () => {
    expect(SCOPED_SWITCH).toBe('SWITCH-CITY-PAIR');
    expect(isSwitchKey('SWITCH-PAYOUTS')).toBe(true);
    expect(isSwitchKey('SWITCH-NOPE')).toBe(false);
  });
});
