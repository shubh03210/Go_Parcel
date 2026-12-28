// Stage A KYC adapter (access spec §8.1, OP-16; architecture §8.12; PRD KYC-001 "Stage A uses a manual stub").
// In-process: `startSession` sends the user to the web stub panel (`/kyc/verify`), where a tester picks an outcome
// that the web posts to the alpha-only route `POST /kyc/sessions/{id}/stub-result`; that route calls `choose`, then
// `getResult`. It holds no credentials (`isLiveCredential` is false) and refuses to load when APP_STAGE = pilot
// (kyc-from-env.ts and AccessModule).
//
// Like a real provider, the raw payload carries the full (fake, 12-digit) document number; `toResult` keeps only its
// last four digits, so T-KYC-03 can prove the number is never stored or logged.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { KYC_METHODS, type KycMethod, type KycStubOutcome } from '@goparcel/contracts';
import type { Clock } from '../../../platform/clock/index.js';
import {
  type FaceReference,
  KycProvider,
  type KycProviderResult,
  KycProviderUnavailableError,
  type KycReviewMaterial,
  type KycSessionInput,
  type ProviderSession,
  type RematchResult,
} from '../application/kyc-provider.js';

/** What a provider would send back (shape of the stub's own invention). */
export interface StubRawPayload {
  readonly sessionId: string;
  readonly verdict: 'passed' | 'review' | 'failed';
  readonly failure: 'FACE_MISMATCH' | null;
  readonly document: {
    readonly type: string;
    /** The full document number: dropped by `toResult`. */
    readonly number: string;
    readonly name: string;
    readonly dob: string;
  };
  readonly face: { readonly score: number; readonly templateId: string };
  readonly identityToken: string;
}

/** The one shared identity of the `DUPLICATE` outcome: the first account to verify with it passes. */
export const STUB_DUPLICATE_IDENTITY = {
  name: 'Ravi Duplicate',
  dob: '1988-08-08',
  token: 'stub-identity:duplicate',
} as const;

const PASS_DOB = '1990-05-17';
const IST_OFFSET_MS = 330 * 60 * 1000;

const DOC_TYPES: Readonly<Record<KycMethod, string>> = {
  DIGILOCKER: 'AADHAAR',
  OFFLINE_EKYC: 'AADHAAR',
  DRIVING_LICENCE: 'DRIVING_LICENCE',
  VOTER_ID: 'VOTER_ID',
  PASSPORT: 'PASSPORT',
};

/** A surname of letters derived from the session, so stub identities do not collide on name and birth date. */
function stubSurname(sessionRef: string): string {
  const digest = createHash('sha256').update(sessionRef).digest();
  const letters = [...digest.subarray(0, 7)]
    .map((b) => String.fromCharCode(97 + (b % 26)))
    .join('');
  return `${letters.charAt(0).toUpperCase()}${letters.slice(1)}`;
}

/** A fake Aadhaar-like number: 12 digits, not starting with 0 or 1. */
function fakeDocumentNumber(): string {
  let digits = String(2 + randomInt(8));
  for (let i = 0; i < 11; i++) digits += String(randomInt(10));
  return digits;
}

export class StubKycAdapter extends KycProvider {
  readonly name = 'stub';
  readonly alphaOnly = true;
  private readonly chosen = new Map<string, { outcome: KycStubOutcome; method: KycMethod }>();
  private readonly rematches = new Map<string, boolean>();

  /** `clock`: the date the under-age outcome counts back from. */
  constructor(private readonly clock: Clock) {
    super();
  }

  isLiveCredential(): boolean {
    return false;
  }

  /** The session ref carries the method, so a result needs no memory of the start (a restart in between is fine). */
  startSession(input: KycSessionInput): Promise<ProviderSession> {
    return Promise.resolve({
      sessionRef: `stub-kyc:${input.method}:${randomUUID()}`,
      url: `/kyc/verify?attemptId=${encodeURIComponent(input.attemptRef)}`,
    });
  }

  /** The tester's choice on the stub panel (OP-16); read once by `getResult`. */
  choose(sessionRef: string, outcome: KycStubOutcome): void {
    const method = KYC_METHODS.find((m) => sessionRef.startsWith(`stub-kyc:${m}:`));
    if (method === undefined) throw new Error('not a stub KYC session');
    this.chosen.set(sessionRef, { outcome, method });
  }

