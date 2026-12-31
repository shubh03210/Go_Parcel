// Beneficiaries (money spec §12.1; KYC-004, PD-07, PD-13, PD-56, PD-59; arch §8.1, §8.5.2; P5-08): the payout account
// of a sender or Travel Partner. Start (`POST /me/beneficiaries`): KYC VERIFIED, a PENDING row with encrypted details,
// a WhatsApp OTP and a selfie re-match. Verify (`POST /me/beneficiaries/{id}/verify`): the OTP and the selfie in their
// own committed transaction (a used code and a finished re-match stay used whatever follows), then outside any
// transaction the provider's validation, the KYC name match, the payee registration when the adapter needs it, and the
// activation: the previous VERIFIED row → REPLACED, this one → VERIFIED; only a replacement calls
// `access.markBeneficiaryChanged` (the payout cooling period; a first account starts none, PD-56). A name mismatch
// leaves the row PENDING for ops review (OP-14). HTTP process only (the selfie re-match needs the KYC provider).
// Details, the name at the bank and the code never reach logs, events or errors (§19).
import {
  type BeneficiaryKind,
  type BeneficiaryStartRequest,
  type BeneficiaryStatus,
  isBeneficiaryTransition,
} from '@goparcel/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Crypto } from '../../../../platform/crypto/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import {
  AccessAccounts,
  AccessKyc,
  AccessOtp,
  AccessRematch,
} from '../../../access/contracts/index.js';
import { PAYMENT_RETRY_AFTER_SECONDS } from '../../payments/application/checkout.js';
import { ProviderCalls } from '../../payments/application/provider-calls.js';
import { insertPayStateEvent } from '../../payments/infrastructure/attempt.sql.js';
import {
  type BeneficiaryDetails,
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../../payments/infrastructure/provider/port.js';
import {
  beneficiaryContext,
  detailsAad,
  detailsOf,
  maskDetails,
  nameAtBankAad,
  parseDetails,
  serializeDetails,
} from '../domain/details.js';
import {
  beneficiaryById,
  type BeneficiaryRow,
  failBeneficiary,
  insertBeneficiary,
  lockPersonBeneficiaries,
  markNameReview,
  replaceBeneficiary,
  supersededPending,
  verifiedOfPerson,
  verifyBeneficiary,
} from '../infrastructure/beneficiary.sql.js';
import { BeneficiaryReads } from './beneficiary-reads.js';

export const BENEFICIARY_AGGREGATE = 'pay_beneficiary';

const USER = (id: string) => ({ type: 'USER', id }) as const;

export interface BeneficiaryStarted {
  readonly beneficiaryId: string;
  readonly masked: string;
  readonly otp: { readonly challengeId: string; readonly resendAfterSeconds: number };
  readonly rematch: { readonly attemptId: string; readonly provider: { readonly url: string } };
}

export interface BeneficiaryVerifyInput {
  readonly challengeId: string;
  readonly code: string;
  readonly rematchProviderRef: string;
}

export interface BeneficiaryVerifyOutcome {
  readonly status: 'VERIFIED' | 'IN_REVIEW';
  readonly beneficiaryId: string;
  readonly masked: string;
  readonly verifiedAt: string | null;
  readonly holdUntil: string | null;
}

@Injectable()
export class Beneficiaries {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly outbox: Outbox,
    private readonly calls: ProviderCalls,
    private readonly reads: BeneficiaryReads,
    private readonly otp: AccessOtp,
    private readonly rematch: AccessRematch,
    private readonly kyc: AccessKyc,
    private readonly accounts: AccessAccounts,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /**
   * §12.1 step 1, in the caller's idempotent request. `KYC_REQUIRED` (`kycStatus`) unless KYC is VERIFIED. Earlier
   * PENDING rows not in name review are superseded (FAILED): their OTP and selfie cannot be resumed. The OTP is issued
   * outside the transaction (access sends it after the challenge commits); a failure rolls the new row back.
   */
  async start(personId: string, body: BeneficiaryStartRequest): Promise<BeneficiaryStarted> {
    const kycStatus = await this.kyc.getKycStatus(personId);
    if (kycStatus !== 'VERIFIED') throw new DomainError('KYC_REQUIRED', { kycStatus });
    const details = detailsOf(body);
    const id = uuidv7({ msecs: this.clock.now().getTime() });
    const masked = maskDetails(details);
    const sealed = await this.crypto.encrypt(serializeDetails(details), detailsAad(id));
    await this.db.tx(async () => {
      const now = this.clock.now();
      for (const old of await this.db.query(supersededPending, personId)) {
        if ((await this.db.query(failBeneficiary, old.id, now)).length) {
          await this.stateEvent(old.id, 'PENDING', 'FAILED', 'SUPERSEDED', personId);
        }
      }
      await this.db.execute(insertBeneficiary, id, now, personId, details.kind, sealed, masked);
      await this.stateEvent(id, null, 'PENDING', 'STARTED', personId);
    });
    const context = beneficiaryContext(id);
    const issued = await this.db.detached(() =>
      this.otp.issue(personId, 'BENEFICIARY_CHANGE', context),
    );
    const rematch = await this.rematch.start(personId, 'BENEFICIARY_REMATCH', context);
    return {
      beneficiaryId: id,
      masked,
      otp: { challengeId: issued.challengeId, resendAfterSeconds: issued.resendAfterSeconds },
      rematch,
    };
  }

  /** §12.1 steps 2–3. `IN_REVIEW` answers 202; `VERIFIED` 200. */
  async verify(
    personId: string,
    beneficiaryId: string,
    input: BeneficiaryVerifyInput,
  ): Promise<BeneficiaryVerifyOutcome> {
    if (!isUuid(beneficiaryId)) throw new DomainError('NOT_FOUND');
    const row = await this.confirmPerson(personId, beneficiaryId.toLowerCase(), input);
    if (row.details_enc === null)
      throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
    const details = parseDetails(
      await this.crypto.decrypt(Buffer.from(row.details_enc), detailsAad(row.id)),
      row.kind as BeneficiaryKind,
    );

    const validation = await this.providerCall(() => this.provider.validateBeneficiary(details));
    await this.calls.record(
      {
        kind: 'VALIDATE',
        target: { type: 'BENEFICIARY', id: row.id },
        ref: beneficiaryContext(row.id),
      },
      validation,
    );
    const checked = this.available(validation);
    if (!checked.valid) {
      await this.db.detached(() =>
        this.db.tx(async () => {
          if ((await this.db.query(failBeneficiary, row.id, this.clock.now())).length) {
            await this.stateEvent(row.id, 'PENDING', 'FAILED', checked.reason, personId);
          }
        }),
      );
      throw new DomainError('BENEFICIARY_INVALID', { reason: checked.reason });
    }
    const nameAtBank = await this.crypto.encrypt(
      Buffer.from(checked.nameAtBank, 'utf8'),
      nameAtBankAad(row.id),
    );
    const comparison = await this.kyc.compareLegalName(personId, checked.nameAtBank);
    if (comparison !== 'MATCH') return this.toReview(personId, row, nameAtBank);

    const payeeRef = await this.registerPayeeIfRequired(personId, row.id, details);
    return this.activate(personId, row, nameAtBank, payeeRef);
  }

  /**
   * The OTP and the selfie (§12.1 step 2), committed in their own transaction whatever follows: a consumed code and a
   * finished re-match cannot be replayed. A wrong code is counted by access after the request's rollback. A selfie
   * mismatch commits both, then answers `SELFIE_MISMATCH` (the beneficiary is unchanged).
   */
  private async confirmPerson(
    personId: string,
    beneficiaryId: string,
    input: BeneficiaryVerifyInput,
  ): Promise<BeneficiaryRow> {
    const { row, matched } = await this.db.detached(() =>
      this.db.tx(async () => {
        const [found] = await this.db.query(beneficiaryById, beneficiaryId);
        if (found?.person_id !== personId) throw new DomainError('NOT_FOUND');
        if (found.status !== 'PENDING' || found.name_match_bp !== null) {
          throw new DomainError('STATE_CONFLICT', {
            currentStatus: found.status === 'PENDING' ? 'IN_REVIEW' : found.status,
          });
        }
        const context = beneficiaryContext(found.id);
        await this.otp.consume(
          input.challengeId,
          input.code,
          'BENEFICIARY_CHANGE',
          personId,
          context,
        );
        const outcome = await this.rematch.submitForOwner(
          { userId: personId, purpose: 'BENEFICIARY_REMATCH', contextRef: context },
          input.rematchProviderRef,
        );
        return { row: found, matched: outcome.matched };
      }),
    );
    if (!matched) throw new DomainError('SELFIE_MISMATCH');
    return row;
  }

  /** §12.1 step 2 `MISMATCH`: stays PENDING, `name_match_bp = 0`, `money.beneficiary.name_review_needed` (OP-14). */
  private async toReview(
    personId: string,
    row: BeneficiaryRow,
    nameAtBank: Buffer,
  ): Promise<BeneficiaryVerifyOutcome> {
    await this.db.tx(async () => {
      const marked = await this.db.query(markNameReview, row.id, this.clock.now(), nameAtBank);
      if (marked.length === 0)
        throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      await this.outbox.emit({
        name: 'money.beneficiary.name_review_needed',
        aggregateType: BENEFICIARY_AGGREGATE,
        aggregateId: row.id,
        payload: { personId, beneficiaryId: row.id },
      });
    });
    return {
      status: 'IN_REVIEW',
      beneficiaryId: row.id,
      masked: row.masked,
      verifiedAt: null,
      holdUntil: null,
    };
  }

  /** §12.1 step 3: `registerPayee` (ref `payee:<id>`) when the adapter needs it; `TIMEOUT` → `PAYMENT_UNAVAILABLE`. */
  private async registerPayeeIfRequired(
    personId: string,
    beneficiaryId: string,
    details: BeneficiaryDetails,
  ): Promise<string | null> {
    const capabilities = this.available(
      await this.providerCall(() => this.provider.capabilities()),
    );
    if (!capabilities.payeeRegistrationRequired) return null;
    const registered = await this.providerCall(() =>
      this.provider.registerPayee({ personId }, { beneficiaryId, details }),
    );
    await this.calls.record(
      {
        kind: 'REGISTER_PAYEE',
        target: { type: 'BENEFICIARY', id: beneficiaryId },
        ref: `payee:${beneficiaryId}`,
        providerRef: registered.data?.payeeRef ?? null,
      },
      registered,
    );
    return this.available(registered).payeeRef;
  }

  /**
   * §12.1 step 3 transaction, serialised per person: the previous VERIFIED row → REPLACED (first, for the partial
   * unique index), this row → VERIFIED; only a replacement marks the change in access. Outbox
   * `money.beneficiary.verified { personId, beneficiaryId, replaced }`.
   */
  private async activate(
    personId: string,
    row: BeneficiaryRow,
    nameAtBank: Buffer,
    payeeRef: string | null,
  ): Promise<BeneficiaryVerifyOutcome> {
    return this.db.tx(async () => {
      await this.db.query(lockPersonBeneficiaries, personId);
      const now = this.clock.now();
      const [previous] = await this.db.query(verifiedOfPerson, personId);
      let replaced = false;
      if (previous !== undefined && previous.id !== row.id) {
        replaced = (await this.db.query(replaceBeneficiary, previous.id, now)).length > 0;
        if (replaced)
          await this.stateEvent(previous.id, 'VERIFIED', 'REPLACED', 'REPLACED', personId);
      }
      const verified = await this.db.query(
        verifyBeneficiary,
        row.id,
        now,
        nameAtBank,
        null,
        payeeRef,
      );
      if (verified.length === 0)
        throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      await this.stateEvent(row.id, 'PENDING', 'VERIFIED', 'VERIFIED', personId);
      let holdUntil: string | null = null;
      if (replaced) {
        const changedAt = await this.accounts.markBeneficiaryChanged(personId);
        holdUntil = (await this.reads.holdUntil(changedAt))?.toISOString() ?? null;
      }
      await this.outbox.emit({
        name: 'money.beneficiary.verified',
        aggregateType: BENEFICIARY_AGGREGATE,
        aggregateId: row.id,
        payload: { personId, beneficiaryId: row.id, replaced },
      });
      return {
        status: 'VERIFIED',
        beneficiaryId: row.id,
        masked: row.masked,
        verifiedAt: now.toISOString(),
        holdUntil,
      };
    });
  }

  /** Provider calls never run inside a transaction (money spec §5.4); no provider configured → 503. */
  private providerCall<T>(call: () => Promise<T>): Promise<T> {
    if (this.provider.name === 'none') this.unavailable();
    return this.db.inTransaction() ? this.db.detached(call) : call();
  }

  /** The data of an OK provider answer; `TIMEOUT` or `FAILED` → `PAYMENT_UNAVAILABLE` (retryable, nothing changes). */
  private available<T>(result: { readonly outcome: string; readonly data?: T }): T {
    if (result.outcome !== 'OK' || result.data === undefined) this.unavailable();
    return result.data;
  }

  private unavailable(): never {
    throw new DomainError('PAYMENT_UNAVAILABLE', {
      retryAfterSeconds: PAYMENT_RETRY_AFTER_SECONDS,
    });
  }

  /** One `pay_state_event` of a beneficiary (`from` null for the insert), actor the account holder. */
  private async stateEvent(
    id: string,
    from: BeneficiaryStatus | null,
    to: BeneficiaryStatus,
    cause: string,
    personId: string,
  ): Promise<void> {
    if (from !== null && !isBeneficiaryTransition(from, to)) {
      throw new Error(`beneficiary transition ${from} → ${to} is not allowed`);
    }
    const actor = USER(personId);
    await this.db.execute(
      insertPayStateEvent,
      uuidv7(),
      this.clock.now(),
      BENEFICIARY_AGGREGATE,
      id,
      from,
      to,
      cause,
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }
}
