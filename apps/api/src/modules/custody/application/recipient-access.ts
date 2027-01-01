// Recipient access (custody spec §10; arch §9.3; HAND-006, PD-03, PD-12; P6-07). The recipient has no account: a
// 256-bit link token scopes every request to one delivery, and a recipient OTP to the phone stored on the shipment
// opens a session on a device (cookie `gp_rs`, bound to the token's path). Pieces:
// - `RecipientLinkResolver`: the kernel `RecipientResolver` port — rate limit per client IP, then token → delivery
//   (SHA-256 lookup); unknown and expired links are the same null (the generic answer).
// - `RecipientOtps`: the supersede pattern of `idn_otp_challenge` on `cur_recipient_otp` (cooldown, per-delivery rate,
//   attempts and lock, a wrong guess counted after the 4xx rollback); the code is sent after the commit through the
//   kernel messaging port and never stored, logged or put in an event.
// - `RecipientSessions`: create on a verified `VIEW` OTP; `resolve(token, cookie)` is the guard contract (§10.1).
// - `RecipientReports`: §10.6 (`LOST_CLAIM_TOO_EARLY`, OP-9), `custody.recipient.report_submitted`, and the read
//   `CustodyReports.get` (OP-7).
// - `RecipientOtpDelivery`: a FAILED delivery report is recorded on the OTP (platform spec §14.8, OP-10).
import type { IncomingMessage } from 'node:http';
import {
  type Actor,
  CLAIM_REPORT_TYPES,
  DELIVERY_AGGREGATE,
  type EventPayload,
  RECIPIENT_REPORT_RATE_LIMIT,
  RECIPIENT_SESSION_COOKIE,
  RECIPIENT_TOKEN_BYTES,
  RECIPIENT_TOKEN_RATE_LIMIT,
  type RecipientOtpPurpose,
  type RecipientReportRequest,
  type RecipientReportType,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { RecipientResolver } from '../../../platform/authz/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db, sqlStateOf } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Idempotency } from '../../../platform/idempotency/index.js';
import { Messaging } from '../../../platform/messaging/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { OnEvent, Outbox } from '../../../platform/outbox/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import { ShipmentCommands } from '../../shipments/contracts/index.js';
import type { DeliveryRow } from '../infrastructure/delivery.sql.js';
import {
  consumeRecipientOtp,
  countWrongRecipientOtp,
  deliveryByTokenHash,
  insertRecipientOtp,
  insertRecipientReport,
  insertRecipientSession,
  latestRecipientOtp,
  liveRecipientSession,
  markRecipientOtpDeliveryFailed,
  openRecipientOtp,
  recipientOtpById,
  type RecipientOtpRow,
  recipientOtpsSince,
  recipientReportById,
  supersedeRecipientOtp,
} from '../infrastructure/recipient.sql.js';
import { recipientTokenHash } from './deliveries.js';

/** A recipient token: 32 CSPRNG bytes in base64url without padding (custody spec §4.4). */
const TOKEN = new RegExp(`^[A-Za-z0-9_-]{${String(Math.ceil((RECIPIENT_TOKEN_BYTES * 4) / 3))}}$`);
/** A session secret: 32 random bytes in base64url (43 characters). */
const SESSION_SECRET = /^[A-Za-z0-9_-]{43}$/;
const SESSION_SECRET_BYTES = 32;
const OTP_CODE = /^\d{6}$/;
const OTP_DIGITS = 6;
const UNIQUE_VIOLATION = '23505';
const RECIPIENT_PREFIX = '/api/v1/recipient/';

/** The path every recipient route lives under, and the recipient session cookie's `Path` (arch §9.3 step 3). */
export const recipientPath = (token: string): string => `${RECIPIENT_PREFIX}${token}`;

/** The `{token}` of a `/api/v1/recipient/{token}/…` request, or null. */
export function tokenOfRequest(req: IncomingMessage & { originalUrl?: string }): string | null {
  const path = (req.originalUrl ?? req.url ?? '').split('?')[0] ?? '';
  if (!path.startsWith(RECIPIENT_PREFIX)) return null;
  const token = path.slice(RECIPIENT_PREFIX.length).split('/')[0] ?? '';
  return token === '' ? null : decodeURIComponent(token);
}

/** The value of cookie `name` in a `Cookie` header, if present. */
export function cookieOf(
  req: IncomingMessage,
  name = RECIPIENT_SESSION_COOKIE,
): string | undefined {
  const header = req.headers.cookie;
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** The recipient actor of a delivery (schema §1.2: RECIPIENT uses the delivery id). */
export const recipientActor = (deliveryId: string): Actor => ({
  type: 'RECIPIENT',
  id: deliveryId,
});

/** The client address as Express resolves it (`req.ip`, behind the trusted proxies). */
function clientIp(req: IncomingMessage & { readonly ip?: string }): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

/** Link lookups: the one place that turns a token into a delivery. */
@Injectable()
export class RecipientLinks {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** The delivery of a live link; null for a malformed, unknown or expired one (never told apart, arch §9.3). */
  async find(token: string): Promise<DeliveryRow | null> {
    if (!TOKEN.test(token)) return null;
    const [row] = await this.db.query(deliveryByTokenHash, recipientTokenHash(token));
    if (row === undefined) return null;
    const expires = row.recipient_link_expires_at;
    if (expires !== null && expires.getTime() <= this.clock.now().getTime()) return null;
    return row;
  }
}

const resolvedLinks = new WeakMap<IncomingMessage, DeliveryRow>();

/** The delivery the kernel resolved for this request (after `RecipientLinkResolver`). */
export function recipientLinkOf(req: IncomingMessage): DeliveryRow | undefined {
  return resolvedLinks.get(req);
}

/**
 * The kernel `RecipientResolver` (custody spec §10, §10.1): `recipient-token:ip:<ipHmac>` (`RECIPIENT_TOKEN_RATE_LIMIT`)
 * is taken before the lookup — also for malformed tokens — so guessing tokens is throttled per address.
 */
@Injectable()
export class RecipientLinkResolver extends RecipientResolver {
  constructor(
    private readonly links: RecipientLinks,
    private readonly crypto: Crypto,
    private readonly rateLimiter: RateLimiter,
  ) {
    super();
  }

  async resolve(req: IncomingMessage): Promise<Actor | null> {
    const ipHmac = this.crypto.blindIndex('RATE_LIMIT', clientIp(req)).toString('hex');
    await this.rateLimiter.take(`recipient-token:ip:${ipHmac}`, RECIPIENT_TOKEN_RATE_LIMIT);
    const token = tokenOfRequest(req);
    const row = token === null ? null : await this.links.find(token);
    if (row === null) return null;
    resolvedLinks.set(req, row);
    return recipientActor(row.id);
  }
}

/** What the recipient guard contract returns (custody spec §10.1). */
export interface RecipientSession {
  readonly deliveryId: string;
  readonly bookingId: string;
  readonly sessionId: string;
}

@Injectable()
export class RecipientSessions {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly links: RecipientLinks,
  ) {}

  /**
   * `RecipientAccess.resolve(token, sessionCookie)` (custody spec §10.1): the session only when the link is live and the
   * cookie's session belongs to this link's delivery and is not revoked (HAND-006 AC 1); null otherwise.
   */
  async resolve(token: string, cookie: string | undefined): Promise<RecipientSession | null> {
    if (cookie === undefined || !SESSION_SECRET.test(cookie)) return null;
    const delivery = await this.links.find(token);
    if (delivery === null) return null;
    const [session] = await this.db.query(
      liveRecipientSession,
      this.crypto.blindIndex('RECIPIENT_SESSION', cookie),
      delivery.id,
    );
    if (session === undefined) return null;
    return { deliveryId: delivery.id, bookingId: delivery.booking_id, sessionId: session.id };
  }

  /**
   * §10.2 step 2: a new session on the caller's transaction; returns the `Set-Cookie` value. Only the secret's blind
   * index is stored; the secret goes only into the cookie (never into the body, so the idempotency store never holds it).
   */
  async create(deliveryId: string, token: string, userAgent: string | undefined): Promise<string> {
    const now = this.clock.now();
    const secret = this.crypto.randomToken(SESSION_SECRET_BYTES);
    await this.db.execute(
      insertRecipientSession,
      uuidv7({ msecs: now.getTime() }),
      now,
      deliveryId,
      this.crypto.blindIndex('RECIPIENT_SESSION', secret),
      userAgent === undefined
        ? null
        : this.crypto.blindIndex('RECIPIENT_SESSION', `device:${userAgent}`),
    );
    const maxAge = (await this.config.get('CFG-RECIPIENT-LINK-TTL')) * 24 * 60 * 60;
    return `${RECIPIENT_SESSION_COOKIE}=${secret}; Max-Age=${String(maxAge)}; Path=${recipientPath(token)}; HttpOnly; Secure; SameSite=Strict`;
  }
}

/** The result of an OTP send (§10.2 step 1). */
export interface RecipientOtpSent {
  readonly otpId: string;
  readonly resendAfterSeconds: number;
  readonly maskedPhone: string;
}

@Injectable()
export class RecipientOtps {
  private readonly logger = new Logger('CustodyRecipient');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly messaging: Messaging,
    private readonly metrics: Metrics,
    private readonly shipments: ShipmentCommands,
  ) {}

  /**
   * §10.2 step 1 / §10.5 step 1, outside any transaction: `CFG-OTP-RATE-LIMIT` per delivery, the resend cooldown,
   * supersede + insert in one transaction, then the phone (`shipments.getRecipientContact`, logged with purpose
   * `recipient-otp:<otpId>`; sender-as-recipient through access, OP-14), the platform OTP budgets and one WhatsApp
   * authentication-template send. A failed send → `delivery_failed_at`, `503 OTP_NOT_SENT`.
   */
  async issue(
    delivery: DeliveryRow,
    purpose: RecipientOtpPurpose,
    ip: string,
  ): Promise<RecipientOtpSent> {
    if (this.db.inTransaction()) {
      throw new Error(
        'a recipient OTP is issued outside a transaction: the code is sent after the commit',
      );
    }
    const ttlMinutes = await this.config.get('CFG-OTP-TTL');
    const maxAttempts = await this.config.get('CFG-OTP-MAX-ATTEMPTS');
    const cooldownSeconds = await this.config.get('CFG-OTP-RESEND-COOLDOWN');
    const rate = await this.config.get('CFG-OTP-RATE-LIMIT');
    const otpId = uuidv7({ msecs: this.clock.now().getTime() });
    const code = this.crypto.randomCode(OTP_DIGITS);

    const create = (): Promise<void> =>
      this.db.tx(async () => {
        const now = this.clock.now();
        const windowMs = rate.windowMinutes * 60_000;
        const [recent] = await this.db.query(
          recipientOtpsSince,
          delivery.id,
          new Date(now.getTime() - windowMs),
        );
        if ((recent?.n ?? 0) >= rate.max) {
          throw new DomainError('RATE_LIMITED', { retryAfterSeconds: Math.ceil(windowMs / 1000) });
        }
        const [open] = await this.db.query(openRecipientOtp, delivery.id, purpose);
        if (open !== undefined) {
          const waitMs = open.created_at.getTime() + cooldownSeconds * 1000 - now.getTime();
          if (waitMs > 0) {
            throw new DomainError('RATE_LIMITED', { retryAfterSeconds: Math.ceil(waitMs / 1000) });
          }
        }
        await this.db.execute(supersedeRecipientOtp, delivery.id, purpose, now);
        await this.db.execute(
          insertRecipientOtp,
          otpId,
          now,
          delivery.id,
          purpose,
          this.crypto.otpHash(code, otpId),
          new Date(now.getTime() + ttlMinutes * 60_000),
          maxAttempts,
        );
      });
    try {
      await create();
    } catch (error) {
      // Two requests at once: the retry sees the other request's OTP inside the cooldown.
      if (sqlStateOf(error) !== UNIQUE_VIOLATION) throw error;
      await create();
    }

    const contact = await this.shipments.getRecipientContact(
      delivery.shipment_id,
      { type: 'SYSTEM', id: SYSTEM_ACTOR_ID },
      `recipient-otp:${otpId}`,
    );
    const phone = contact?.phoneE164 ?? null;
    if (phone === null) return this.notSent(otpId, purpose, 'NO_PHONE', cooldownSeconds);
    const budget = await this.messaging.otpBudget.take({
      phone,
      ipHmac: this.crypto.blindIndex('RATE_LIMIT', ip),
    });
    if (!budget.ok) {
      throw new DomainError('RATE_LIMITED', { retryAfterSeconds: budget.retryAfterSeconds });
    }
    // The recipient has no account and no language choice: English (Hindi only from a native speaker).
    const result = await this.messaging.sendAuthCode({
      to: phone,
      code,
      language: 'en',
      subject: { type: 'cur_recipient_otp', id: otpId },
    });
    if (!result.ok && result.failure !== 'SUPPRESSED_ALPHA') {
      return this.notSent(otpId, purpose, result.failure, cooldownSeconds);
    }
    this.metrics.emit('custody.recipient.otp_sent_total', 1, 'Count', { outcome: 'SENT', purpose });
    return { otpId, resendAfterSeconds: cooldownSeconds, maskedPhone: `••••${phone.slice(-4)}` };
  }

  /**
   * §10.2 step 2 / §10.5 step 2, on the idempotent request's transaction: the atomic consume of the delivery's open OTP
   * of `purpose` (or the named one). Errors: `OTP_INVALID` (none, superseded, another delivery's, or a wrong code with
   * `attemptsLeft`), `OTP_EXPIRED`, `OTP_ALREADY_USED`, `OTP_LOCKED`. A wrong code is counted after the rollback.
   */
  async consume(
    deliveryId: string,
    purpose: RecipientOtpPurpose,
    otpId: string | null,
    code: string,
  ): Promise<void> {
    if (!this.db.inTransaction())
      throw new Error('recipient OTP consume runs inside a transaction');
    if (!OTP_CODE.test(code) || (otpId !== null && !isUuid(otpId))) {
      throw new DomainError('OTP_INVALID');
    }
    const now = this.clock.now();
    let target: RecipientOtpRow | undefined;
    if (otpId === null) {
      [target] = await this.db.query(openRecipientOtp, deliveryId, purpose);
      target ??= (await this.db.query(latestRecipientOtp, deliveryId, purpose))[0];
    } else {
      [target] = await this.db.query(recipientOtpById, otpId.toLowerCase(), deliveryId, purpose);
    }
    if (target === undefined) throw new DomainError('OTP_INVALID');
    const [consumed] = await this.db.query(
      consumeRecipientOtp,
      target.id,
      now,
      this.crypto.otpHash(code, target.id),
    );
    if (consumed !== undefined) return;

    if (target.superseded_at !== null) throw new DomainError('OTP_INVALID');
    if (target.expires_at.getTime() <= now.getTime()) throw new DomainError('OTP_EXPIRED');
    if (target.consumed_at !== null) throw new DomainError('OTP_ALREADY_USED');
    if (target.locked_at !== null || target.attempts >= target.max_attempts) {
      throw new DomainError('OTP_LOCKED');
    }
    const id = target.id;
    Idempotency.afterRollback(async () => {
      await this.db.execute(countWrongRecipientOtp, id, now);
    });
    const attemptsLeft = target.max_attempts - (target.attempts + 1);
    if (attemptsLeft <= 0) throw new DomainError('OTP_LOCKED');
    throw new DomainError('OTP_INVALID', { attemptsLeft });
  }

  private async notSent(
    otpId: string,
    purpose: RecipientOtpPurpose,
    failure: string,
    cooldownSeconds: number,
  ): Promise<never> {
    // The OTP stays open; the recipient may resend after the cooldown.
    await this.db.tx(() =>
      this.db.execute(markRecipientOtpDeliveryFailed, otpId, this.clock.now()),
    );
    this.metrics.emit('custody.recipient.otp_sent_total', 1, 'Count', {
      outcome: failure,
      purpose,
    });
    this.logger.warn({ msg: 'recipient OTP not sent', otpId, purpose, failure });
    throw new DomainError('OTP_NOT_SENT', { resendAfterSeconds: cooldownSeconds });
  }
}

