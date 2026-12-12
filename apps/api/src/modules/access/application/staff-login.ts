// Staff sign-in with OTP + TOTP (access spec §6.1, §4.1, §4.2, §4.6; schema §3.3; ADMIN-001, PD-02):
// - `requestOtp`: a STAFF_LOGIN code to an ACTIVE staff number; any other number gets the same body with a random
//   challenge id, no row and no send (the controller pads every answer to OTP_REQUEST_MIN_MS).
// - `verify`: one transaction — consume the OTP, then check the TOTP against the decrypted secret (±1 step, never
//   a step already used), then the session. A wrong TOTP rolls back to the savepoint, so the OTP is not consumed,
//   and the after-rollback hook counts one OTP attempt (`TOTP_INVALID`). Without an enrolled authenticator the OTP
//   is consumed and the answer is `TOTP_ENROLMENT_REQUIRED` with a step token and a new secret's otpauth URI.
// - `enrol`: the step token and the first code confirm the enrolment and sign in.
// Enrolment is allowed only within TOTP_ENROLMENT_WINDOW_HOURS of the first role grant (or the seed; OP-14 (a)).
// A seeded secret (§6.3) is confirmed by the first code sent to `verify`. Every sign-in, failure and enrolment
// is audited (actor STAFF once the OTP names the staff member, else SYSTEM; no personal data).
import {
  type Actor,
  type ErrorCode,
  normalizePhoneE164,
  type StaffOtpChallenge,
  type StaffVerifyRequest,
  SYSTEM_ACTOR_ID,
  TOTP_ENROLMENT_WINDOW_HOURS,
  TOTP_STAFF_RATE_LIMIT,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { Audit } from '../../../platform/audit/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Idempotency } from '../../../platform/idempotency/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import { countWrongAttempt } from '../infrastructure/otp-challenge.sql.js';
import {
  consumedStaffChallenge,
  recordStaffLogin,
  staffByPhone,
  staffById,
  staffChallengeOwner,
  type StaffUserRow,
  storeTotpSecret,
} from '../infrastructure/staff.sql.js';
import { OtpIssuer } from './otp-issuer.js';
import { OtpVerifier } from './otp-verifier.js';
import { type ClientMeta, type OpenSession, Sessions } from './sessions.js';
import { Tokens } from './tokens.js';
import { checkTotp, newTotpSecret, totpSecretContext, totpUri } from './totp.js';

const STAFF_REF = /^staff:([0-9a-f-]{36})$/;
const HOUR_MS = 60 * 60 * 1000;
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };

/** `context_ref` of a STAFF_LOGIN challenge (access spec §4.4). */
export const staffContextRef = (staffUserId: string): string => `staff:${staffUserId}`;

export type StaffVerifyResult =
  | { readonly kind: 'SESSION'; readonly session: OpenSession }
  | { readonly kind: 'ENROL'; readonly stepToken: string; readonly otpauthUri: string };

