// OTP request (access spec §4.1, §4.5, §4.6; AUTH-001; arch §8.1; schema §3.1): budgets, resend cooldown,
// supersede + insert in one transaction, then the WhatsApp send after the commit. The plain code exists only in
// memory between the insert and the send; it is never logged, stored or put in an event.
import { type Language, LANGUAGES, type OtpPurpose } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db, sqlStateOf } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Messaging } from '../../../platform/messaging/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import {
  insertChallenge,
  languageByPhone,
  markDeliveryFailed,
  openChallengeCreatedAt,
  supersedeOpen,
} from '../infrastructure/otp-challenge.sql.js';

/** Digits of every OTP code (access spec §4.1 step 4: `randomCode(6)`). */
export const OTP_CODE_DIGITS = 6;

const UNIQUE_VIOLATION = '23505';

export interface IssueOtpInput {
  /** E.164, already normalised (contracts `normalizePhoneE164`). */
  readonly phone: string;
  readonly purpose: OtpPurpose;
  /** Language of the message when the number has no account (§4.5); the account's own language wins. */
  readonly language: Language;
  readonly userId: string | null;
  readonly contextRef: string | null;
  /** `blindIndex(RATE_LIMIT, ip)`, for the IP budget and the challenge row. */
  readonly ipHmac?: Buffer | undefined;
  /** `blindIndex(RATE_LIMIT, gp_did)` (§4.6). */
  readonly deviceHash?: Buffer | undefined;
  /**
   * The caller already took the send budgets with `takeBudget` (staff OTP: every number takes them, known or
   * not, before the lookup, §4.1).
   */
  readonly budgetTaken?: boolean;
}

/** The constant response body (§4.1 step 6). */
export interface IssuedOtp {
  readonly challengeId: string;
  readonly expiresAt: string;
  readonly resendAfterSeconds: number;
}

@Injectable()
export class OtpIssuer {
  private readonly logger = new Logger('AccessOtp');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly messaging: Messaging,
    private readonly metrics: Metrics,
  ) {}

  /**
   * Steps 2–6 of §4.1 and the send result of §4.5. Runs outside any transaction: the budgets take their own
   * short transactions and the send happens after the challenge has committed (platform spec §14.2).
   */
  async issue(input: IssueOtpInput): Promise<IssuedOtp> {
    if (this.db.inTransaction()) {
      throw new Error('an OTP is issued outside a transaction: the code is sent after the commit');
    }
    // 2. Send budgets of platform messaging (§4.6): a refusal is the same 429 for every number.
    if (input.budgetTaken !== true) await this.takeBudget(input);

    const phoneHmac = this.crypto.blindIndex('PHONE', input.phone);
    const ttlMinutes = await this.config.get('CFG-OTP-TTL');
    const maxAttempts = await this.config.get('CFG-OTP-MAX-ATTEMPTS');
    const cooldownSeconds = await this.config.get('CFG-OTP-RESEND-COOLDOWN');

    // 3–4. Cooldown, supersede and insert in one transaction; a unique violation (two requests at once)
    // retries it once, and the retry then sees the other request's challenge inside the cooldown.
    const challengeId = uuidv7({ msecs: this.clock.now().getTime() });
    const code = this.crypto.randomCode(OTP_CODE_DIGITS);
    let expiresAt: Date;
    const create = (): Promise<Date> =>
      this.db.tx(async () => {
        const now = this.clock.now();
        const [open] = await this.db.query(openChallengeCreatedAt, phoneHmac, input.purpose);
        if (open !== undefined) {
          const waitMs = open.created_at.getTime() + cooldownSeconds * 1000 - now.getTime();
          if (waitMs > 0) {
            throw new DomainError('RATE_LIMITED', { retryAfterSeconds: Math.ceil(waitMs / 1000) });
          }
        }
        await this.db.execute(supersedeOpen, phoneHmac, input.purpose, now);
        const expires = new Date(now.getTime() + ttlMinutes * 60_000);
        await this.db.execute(
          insertChallenge,
          challengeId,
          now,
          phoneHmac,
          input.purpose,
          this.crypto.otpHash(code, challengeId),
          expires,
          maxAttempts,
          input.ipHmac ?? null,
          input.deviceHash ?? null,
          input.userId,
          input.contextRef,
        );
        return expires;
      });
    try {
      expiresAt = await create();
    } catch (error) {
      if (sqlStateOf(error) !== UNIQUE_VIOLATION) throw error;
      expiresAt = await create();
    }

    // 5. After the commit: one WhatsApp send, no fallback channel (§4.5, AD-38).
    const result = await this.messaging.sendAuthCode({
      to: input.phone,
      code,
      language: await this.languageFor(phoneHmac, input.language),
      subject: { type: 'idn_otp_challenge', id: challengeId },
    });
    if (!result.ok && result.failure !== 'SUPPRESSED_ALPHA') {
      // The challenge stays open; the user may resend after the cooldown (AUTH-001).
      await this.db.tx(() => this.db.execute(markDeliveryFailed, challengeId, this.clock.now()));
      this.metrics.emit('otp.send_failed', 1, 'Count', {
        purpose: input.purpose,
        failure: result.failure,
      });
      this.logger.warn({
        msg: 'OTP not sent',
        challengeId,
        purpose: input.purpose,
        failure: result.failure,
      });
      // STAFF_LOGIN answers as if sent (§4.1, §4.5).
      if (input.purpose !== 'STAFF_LOGIN') {
        throw new DomainError('OTP_NOT_SENT', { resendAfterSeconds: cooldownSeconds });
      }
    }

    // 6. The same body for every number.
    return { challengeId, expiresAt: expiresAt.toISOString(), resendAfterSeconds: cooldownSeconds };
  }

  /** The OTP send budgets of platform messaging (§4.6, step 2 of §4.1); a refusal is `429 RATE_LIMITED`. */
  async takeBudget(input: Pick<IssueOtpInput, 'phone' | 'ipHmac' | 'deviceHash'>): Promise<void> {
    const budget = await this.messaging.otpBudget.take({
      phone: input.phone,
      ipHmac: input.ipHmac,
      deviceHash: input.deviceHash,
    });
    if (!budget.ok) {
      throw new DomainError('RATE_LIMITED', { retryAfterSeconds: budget.retryAfterSeconds });
    }
  }

  /** The account's language (`usr_profile.language`), or the requested one for a new number (§4.5). */
  private async languageFor(phoneHmac: Buffer, requested: Language): Promise<Language> {
    const [row] = await this.db.query(languageByPhone, phoneHmac);
    const stored = row?.language;
    return stored !== undefined && (LANGUAGES as readonly string[]).includes(stored)
      ? (stored as Language)
      : requested;
  }
}
