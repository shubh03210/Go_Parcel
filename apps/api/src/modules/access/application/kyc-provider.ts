// Port `KycProvider` (access spec §8.1; architecture §8.12; KYC-001). One adapter per process, chosen by
// KYC_ADAPTER (kyc-from-env.ts): the Stage A `StubKycAdapter` now, the real provider before Stage P (OP-17).
//
// Adapters return results that are already safe to store: the full document number (Aadhaar or any other) never
// leaves the adapter (KYC-001, arch §8.12). An adapter that cannot reach its provider throws
// `KycProviderUnavailableError`, which the use cases turn into `503 KYC_UNAVAILABLE` with nothing changed.
import type { KycAttemptPurpose, KycMethod, KycOutcomeReason } from '@goparcel/contracts';

export class KycProviderUnavailableError extends Error {
  constructor(adapter: string, options?: ErrorOptions) {
    super(`KYC provider ${adapter} is unavailable`, options);
    this.name = 'KycProviderUnavailableError';
  }
}

export interface KycSessionInput {
  readonly method: KycMethod;
  readonly purpose: Extract<KycAttemptPurpose, 'KYC'>;
  /** Opaque, non-personal reference of the user at the provider: the KYC record id. */
  readonly userRef: string;
  /** The attempt this session belongs to (the stub panel posts its result for it). */
  readonly attemptRef: string;
  /** Where the provider sends the user back (a path of the web app). */
  readonly returnUrl: string;
}

export interface ProviderSession {
  /** The provider's session id, stored in `kyc_attempt.provider_session_ref` (callbacks find the attempt by it). */
  readonly sessionRef: string;
  /** Where the user continues: the provider page, or the web stub panel in Stage A. */
  readonly url: string;
}

/** What the provider's own checks said (document, liveness, face match). */
export type KycChecks = 'PASSED' | 'INCONCLUSIVE' | 'FAILED';

/** A finished verification, safe to store: no full document number. */
export interface KycProviderResult {
  readonly checks: KycChecks;
  /** The reason category when `checks` is FAILED. */
  readonly failureReason: KycOutcomeReason | null;
  readonly method: KycMethod;
  /** The legal name as the document gives it; null when the provider could not read it. */
  readonly legalName: string | null;
  /** `YYYY-MM-DD`, or null when unknown. */
  readonly dateOfBirth: string | null;
  /** e.g. `AADHAAR`, `DRIVING_LICENCE`. */
  readonly docType: string | null;
  /** The last four characters of the document number (the only part ever stored). */
  readonly docLast4: string | null;
  /** Adapter name stored in `kyc_record.provider`. */
  readonly provider: string;
  /** The provider's reference for this verification. */
  readonly providerRef: string;
  /** Face match score in basis points (0–10 000), or null. */
  readonly faceScoreBp: number | null;
  /** A stable provider token for the person, if the provider offers one (duplicate signal PROVIDER_TOKEN). */
  readonly identityToken: string | null;
  /** The provider's face template for later re-matches (§8.6), or null. */
  readonly faceTemplateRef: string | null;
}

/** The stored face reference a re-match compares against (§8.6). */
export interface FaceReference {
  readonly kind: 'PROVIDER_TEMPLATE' | 'ENCRYPTED_IMAGE';
  readonly ref: string;
}

export interface RematchResult {
  readonly matched: boolean;
  readonly faceScoreBp: number | null;
}

/**
 * What the provider can show a reviewer about a finished verification (access spec §8.1, §8.7; backoffice OP-9):
 * short-lived document image URLs where the provider returns them (GoParcel never stores the images), and the
 * provider's face template for later re-matches, which manual approval stores as the face reference (§8.6).
 */
export interface KycReviewMaterial {
  readonly images: readonly { readonly label: string; readonly url: string }[];
  readonly faceTemplateRef: string | null;
}

export abstract class KycProvider {
  /** Adapter name: `stub`, later the real provider's. */
  abstract readonly name: string;
  /** False for the stub (platform spec §7.6): Stage A may hold no live provider credentials. */
  abstract isLiveCredential(): boolean;
  /** True for adapters that must never run when APP_STAGE = pilot (the stub, §8.1). */
  abstract readonly alphaOnly: boolean;

  abstract startSession(input: KycSessionInput): Promise<ProviderSession>;
  /** The result of a session, or null while it is not finished. */
  abstract getResult(sessionRef: string): Promise<KycProviderResult | null>;
  abstract startRematch(input: {
    readonly faceReference: FaceReference;
    readonly attemptRef: string;
  }): Promise<ProviderSession>;
  /** The re-match result, or null while it is not finished. */
  abstract getRematchResult(sessionRef: string): Promise<RematchResult | null>;
  /** Review material of a verification by its provider reference (`kyc_record.provider_ref`; KYC-002). */
  abstract getReviewMaterial(providerRef: string): Promise<KycReviewMaterial>;
  /**
   * Checks a provider callback's signature over the exact bytes and returns the session it reports on, or null
   * when it is not a valid callback. The provider webhook is built with the real adapter (access spec §1.2).
   */
  abstract verifyCallback(
    rawBody: Buffer,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ): Promise<{ readonly sessionRef: string } | null>;
}