@Injectable()
export class StaffLogin {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly audit: Audit,
    private readonly rateLimiter: RateLimiter,
    private readonly issuer: OtpIssuer,
    private readonly verifier: OtpVerifier,
    private readonly sessions: Sessions,
    private readonly tokens: Tokens,
  ) {}

  /**
   * §6.1 step 1 with the §4.1 rules. Every number takes the send budgets first and an unknown or DISABLED number
   * also a resend cooldown of its own (`otp:staff-cooldown:<blind index>`), so a known and an unknown number answer
   * alike, also when refused.
   */
  async requestOtp(phoneInput: string, ip: string): Promise<StaffOtpChallenge> {
    const phone = normalizePhoneE164(phoneInput);
    const ipHmac = this.crypto.blindIndex('RATE_LIMIT', ip);
    await this.issuer.takeBudget({ phone, ipHmac });
    const [staff] = await this.db.query(staffByPhone, this.crypto.blindIndex('PHONE', phone));
    if (staff?.status !== 'ACTIVE') {
      const cooldown = await this.config.get('CFG-OTP-RESEND-COOLDOWN');
      const subject = this.crypto.blindIndex('RATE_LIMIT', phone).toString('hex');
      await this.rateLimiter.take(`otp:staff-cooldown:${subject}`, {
        capacity: 1,
        refillPerSecond: 1 / cooldown,
      });
      const now = this.clock.now();
      const ttlMinutes = await this.config.get('CFG-OTP-TTL');
      return {
        challengeId: uuidv7({ msecs: now.getTime() }),
        expiresAt: new Date(now.getTime() + ttlMinutes * 60_000).toISOString(),
      };
    }
    const issued = await this.issuer.issue({
      phone,
      purpose: 'STAFF_LOGIN',
      language: 'en',
      userId: null,
      contextRef: staffContextRef(staff.id),
      ipHmac,
      budgetTaken: true,
    });
    return { challengeId: issued.challengeId, expiresAt: issued.expiresAt };
  }

  /** §6.1 step 2 (and step 3 without an enrolled authenticator). */
  async verify(request: StaffVerifyRequest, meta: ClientMeta): Promise<StaffVerifyResult> {
    await this.verifier.takeVerifyLimit(meta.ip);
    if (request.totp !== undefined) await this.takeTotpLimitFor(request.challengeId);
    return this.verifier.verifyExempt(async (): Promise<StaffVerifyResult> => {
      const now = this.clock.now();
      let contextRef: string | null;
      try {
        ({ contextRef } = await this.verifier.consume({
          challengeId: request.challengeId,
          code: request.code,
          purposes: ['STAFF_LOGIN'],
        }));
      } catch (error) {
        if (error instanceof DomainError) {
          this.auditFailure(SYSTEM, error.code, challengeEntity(request.challengeId));
        }
        throw error;
      }
      const staff = await this.lockStaff(staffIdOf(contextRef));
      const actor: Actor = { type: 'STAFF', id: staff.id };
      if (staff.status !== 'ACTIVE') {
        // Disabled after the code was sent: the same answer as an unknown challenge.
        this.auditFailure(actor, 'OTP_INVALID');
        throw new DomainError('OTP_INVALID');
      }
      if (staff.totp_enrolled_at === null) {
        this.requireEnrolmentWindow(staff, actor, now);
        if (request.totp !== undefined && staff.totp_secret_enc !== null) {
          // A seeded secret (§6.3): its first code confirms the enrolment.
          const session = await this.signIn(staff, request.totp, meta, {
            enrol: true,
            challengeId: request.challengeId,
          });
          return { kind: 'SESSION', session };
        }
        return this.startEnrolment(staff, request.challengeId, now);
      }
      const session = await this.signIn(staff, request.totp ?? '', meta, {
        enrol: false,
        challengeId: request.challengeId,
      });
      return { kind: 'SESSION', session };
    });
  }

  /** §6.1 step 3: confirms the first code of the new secret and signs in. */
  async enrol(stepToken: string, totp: string, meta: ClientMeta): Promise<OpenSession> {
    const claims = await this.tokens.verifyStep(stepToken, 'TOTP_ENROLMENT');
    if (claims === null) throw new DomainError('UNAUTHENTICATED');
    await this.rateLimiter.take(`totp:staff:${claims.sub}`, TOTP_STAFF_RATE_LIMIT);
    return this.verifier.verifyExempt(async () => {
      const now = this.clock.now();
      const staff = await this.lockStaff(claims.sub);
      const actor: Actor = { type: 'STAFF', id: staff.id };
      const [challenge] = await this.db.query(
        consumedStaffChallenge,
        claims.chal,
        staffContextRef(staff.id),
      );
      if (
        staff.status !== 'ACTIVE' ||
        staff.totp_enrolled_at !== null ||
        staff.totp_secret_enc === null ||
        challenge === undefined
      ) {
        // Already enrolled (the step token was used), disabled, or not this staff member's sign-in.
        this.auditFailure(actor, 'UNAUTHENTICATED');
        throw new DomainError('UNAUTHENTICATED');
      }
      this.requireEnrolmentWindow(staff, actor, now);
      return this.signIn(staff, totp, meta, { enrol: true, challengeId: null });
    });
  }

  /** `totp:staff:<id>` (§4.6), in its own transaction before the verify; the id comes from the challenge. */
  private async takeTotpLimitFor(challengeId: string): Promise<void> {
    if (!isUuid(challengeId)) return;
    const [row] = await this.db.query(staffChallengeOwner, challengeId);
    const match = STAFF_REF.exec(row?.context_ref ?? '');
    if (match?.[1] !== undefined) {
      await this.rateLimiter.take(`totp:staff:${match[1]}`, TOTP_STAFF_RATE_LIMIT);
    }
  }

  private async lockStaff(staffUserId: string): Promise<StaffUserRow> {
    await this.db.lockSet([{ table: 'idn_staff_user', keys: [staffUserId] }]);
    const [staff] = await this.db.query(staffById, staffUserId);
    if (staff === undefined) throw new Error(`STAFF_LOGIN challenge names an unknown staff user`);
    return staff;
  }

  /** OP-14 (a): enrolment only within the window after the first role grant (or the seed). */
  private requireEnrolmentWindow(staff: StaffUserRow, actor: Actor, now: Date): void {
    const start = staff.first_granted_at;
    if (start === null || now.getTime() - start.getTime() > TOTP_ENROLMENT_WINDOW_HOURS * HOUR_MS) {
      this.auditFailure(actor, 'FORBIDDEN', undefined, 'TOTP_ENROLMENT_WINDOW');
      throw new DomainError('FORBIDDEN');
    }
  }

  private async startEnrolment(
    staff: StaffUserRow,
    challengeId: string,
    now: Date,
  ): Promise<StaffVerifyResult> {
    const secret = newTotpSecret();
    await this.db.execute(
      storeTotpSecret,
      staff.id,
      now,
      await this.crypto.encrypt(secret, totpSecretContext(staff.id)),
    );
    const step = await this.tokens.signStep({
      sub: staff.id,
      purpose: 'TOTP_ENROLMENT',
      chal: challengeId.toLowerCase(),
    });
    await this.audit.record({
      action: 'STAFF_TOTP_ENROLMENT_STARTED',
      entityType: 'idn_staff_user',
      entityId: staff.id,
      actor: { type: 'STAFF', id: staff.id },
      after: { totpEnrolled: false },
    });
    return { kind: 'ENROL', stepToken: step.token, otpauthUri: totpUri(secret, staff.id) };
  }

  /**
   * The TOTP check and the session. A wrong or replayed code: `TOTP_INVALID`; after the rollback one attempt is
   * counted on the OTP challenge (`challengeId`, verify only) and the failure is audited.
   */
  private async signIn(
    staff: StaffUserRow,
    code: string,
    meta: ClientMeta,
    options: { readonly enrol: boolean; readonly challengeId: string | null },
  ): Promise<OpenSession> {
    const now = this.clock.now();
    const actor: Actor = { type: 'STAFF', id: staff.id };
    const step =
      staff.totp_secret_enc === null
        ? null
        : checkTotp(
            await this.crypto.decrypt(
              Buffer.from(staff.totp_secret_enc),
              totpSecretContext(staff.id),
            ),
            code,
            now,
            staff.totp_last_step === null ? null : BigInt(staff.totp_last_step),
          );
    if (step === null) {
      const { challengeId } = options;
      if (challengeId !== null) {
        Idempotency.afterRollback(async () => {
          await this.db.execute(countWrongAttempt, challengeId.toLowerCase(), now);
        });
      }
      this.auditFailure(actor, 'TOTP_INVALID');
      throw new DomainError('TOTP_INVALID');
    }
    await this.db.execute(recordStaffLogin, staff.id, now, step.toString(), options.enrol);
    const session = await this.sessions.create({ type: 'STAFF', id: staff.id }, meta);
    if (options.enrol) {
      await this.audit.record({
        action: 'STAFF_TOTP_ENROLLED',
        entityType: 'idn_staff_user',
        entityId: staff.id,
        actor,
        before: { totpEnrolled: false },
        after: { totpEnrolled: true },
      });
    }
    await this.audit.record({
      action: 'STAFF_LOGIN',
      entityType: 'idn_staff_user',
      entityId: staff.id,
      actor,
      after: { sessionId: session.sessionId, roles: session.roles ?? [] },
    });
    return session;
  }

  /** A failed sign-in step, audited after the rollback so the row survives the 4xx (§6.1 step 4). */
  private auditFailure(
    actor: Actor,
    code: ErrorCode,
    entity: { readonly type: string; readonly id: string | null } = {
      type: 'idn_staff_user',
      id: actor.type === 'STAFF' ? actor.id : null,
    },
    reasonCode: string = code,
  ): void {
    Idempotency.afterRollback(() =>
      this.audit.record({
        action: 'STAFF_LOGIN_FAILED',
        entityType: entity.type,
        entityId: entity.id,
        reasonCode,
        actor,
      }),
    );
  }
}

function staffIdOf(contextRef: string | null): string {
  const match = STAFF_REF.exec(contextRef ?? '');
  if (match?.[1] === undefined)
    throw new Error('STAFF_LOGIN challenge without a staff context_ref');
  return match[1];
}

function challengeEntity(challengeId: string): { type: string; id: string | null } {
  return { type: 'idn_otp_challenge', id: isUuid(challengeId) ? challengeId.toLowerCase() : null };
}