/** `custody.record-recipient-otp-delivery` (platform spec §14.8, OP-10): a FAILED report lands on the OTP row. */
@Injectable()
export class RecipientOtpDelivery {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  @OnEvent('platform.message.delivery_reported', {
    handler: 'custody.record-recipient-otp-delivery',
  })
  async handle(payload: EventPayload<'platform.message.delivery_reported'>): Promise<void> {
    if (payload.subjectType !== 'cur_recipient_otp' || payload.status !== 'FAILED') return;
    await this.db.execute(markRecipientOtpDeliveryFailed, payload.subjectId, this.clock.now());
  }
}

/** `CustodyReports.get(reportId)` (custody spec §19.1, OP-7): the report with its description decrypted. */
export interface RecipientReportView {
  readonly reportId: string;
  readonly deliveryId: string;
  readonly type: RecipientReportType;
  readonly description: string;
  readonly claimedAmountPaise: number | null;
  readonly createdAt: Date;
}

/** AAD of a recipient report description (custody spec §2.1). */
export const recipientReportAad = (reportId: string): string =>
  `cur_recipient_report.description_enc:${reportId}`;

const HOUR_MS = 60 * 60_000;

@Injectable()
export class RecipientReports {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly rateLimiter: RateLimiter,
  ) {}

  /** `recipient-report:delivery:<id>` (`RECIPIENT_REPORT_RATE_LIMIT`), before the report's transaction. */
  takeLimit(deliveryId: string): Promise<void> {
    return this.rateLimiter.take(
      `recipient-report:delivery:${deliveryId.toLowerCase()}`,
      RECIPIENT_REPORT_RATE_LIMIT,
    );
  }

  /**
   * §10.6 on the idempotent request's transaction. 1. `NOT_DELIVERED` before the delivery deadline (OP-9:
   * `expected_arrival_at` now) + `CFG-LOST-CLAIM-GRACE` → `LOST_CLAIM_TOO_EARLY { reportableFrom }`, nothing stored.
   * 2. The report (description encrypted) and `custody.recipient.report_submitted` (no text). `withinClaimWindow`: a
   * claim type while the delivery is not terminal, or within `CFG-DISPUTE-WINDOW` (a cash report:
   * `CFG-CASH-DISPUTE-MINUTES`) of `terminal_at`.
   */
  async submit(
    delivery: DeliveryRow,
    sessionId: string,
    body: RecipientReportRequest,
  ): Promise<{ reportId: string }> {
    return this.db.tx(async () => {
      const now = this.clock.now();
      if (body.type === 'NOT_DELIVERED') {
        const graceHours = await this.config.get('CFG-LOST-CLAIM-GRACE');
        const reportableFrom = new Date(
          delivery.expected_arrival_at.getTime() + graceHours * HOUR_MS,
        );
        if (now.getTime() < reportableFrom.getTime()) {
          throw new DomainError('LOST_CLAIM_TOO_EARLY', {
            reportableFrom: reportableFrom.toISOString(),
          });
        }
      }
      const isClaimType = (CLAIM_REPORT_TYPES as readonly string[]).includes(body.type);
      let withinClaimWindow = false;
      if (isClaimType) {
        if (delivery.terminal_at === null) {
          withinClaimWindow = true;
        } else {
          const windowMs =
            body.type === 'CASH'
              ? (await this.config.get('CFG-CASH-DISPUTE-MINUTES')) * 60_000
              : (await this.config.get('CFG-DISPUTE-WINDOW')) * HOUR_MS;
          withinClaimWindow = now.getTime() <= delivery.terminal_at.getTime() + windowMs;
        }
      }
      const reportId = uuidv7({ msecs: now.getTime() });
      await this.db.execute(
        insertRecipientReport,
        reportId,
        now,
        delivery.id,
        sessionId,
        body.type,
        await this.crypto.encrypt(
          Buffer.from(body.description, 'utf8'),
          recipientReportAad(reportId),
        ),
        body.claimedAmountPaise ?? null,
      );
      await this.outbox.emit({
        name: 'custody.recipient.report_submitted',
        aggregateType: DELIVERY_AGGREGATE,
        aggregateId: delivery.id,
        payload: {
          reportId,
          deliveryId: delivery.id,
          bookingId: delivery.booking_id,
          type: body.type,
          isClaimType,
          withinClaimWindow,
        },
      });
      this.metrics.emit('custody.recipient.report_total', 1, 'Count', { type: body.type });
      return { reportId };
    });
  }

  /** `CustodyReports.get(reportId)`: null for an unknown id. */
  async get(reportId: string): Promise<RecipientReportView | null> {
    if (!isUuid(reportId)) return null;
    const [row] = await this.db.query(recipientReportById, reportId);
    if (row === undefined) return null;
    const description = await this.crypto.decrypt(
      Buffer.from(row.description_enc),
      recipientReportAad(row.id),
    );
    return {
      reportId: row.id,
      deliveryId: row.delivery_id,
      type: row.type,
      description: description.toString('utf8'),
      claimedAmountPaise: row.claimed_amount_paise,
      createdAt: row.created_at,
    };
  }
}