  getResult(sessionRef: string): Promise<KycProviderResult | null> {
    const choice = this.chosen.get(sessionRef);
    if (choice === undefined) return Promise.resolve(null);
    this.chosen.delete(sessionRef);
    if (choice.outcome === 'PROVIDER_DOWN') {
      return Promise.reject(new KycProviderUnavailableError(this.name));
    }
    return Promise.resolve(
      this.toResult(this.rawPayload(sessionRef, choice.outcome, choice.method), choice.method),
    );
  }

  startRematch(input: {
    readonly faceReference: FaceReference;
    readonly attemptRef: string;
  }): Promise<ProviderSession> {
    return Promise.resolve({
      sessionRef: `stub-rematch-${randomUUID()}`,
      url: `/kyc/selfie?attemptId=${encodeURIComponent(input.attemptRef)}`,
    });
  }

  /**
   * A re-match outcome for a session (default: a match), read once by `getRematchResult`. The selfie stub panel sets
   * it through the alpha-only route `POST /auth/recovery/selfie/stub-result` (access spec §9).
   */
  chooseRematch(sessionRef: string, matched: boolean): void {
    this.rematches.set(sessionRef, matched);
  }

  getRematchResult(sessionRef: string): Promise<RematchResult | null> {
    const matched = this.rematches.get(sessionRef) ?? true;
    this.rematches.delete(sessionRef);
    return Promise.resolve({ matched, faceScoreBp: matched ? 9300 : 1800 });
  }

  /**
   * KYC-002 review material (§8.7, OP-9): the stub returns no document images; its face template is derived from the
   * session, as `rawPayload` gives it (`provider_ref` is the session).
   */
  getReviewMaterial(providerRef: string): Promise<KycReviewMaterial> {
    return Promise.resolve({ images: [], faceTemplateRef: `stub-face:${providerRef}` });
  }

  /** The stub has no provider callback. */
  verifyCallback(): Promise<{ readonly sessionRef: string } | null> {
    return Promise.resolve(null);
  }

  /** The provider's raw answer for an outcome. Protected so a test double can observe it. */
  protected rawPayload(
    sessionRef: string,
    outcome: Exclude<KycStubOutcome, 'PROVIDER_DOWN'>,
    method: KycMethod,
  ): StubRawPayload {
    const duplicate = outcome === 'DUPLICATE';
    const today = new Date(this.clock.now().getTime() + IST_OFFSET_MS);
    const monthDay = today.toISOString().slice(5, 10);
    const underAgeDob = `${String(today.getUTCFullYear() - 16)}-${monthDay === '02-29' ? '03-01' : monthDay}`;
    return {
      sessionId: sessionRef,
      verdict: outcome === 'FAIL' ? 'failed' : outcome === 'INCONCLUSIVE' ? 'review' : 'passed',
      failure: outcome === 'FAIL' ? 'FACE_MISMATCH' : null,
      document: {
        type: DOC_TYPES[method],
        number: fakeDocumentNumber(),
        name: duplicate ? STUB_DUPLICATE_IDENTITY.name : `Asha ${stubSurname(sessionRef)}`,
        dob: duplicate
          ? STUB_DUPLICATE_IDENTITY.dob
          : outcome === 'UNDER_AGE'
            ? underAgeDob
            : PASS_DOB,
      },
      face: {
        score: outcome === 'FAIL' ? 2100 : outcome === 'INCONCLUSIVE' ? 6100 : 9400,
        templateId: `stub-face:${sessionRef}`,
      },
      identityToken: duplicate ? STUB_DUPLICATE_IDENTITY.token : `stub-identity:${sessionRef}`,
    };
  }

  /** Maps the raw payload to a storable result: the full document number is dropped here. */
  private toResult(raw: StubRawPayload, method: KycMethod): KycProviderResult {
    return {
      checks:
        raw.verdict === 'passed' ? 'PASSED' : raw.verdict === 'review' ? 'INCONCLUSIVE' : 'FAILED',
      failureReason: raw.failure,
      method,
      legalName: raw.document.name,
      dateOfBirth: raw.document.dob,
      docType: raw.document.type,
      docLast4: raw.document.number.slice(-4),
      provider: this.name,
      providerRef: raw.sessionId,
      faceScoreBp: raw.face.score,
      identityToken: raw.identityToken,
      faceTemplateRef: raw.face.templateId,
    };
  }
}
