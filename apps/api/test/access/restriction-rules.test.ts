// Restriction rules (access spec §3.2, §10, §12; T-RST-06 and T-RST-07 unit parts). Unit: no database.
import {
  type Actor,
  RESTRICTION_REASONS,
  type StaffRole,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import {
  requireActiveStatus,
  requireMayLift,
  requireMayOpen,
} from '../../src/modules/access/application/restriction-rules.js';

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const staff = (...roles: StaffRole[]): Actor => ({
  type: 'STAFF',
  id: '0193b3c0-0000-7000-8000-000000000001',
  roles,
});
const USER: Actor = { type: 'USER', id: '0193b3c0-0000-7000-8000-000000000002' };

const codeOf = (run: () => void): string | null => {
  try {
    run();
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'NOT_A_DOMAIN_ERROR';
  }
};

describe('restriction rules', () => {
  it('who may open each reason (§3.2): DUES and RELIABILITY the system, RISK both, STAFF staff', () => {
    const ops = staff('OPS');
    const table = RESTRICTION_REASONS.map((reason) => [
      reason,
      codeOf(() => {
        requireMayOpen(reason, SYSTEM);
      }),
      codeOf(() => {
        requireMayOpen(reason, ops);
      }),
    ]);
    expect(table).toEqual([
      ['DUES', null, 'FORBIDDEN'],
      ['RELIABILITY', null, 'FORBIDDEN'],
      ['RISK', null, null],
      ['STAFF', 'FORBIDDEN', null],
    ]);
    // Staff need a role of USER_RESTRICT (OPS, SENIOR_ADMIN); a user never opens one.
    expect(
      codeOf(() => {
        requireMayOpen('STAFF', staff('SENIOR_ADMIN'));
      }),
    ).toBeNull();
    expect(
      codeOf(() => {
        requireMayOpen('STAFF', staff('SUPPORT', 'FINANCE'));
      }),
    ).toBe('FORBIDDEN');
    expect(
      codeOf(() => {
        requireMayOpen('STAFF', staff());
      }),
    ).toBe('FORBIDDEN');
    expect(
      codeOf(() => {
        requireMayOpen('RISK', USER);
      }),
    ).toBe('FORBIDDEN');
  });

  it('who may lift each reason (§3.2): DUES only the system (staff → RESTRICTION_NOT_LIFTABLE), the others staff', () => {
    const ops = staff('OPS');
    const table = RESTRICTION_REASONS.map((reason) => [
      reason,
      codeOf(() => {
        requireMayLift(reason, SYSTEM);
      }),
      codeOf(() => {
        requireMayLift(reason, ops);
      }),
    ]);
    expect(table).toEqual([
      ['DUES', null, 'RESTRICTION_NOT_LIFTABLE'],
      ['RELIABILITY', 'FORBIDDEN', null],
      ['RISK', 'FORBIDDEN', null],
      ['STAFF', 'FORBIDDEN', null],
    ]);
    expect(
      codeOf(() => {
        requireMayLift('STAFF', staff('SUPPORT'));
      }),
    ).toBe('FORBIDDEN');
    expect(
      codeOf(() => {
        requireMayLift('DUES', staff('SUPPORT'));
      }),
    ).toBe('FORBIDDEN');
    expect(
      codeOf(() => {
        requireMayLift('STAFF', USER);
      }),
    ).toBe('FORBIDDEN');
  });

  it('T-RST-06 / T-RST-07 (unit): requireActive answers by status', () => {
    expect(
      codeOf(() => {
        requireActiveStatus('ACTIVE', []);
      }),
    ).toBeNull();
    expect(
      codeOf(() => {
        requireActiveStatus('SUSPENDED', []);
      }),
    ).toBe('ACCOUNT_SUSPENDED');
    expect(
      codeOf(() => {
        requireActiveStatus('PENDING_DELETION', []);
      }),
    ).toBe('FORBIDDEN');
    expect(
      codeOf(() => {
        requireActiveStatus('DELETED', []);
      }),
    ).toBe('NOT_FOUND');
    expect(
      codeOf(() => {
        requireActiveStatus(undefined, []);
      }),
    ).toBe('NOT_FOUND');
    expect(
      codeOf(() => {
        requireActiveStatus('ODD', []);
      }),
    ).toBe('NOT_A_DOMAIN_ERROR');
    expect(() => {
      requireActiveStatus('RESTRICTED', ['DUES', 'RISK']);
    }).toThrow(
      expect.objectContaining({
        code: 'ACCOUNT_RESTRICTED',
        extra: { restrictionReasons: ['DUES', 'RISK'] },
      }) as Error,
    );
  });
});
