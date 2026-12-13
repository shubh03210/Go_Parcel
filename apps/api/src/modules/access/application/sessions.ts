// Session store (access spec §3.4, §5.2, §5.3; schema §3.2; arch §8.1): create, refresh with rotation, reuse
// detection, logout, logout-all and `revokeAll`, for users and staff alike (`idn_session.subject_type`). Staff
// login and the staff routes are P2-05; they use this store unchanged.
//
// Refresh tokens are 256 random bits, base64url, only in the cookie; the database keeps only
// `blindIndex(SESSION, token)` (access spec OP-8). Every write runs on the caller's transaction when there is
// one (`db.tx` joins).
import { createHash } from 'node:crypto';
import {
  type SessionRevokeReason,
  type SessionSubjectType,
  STAFF_ROLES,
  STAFF_SESSION_MAX_HOURS,
  type StaffRole,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { Outbox } from '../../../platform/outbox/index.js';
import {
  activeStaffRoles,
  insertSession,
  revokeFamily,
  revokeStaffSessions,
  revokeUserSessions,
  rotateSession,
  type SessionRow,
  sessionByRefreshHmac,
  staffUserStatus,
  touchLastSeen,
} from '../infrastructure/session.sql.js';
import { SessionCache } from './session-cache.js';

/** 32 random bytes in base64url without padding. */
const REFRESH_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SessionSubject {
  readonly type: SessionSubjectType;
  readonly id: string;
}

/** Where a session was created or refreshed from; stored only as hashes. */
export interface ClientMeta {
  readonly ip: string;
  readonly userAgent?: string | undefined;
}

/** A session row just created or rotated, with the refresh token for the cookie (never stored). */
export interface OpenSession {
  readonly sessionId: string;
  readonly familyId: string;
  readonly subject: SessionSubject;
  readonly refreshToken: string;
  readonly absoluteExpiresAt: Date;
  /** STAFF only: active role grants, re-read on every refresh (access spec §6.2). */
  readonly roles?: readonly StaffRole[];
}

export type RefreshOutcome =
  | { readonly kind: 'ROTATED'; readonly session: OpenSession }
  /** Unknown, revoked or expired token, or a DISABLED staff user: 401, cookie cleared. */
  | { readonly kind: 'REFUSED' }
  /** A rotated token presented again: the family was revoked (`REUSE`) and the event emitted. */
  | { readonly kind: 'REUSE' };

@Injectable()
export class Sessions {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly outbox: Outbox,
    private readonly cache: SessionCache,
  ) {}

  /** A new session in a new family (§5.2 "Create"). */
  async create(subject: SessionSubject, meta: ClientMeta): Promise<OpenSession> {
    const now = this.clock.now();
    const idleMs = await this.idleMs(subject.type);
    const maxMs =
      subject.type === 'USER'
        ? (await this.config.get('CFG-SESSION-MAX')) * DAY_MS
        : STAFF_SESSION_MAX_HOURS * 60 * 60 * 1000;
    const absolute = new Date(now.getTime() + maxMs);
    return this.db.tx(async () => {
      const session = await this.insert(subject, meta, {
        familyId: uuidv7({ msecs: now.getTime() }),
        parentId: null,
        now,
        idleExpiresAt: new Date(Math.min(now.getTime() + idleMs, absolute.getTime())),
        absoluteExpiresAt: absolute,
      });
      if (subject.type === 'USER') await this.db.execute(touchLastSeen, subject.id, now);
      return {
        ...session,
        ...(subject.type === 'STAFF' ? { roles: await this.staffRoles(subject.id) } : {}),
      };
    });
  }

  /**
   * Refresh with rotation (§5.2; schema §3.2) of a `subjectType` session: one transaction. A REUSE outcome has already revoked the family
   * and emitted `access.session.reuse_detected` when this returns, and commits with the caller's transaction.
   */
  async refresh(
    refreshToken: string,
    subjectType: SessionSubjectType,
    meta: ClientMeta,
  ): Promise<RefreshOutcome> {
    if (!REFRESH_TOKEN.test(refreshToken)) return { kind: 'REFUSED' };
    const hmac = this.crypto.blindIndex('SESSION', refreshToken);
    return this.db.tx(async (): Promise<RefreshOutcome> => {
      const now = this.clock.now();
      const [row] = await this.db.query(sessionByRefreshHmac, hmac);
      if (row === undefined || row.revoked_at !== null) return { kind: 'REFUSED' };
      // Each surface refreshes only its own subject type (user route: USER; admin route: STAFF, P2-05).
      if (row.subject_type !== subjectType) return { kind: 'REFUSED' };
      const subject = subjectOf(row);
      if (row.rotated_at !== null) return this.reuse(row, subject, now);
      if (
        row.idle_expires_at.getTime() <= now.getTime() ||
        row.absolute_expires_at.getTime() <= now.getTime()
      ) {
        return { kind: 'REFUSED' };
      }
      let roles: readonly StaffRole[] | undefined;
      if (subject.type === 'STAFF') {
        const [staff] = await this.db.query(staffUserStatus, subject.id);
        if (staff?.status !== 'ACTIVE') return { kind: 'REFUSED' };
        roles = await this.staffRoles(subject.id);
      }
      // Only the family's open row may rotate; a concurrent refresh that got there first makes this reuse.
      const rotated = await this.db.execute(rotateSession, row.id, now);
      if (rotated === 0) return this.reuse(row, subject, now);
      const idleMs = await this.idleMs(subject.type);
      const session = await this.insert(subject, meta, {
        familyId: row.family_id,
        parentId: row.id,
        now,
        idleExpiresAt: new Date(
          Math.min(now.getTime() + idleMs, row.absolute_expires_at.getTime()),
        ),
        absoluteExpiresAt: row.absolute_expires_at,
      });
      if (subject.type === 'USER') await this.db.execute(touchLastSeen, subject.id, now);
      return { kind: 'ROTATED', session: { ...session, ...(roles ? { roles } : {}) } };
    });
  }

  /** Logout (§5.3): revokes the family of the caller's session (its open row and any rotated rows). */
  async revokeFamily(familyId: string, reason: SessionRevokeReason): Promise<number> {
    const rows = await this.db.tx(() =>
      this.db.query(revokeFamily, familyId, this.clock.now(), reason),
    );
    this.cache.revoked({ kind: 'family', familyId });
    return rows.length;
  }

  /**
   * Revokes every open session of a subject (§5.3): `LOGOUT_ALL`, and the commands of other tasks — suspension
   * (`SUSPENDED`), phone change (`PHONE_CHANGE`), recovery (`RECOVERY`), staff role removal (`ADMIN`). Runs on
   * the caller's transaction. Returns the number of rows revoked.
   */
  async revokeAll(subject: SessionSubject, reason: SessionRevokeReason): Promise<number> {
    const now = this.clock.now();
    const rows = await this.db.tx(() =>
      subject.type === 'USER'
        ? this.db.query(revokeUserSessions, subject.id, now, reason)
        : this.db.query(revokeStaffSessions, subject.id, now, reason),
    );
    if (subject.type === 'USER') this.cache.revoked({ kind: 'user', userId: subject.id });
    return rows.length;
  }

  private async reuse(
    row: SessionRow,
    subject: SessionSubject,
    now: Date,
  ): Promise<{ readonly kind: 'REUSE' }> {
    await this.db.execute(revokeFamily, row.family_id, now, 'REUSE');
    await this.outbox.emit({
      name: 'access.session.reuse_detected',
      aggregateType: 'idn_session',
      aggregateId: row.family_id,
      payload: { subjectType: subject.type, subjectId: subject.id, familyId: row.family_id },
    });
    this.cache.revoked({ kind: 'family', familyId: row.family_id });
    return { kind: 'REUSE' };
  }

  private async insert(
    subject: SessionSubject,
    meta: ClientMeta,
    at: {
      readonly familyId: string;
      readonly parentId: string | null;
      readonly now: Date;
      readonly idleExpiresAt: Date;
      readonly absoluteExpiresAt: Date;
    },
  ): Promise<OpenSession> {
    const sessionId = uuidv7({ msecs: at.now.getTime() });
    const refreshToken = this.crypto.randomToken(32);
    await this.db.execute(
      insertSession,
      sessionId,
      at.now,
      subject.type,
      subject.type === 'USER' ? subject.id : null,
      subject.type === 'STAFF' ? subject.id : null,
      at.familyId,
      at.parentId,
      this.crypto.blindIndex('SESSION', refreshToken),
      at.idleExpiresAt,
      at.absoluteExpiresAt,
      meta.userAgent === undefined
        ? null
        : createHash('sha256').update(meta.userAgent, 'utf8').digest(),
      this.crypto.blindIndex('RATE_LIMIT', meta.ip),
    );
    return {
      sessionId,
      familyId: at.familyId,
      subject,
      refreshToken,
      absoluteExpiresAt: at.absoluteExpiresAt,
    };
  }

  private async idleMs(type: SessionSubjectType): Promise<number> {
    return type === 'USER'
      ? (await this.config.get('CFG-SESSION-IDLE')) * DAY_MS
      : (await this.config.get('CFG-STAFF-SESSION-IDLE')) * 60_000;
  }

  private async staffRoles(staffUserId: string): Promise<StaffRole[]> {
    const rows = await this.db.query(activeStaffRoles, staffUserId);
    return rows
      .map((r) => r.role)
      .filter((r): r is StaffRole => (STAFF_ROLES as readonly string[]).includes(r));
  }
}

function subjectOf(row: SessionRow): SessionSubject {
  if (row.subject_type === 'STAFF' && row.staff_user_id !== null) {
    return { type: 'STAFF', id: row.staff_user_id };
  }
  if (row.user_id !== null) return { type: 'USER', id: row.user_id };
  throw new Error(`idn_session ${row.id} has no subject`);
}
