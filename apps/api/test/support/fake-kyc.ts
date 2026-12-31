// Fake KYC provider for module tests (access spec §16): the Stage A stub, plus a switch that makes the provider
// unreachable when a session starts, and a record of every full document number the provider "sent" (T-KYC-03).
import type { KycMethod, KycStubOutcome } from '@goparcel/contracts';
import {
  KycProviderUnavailableError,
  type KycSessionInput,
  type ProviderSession,
} from '../../src/modules/access/application/kyc-provider.js';
import type { FaceReference } from '../../src/modules/access/application/kyc-provider.js';
import {
  StubKycAdapter,
  type StubRawPayload,
} from '../../src/modules/access/infrastructure/stub-kyc-adapter.js';

export class FakeKycProvider extends StubKycAdapter {
  /** True: `startSession` fails as if the provider were down. */
  down = false;
  /** Every full document number in a raw provider payload, oldest first. */
  readonly documentNumbers: string[] = [];
  /** Every provider session started, oldest first. */
  readonly sessions: string[] = [];
  /** Every legal name a stub result carried, oldest first (P5-08: the bank-name fixture is set to it). */
  readonly legalNames: string[] = [];
  /** Re-match sessions by attempt id (`attemptRef`), for tests that pick the selfie outcome (P5-08). */
  readonly rematchSessions = new Map<string, string>();

  override async startSession(input: KycSessionInput): Promise<ProviderSession> {
    if (this.down) throw new KycProviderUnavailableError(this.name);
    const session = await super.startSession(input);
    this.sessions.push(session.sessionRef);
    return session;
  }

  protected override rawPayload(
    sessionRef: string,
    outcome: Exclude<KycStubOutcome, 'PROVIDER_DOWN'>,
    method: KycMethod,
  ): StubRawPayload {
    const raw = super.rawPayload(sessionRef, outcome, method);
    this.documentNumbers.push(raw.document.number);
    this.legalNames.push(raw.document.name);
    return raw;
  }

  override async startRematch(input: {
    readonly faceReference: FaceReference;
    readonly attemptRef: string;
  }): Promise<ProviderSession> {
    const session = await super.startRematch(input);
    this.rematchSessions.set(input.attemptRef, session.sessionRef);
    return session;
  }
}
