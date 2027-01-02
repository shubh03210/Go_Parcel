// Permission map (PRD §3.5): every command names a PRD row that exists, and ✋ rows are TWO_PERSON. A 👁 (view only,
// masked) cell permits a read command (P6-09a `DELIVERY_VIEW`).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STAFF_COMMANDS, STAFF_ROLES, isApprovalAction, roleMayRun } from '../src/permissions.js';

const COLUMN_ROLE = { 4: 'SUPPORT', 5: 'OPS', 6: 'FINANCE', 7: 'SENIOR_ADMIN' } as const;

describe('permission map', () => {
  const prd = readFileSync(
    resolve(__dirname, '../../../docs/approved/product/GOPARCEL_MASTER_PRD.md'),
    'utf8',
  );
  const rows = new Map(
    prd
      .split('\n')
      .filter((l) => l.startsWith('| '))
      .map((l) => l.split('|').map((c) => c.trim()))
      .map((cells) => [cells[1] ?? '', cells.slice(1)] as const),
  );

  it('each command matches its PRD §3.5 row: roles and ⚠ / ✋', () => {
    for (const [name, command] of Object.entries(STAFF_COMMANDS)) {
      const cells = rows.get(command.prd);
      expect(cells, `${name}: PRD row "${command.prd}"`).toBeDefined();
      const permitted = Object.entries(COLUMN_ROLE)
        .filter(([col]) => /⚠|✋|✅|👁/u.test(cells?.[Number(col)] ?? ''))
        .map(([, role]) => role);
      expect([...command.roles].sort(), name).toEqual(permitted.sort());
      const twoPerson = command.roles.every((r) => {
        const col = Object.entries(COLUMN_ROLE).find(([, role]) => role === r)?.[0];
        return (cells?.[Number(col)] ?? '').includes('✋');
      });
      expect(command.mode, name).toBe(twoPerson ? 'TWO_PERSON' : 'AUDITED');
    }
  });

  it('answers role and approval questions', () => {
    expect(STAFF_ROLES).toEqual(['SUPPORT', 'OPS', 'FINANCE', 'SENIOR_ADMIN']);
    expect(roleMayRun(['SENIOR_ADMIN'], 'SWITCH_PAUSE')).toBe(true);
    expect(roleMayRun(['OPS', 'FINANCE'], 'SWITCH_PAUSE')).toBe(false);
    expect(isApprovalAction('SWITCH_RESUME')).toBe(true);
    expect(isApprovalAction('SWITCH_PAUSE')).toBe(false);
    expect(isApprovalAction('NOPE')).toBe(false);
  });
});
