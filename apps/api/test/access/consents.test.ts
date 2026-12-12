// The re-consent rule (access spec §7.3, OP-18; PRIV-001; T-PRF-04 "raising minimumAccepted → reconsent[]"), as a
// unit over the latest consent row of each kind. The HTTP side is in profile.test.ts.
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import { describe, expect, it } from 'vitest';
import {
  consentVersionProblem,
  type LegalDocuments,
  reconsentKinds,
} from '../../src/modules/access/application/consents.js';

const V1 = '2026-12-01';
const V2 = '2027-03-01';
const DOCS_V1: LegalDocuments = {
  TERMS: { current: V1, minimumAccepted: V1 },
  PRIVACY: { current: V1, minimumAccepted: V1 },
  WHATSAPP: { current: V1, minimumAccepted: V1 },
  KYC_PURPOSE: { current: V1, minimumAccepted: V1 },
};
/** A material change to every text: the minimum is raised to the new version. */
const DOCS_V2: LegalDocuments = {
  TERMS: { current: V2, minimumAccepted: V2 },
  PRIVACY: { current: V2, minimumAccepted: V2 },
  WHATSAPP: { current: V2, minimumAccepted: V2 },
  KYC_PURPOSE: { current: V2, minimumAccepted: V2 },
};

const accepted = (kind: string, version = V1) => ({ kind, version, accepted: true });

describe('re-consent (§7.3)', () => {
  it('T-PRF-04: raising minimumAccepted lists every accepted kind below it, until the new version is accepted', () => {
    const latest = ['TERMS', 'PRIVACY', 'WHATSAPP', 'KYC_PURPOSE'].map((k) => accepted(k));
    expect(reconsentKinds(latest, DOCS_V1)).toEqual([]);
    expect(reconsentKinds(latest, DOCS_V2)).toEqual([
      'TERMS',
      'PRIVACY',
      'WHATSAPP',
      'KYC_PURPOSE',
    ]);
    const afterTerms = [accepted('TERMS', V2), ...latest.slice(1)];
    expect(reconsentKinds(afterTerms, DOCS_V2)).toEqual(['PRIVACY', 'WHATSAPP', 'KYC_PURPOSE']);
  });

  it('a minor change (current raised, minimum kept) asks for nothing', () => {
    const docs: LegalDocuments = { ...DOCS_V1, TERMS: { current: V2, minimumAccepted: V1 } };
    expect(reconsentKinds([accepted('TERMS'), accepted('PRIVACY')], docs)).toEqual([]);
  });

  it('TERMS and PRIVACY are required even without a row or after a refusal; WHATSAPP and KYC_PURPOSE are not', () => {
    expect(reconsentKinds([], DOCS_V2)).toEqual(['TERMS', 'PRIVACY']);
    expect(
      reconsentKinds(
        [
          { kind: 'TERMS', version: V2, accepted: false },
          accepted('PRIVACY', V2),
          { kind: 'WHATSAPP', version: V1, accepted: false },
        ],
        DOCS_V2,
      ),
    ).toEqual(['TERMS']);
  });

  it('ignores MARKETING and uses the contracts LEGAL_DOCUMENTS by default', () => {
    const current = (k: 'TERMS' | 'PRIVACY') => accepted(k, LEGAL_DOCUMENTS[k].current);
    expect(
      reconsentKinds([current('TERMS'), current('PRIVACY'), accepted('MARKETING', '2000-01-01')]),
    ).toEqual([]);
  });

  it('an accepted version must lie between minimumAccepted and current', () => {
    const docs: LegalDocuments = { ...DOCS_V1, TERMS: { current: V2, minimumAccepted: V1 } };
    expect(consentVersionProblem('TERMS', '2026-11-30', docs)).toBe('outdated');
    expect(consentVersionProblem('TERMS', V1, docs)).toBeUndefined();
    expect(consentVersionProblem('TERMS', V2, docs)).toBeUndefined();
    expect(consentVersionProblem('TERMS', '2027-03-02', docs)).toBe('unknown_version');
  });
});
