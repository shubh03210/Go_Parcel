// KYC decision rules (access spec §7.1, §8.3, §8.4, OP-12, OP-17; T-KYC-04 unit part). Unit: no database.
import { describe, expect, it } from 'vitest';
import type { KycProviderResult } from '../../src/modules/access/application/kyc-provider.js';
import {
  ageOn,
  compareNames,
  decideKyc,
  nameFromLegalName,
  storableDocLast4,
  storableFaceScore,
} from '../../src/modules/access/application/kyc-rules.js';
import { resumeContextRef, resumeOf } from '../../src/modules/access/application/kyc.js';

const NOW = new Date('2026-12-12T06:00:00.000Z');
const RULES = { minAge: 18, now: NOW };

const result = (overrides: Partial<KycProviderResult> = {}): KycProviderResult => ({
  checks: 'PASSED',
  failureReason: null,
  method: 'DIGILOCKER',
  legalName: 'Asha Kumari Verma',
  dateOfBirth: '1990-05-17',
  docType: 'AADHAAR',
  docLast4: '1234',
  provider: 'stub',
  providerRef: 'ref',
  faceScoreBp: 9400,
  identityToken: 'token',
  faceTemplateRef: 'face',
  ...overrides,
});

describe('KYC rules', () => {
  it('name from the legal name: first given name and the initial of the last name (§7.1)', () => {
    expect(nameFromLegalName('Asha Kumari Verma')).toEqual({
      firstName: 'Asha',
      lastNameInitial: 'V',
    });
    expect(nameFromLegalName('  ravi   shankar ')).toEqual({
      firstName: 'ravi',
      lastNameInitial: 'S',
    });
    expect(nameFromLegalName('Lakshmi')).toEqual({ firstName: 'Lakshmi', lastNameInitial: null });
    expect(nameFromLegalName('अनीता शर्मा')).toEqual({ firstName: 'अनीता', lastNameInitial: 'श' });
    expect(nameFromLegalName("D'Souza O'Neil")).toEqual({
      firstName: "D'Souza",
      lastNameInitial: 'O',
    });
  });

  it('an unreadable name gives no name (NAME_UNREADABLE)', () => {
    for (const name of [
      null,
      '',
      '   ',
      'A Verma',
      'Asha 2nd',
      '#### ####',
      'x'.repeat(41),
      'Asha‮Verma',
    ]) {
      expect(nameFromLegalName(name), String(name)).toBeNull();
    }
  });

  it('age in whole years on the IST date', () => {
    expect(ageOn('2008-12-12', NOW)).toBe(18);
    expect(ageOn('2008-12-13', NOW)).toBe(17);
    // 2026-12-12T20:00Z is already 13 December in India.
    expect(ageOn('2008-12-13', new Date('2026-12-12T20:00:00.000Z'))).toBe(18);
    expect(ageOn('2000-02-29', NOW)).toBe(26);
    for (const bad of ['2001-02-29', '1990-13-01', '17-05-1990', '2030-01-01']) {
      expect(ageOn(bad, NOW), bad).toBeNull();
    }
  });

  it('decision order (§8.3 step 3, OP-17)', () => {
    expect(decideKyc(result(), RULES)).toEqual({ status: 'VERIFIED' });
    expect(
      decideKyc(result({ checks: 'FAILED', failureReason: 'LIVENESS_FAILED' }), RULES),
    ).toEqual({
      status: 'REJECTED',
      reason: 'LIVENESS_FAILED',
    });
    expect(decideKyc(result({ checks: 'FAILED' }), RULES)).toEqual({
      status: 'REJECTED',
      reason: 'PROVIDER_REJECTED',
    });
    expect(decideKyc(result({ checks: 'INCONCLUSIVE' }), RULES)).toEqual({
      status: 'IN_REVIEW',
      cause: 'INCONCLUSIVE',
    });
    expect(decideKyc(result({ dateOfBirth: null }), RULES)).toEqual({
      status: 'IN_REVIEW',
      cause: 'INCONCLUSIVE',
    });
    // T-KYC-04: under age is a rejection, even with an unreadable name.
    expect(decideKyc(result({ dateOfBirth: '2010-01-01', legalName: null }), RULES)).toEqual({
      status: 'REJECTED',
      reason: 'UNDER_AGE',
    });
    expect(decideKyc(result({ legalName: '1234' }), RULES)).toEqual({
      status: 'IN_REVIEW',
      cause: 'NAME_UNREADABLE',
    });
    expect(decideKyc(result({ dateOfBirth: '2008-12-12' }), RULES)).toEqual({ status: 'VERIFIED' });
  });

  it('stored values follow the CHECKs', () => {
    expect(storableDocLast4('12ab')).toBe('12AB');
    expect(storableDocLast4('123')).toBeNull();
    expect(storableDocLast4(null)).toBeNull();
    expect(storableFaceScore(10_000)).toBe(10_000);
    expect(storableFaceScore(10_001)).toBeNull();
    expect(storableFaceScore(1.5)).toBeNull();
  });

  it('resume is kept as resume:<action>:<entityId> (OP-12)', () => {
    const id = '0193a6c4-3b1e-7a00-8000-000000000001';
    expect(resumeContextRef('PUBLISH_TRIP', id.toUpperCase())).toBe(`resume:PUBLISH_TRIP:${id}`);
    expect(resumeOf(`resume:PUBLISH_TRIP:${id}`)).toEqual({ action: 'PUBLISH_TRIP', entityId: id });
    expect(resumeOf(null)).toBeNull();
    expect(resumeOf(`resume:FLY:${id}`)).toBeNull();
    expect(resumeOf('challenge:abc')).toBeNull();
  });

  it('compareNames (access spec §14 compareLegalName, network OP-11): case, accents, punctuation, initials and order do not matter', () => {
    expect(compareNames('Asha Kumari Verma', 'ASHA VERMA')).toBe('MATCH');
    expect(compareNames('Asha Kumari Verma', 'Verma, Asha K.')).toBe('MATCH');
    expect(compareNames('Asha Kumari Verma', 'A. K. Verma')).toBe('MATCH');
    expect(compareNames('José Dias', 'jose dias')).toBe('MATCH');
    expect(compareNames('Asha Kumari Verma', 'Asha')).toBe('MISMATCH');
    expect(compareNames('Asha Kumari Verma', 'A. K. V.')).toBe('MISMATCH');
    expect(compareNames('Asha Kumari Verma', 'Ravi Verma')).toBe('MISMATCH');
    expect(compareNames('Asha Verma', 'Asha Kumari Verma')).toBe('MISMATCH');
    expect(compareNames('Asha Verma', '  ')).toBe('NOT_PRESENT');
  });
});
