// Pure vehicle rules (network spec §3.3, §8.2, §8.3; KYC-005, OP-13): registration format and masking, the
// "all three newest documents VERIFIED" rule and document field checks. Part of T-TRV-04 at unit level.
import { normalizeRegistration, REGISTRATION_PATTERN } from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import {
  allDocumentsVerified,
  documentErrors,
  isExpired,
  maskRegistration,
} from '../../src/modules/network/travelers/domain/vehicle-rules.js';

describe('vehicle rules (P3-05)', () => {
  it('normalises and validates Indian registrations, state and BH series', () => {
    expect(normalizeRegistration(' mp 09-ab 1234 ')).toBe('MP09AB1234');
    for (const ok of ['MP09AB1234', 'DL3CAB1234', 'MP091234', '22BH1234AB']) {
      expect(REGISTRATION_PATTERN.test(ok), ok).toBe(true);
    }
    for (const bad of ['MP09AB123', 'M09AB1234', 'MP09ABCD1234', '', 'MP 09 AB 1234']) {
      expect(REGISTRATION_PATTERN.test(bad), bad).toBe(false);
    }
  });

  it('masks all but the series and the last two digits (XX00XX••12)', () => {
    expect(maskRegistration('MP09AB1234')).toBe('MP09AB••34');
    expect(maskRegistration('22BH1234AB')).toBe('22BH12••AB');
  });

  it('T-TRV-04 (unit): VERIFIED needs the newest licence, registration and insurance all VERIFIED', () => {
    const verified = (kind: 'DRIVING_LICENCE' | 'REGISTRATION' | 'INSURANCE') => ({
      kind,
      status: 'VERIFIED' as const,
    });
    expect(
      allDocumentsVerified([
        verified('DRIVING_LICENCE'),
        verified('REGISTRATION'),
        verified('INSURANCE'),
      ]),
    ).toBe(true);
    expect(allDocumentsVerified([verified('DRIVING_LICENCE'), verified('REGISTRATION')])).toBe(
      false,
    );
    expect(
      allDocumentsVerified([
        verified('DRIVING_LICENCE'),
        verified('REGISTRATION'),
        { kind: 'INSURANCE', status: 'PENDING' },
      ]),
    ).toBe(false);
  });

  it('insurance needs an expiry date; a date before today is expired, today is not', () => {
    expect(documentErrors({ kind: 'INSURANCE' })).toEqual([
      { path: 'expiresOn', code: 'required' },
    ]);
    expect(documentErrors({ kind: 'REGISTRATION' })).toEqual([]);
    expect(isExpired('2026-12-19', '2026-12-20')).toBe(true);
    expect(isExpired('2026-12-20', '2026-12-20')).toBe(false);
    expect(isExpired(undefined, '2026-12-20')).toBe(false);
  });
});
