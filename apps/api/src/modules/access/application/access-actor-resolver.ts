// Access's implementation of the kernel port `ActorResolver` (access spec §5.4; platform spec §7.4; arch §8.1,
// §9.4):
// 1. `Authorization: Bearer <jwt>`: signature, `kid`, `exp`.
// 2. Host isolation by path: `/api/v1/admin/*` accepts only `typ = staff`, every other route only `typ = user`.
// 3. Session check: users through a per-process cache of at most 30 s (dropped at once on a local revoke);
//    staff by a direct read, sliding `idle_expires_at` at most once a minute and refusing an idle session.
// 4. `{ type, id, roles? }`.
// A request that fails any step resolves to no actor (401 from the kernel guard).
import type { IncomingMessage } from 'node:http';
import { type Actor, USER_STATUSES, type UserStatus } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { ActorResolver } from '../../../platform/authz/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Db } from '../../../platform/db/index.js';
import {
  slideStaffIdle,
  staffSessionState,
  userSessionState,
} from '../infrastructure/session.sql.js';
import { SessionCache } from './session-cache.js';
import { Tokens } from './tokens.js';

/** Staff `idle_expires_at` is written at most this often (§5.4 step 3). */
export const STAFF_IDLE_SLIDE_MS = 60_000;

const ADMIN_PREFIX = '/api/v1/admin';
const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/** What the resolver learned about the caller's session, for the logout routes and the status guard. */
export interface ResolvedSession {
  readonly sessionId: string;
  readonly familyId: string;
  /** USER only (access spec §11.3). */
  readonly status?: UserStatus;
}

const resolved = new WeakMap<IncomingMessage, ResolvedSession>();

/** The session behind the request's actor, once `ActorResolver.resolve` accepted it. */
export function resolvedSessionOf(req: IncomingMessage): ResolvedSession | undefined {
  return resolved.get(req);
}

/** True for `/api/v1/admin` and everything under it (arch §9.4). */
export function isAdminPath(url: string | undefined): boolean {
  const path = (url ?? '').split('?')[0] ?? '';
  return path === ADMIN_PREFIX || path.startsWith(`${ADMIN_PREFIX}/`);
}

@Injectable()
export class AccessActorResolver extends ActorResolver {
  constructor(
    private readonly tokens: Tokens,
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly cache: SessionCache,
  ) {
    super();
  }

  async resolve(req: IncomingMessage): Promise<Actor | null> {
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? BEARER.exec(header) : null;
    if (match?.[1] === undefined) return null;
    const claims = await this.tokens.verifyAccess(match[1]);
    if (claims === null) return null;

    // Host isolation (arch §9.4): staff tokens only on admin routes, user tokens only elsewhere.
    const admin = isAdminPath((req as { originalUrl?: string }).originalUrl ?? req.url);
    if (admin !== (claims.typ === 'staff')) return null;

    if (claims.typ === 'user') {
      const session = await this.userSession(claims.sid);
      if (session === null || session.userId !== claims.sub) return null;
      resolved.set(req, {
        sessionId: claims.sid,
        familyId: session.familyId,
        status: session.status,
      });
      return { type: 'USER', id: claims.sub };
    }

    const familyId = await this.staffSession(claims.sid, claims.sub);
    if (familyId === null) return null;
    resolved.set(req, { sessionId: claims.sid, familyId });
    return { type: 'STAFF', id: claims.sub, roles: claims.roles };
  }

  /** The user session through the 30-s cache; null when revoked, expired or unknown. */
  private async userSession(
    sessionId: string,
  ): Promise<{ userId: string; familyId: string; status: UserStatus } | null> {
    const now = this.clock.now().getTime();
    let entry = this.cache.get(sessionId);
    if (entry === undefined) {
      const [row] = await this.db.query(userSessionState, sessionId);
      if (row === undefined) return null;
      const status = (USER_STATUSES as readonly string[]).includes(row.status)
        ? (row.status as UserStatus)
        : 'DELETED';
      entry = {
        userId: row.user_id,
        familyId: row.family_id,
        createdAt: row.created_at,
        valid: row.revoked_at === null,
        absoluteExpiresAt: row.absolute_expires_at,
        status,
      };
      this.cache.set(sessionId, entry);
    }
    if (!entry.valid || this.cache.isRevokedLocally(entry)) return null;
    if (entry.absoluteExpiresAt.getTime() <= now || entry.status === 'DELETED') return null;
    return { userId: entry.userId, familyId: entry.familyId, status: entry.status };
  }

  /** The staff session, read directly; slides the idle expiry. Returns the family id, or null. */
  private async staffSession(sessionId: string, staffUserId: string): Promise<string | null> {
    const now = this.clock.now();
    const [row] = await this.db.query(staffSessionState, sessionId);
    if (row?.staff_user_id !== staffUserId || row.revoked_at !== null) return null;
    if (row.status !== 'ACTIVE') return null;
    if (
      row.idle_expires_at.getTime() <= now.getTime() ||
      row.absolute_expires_at.getTime() <= now.getTime()
    ) {
      return null;
    }
    if (
      row.last_used_at === null ||
      row.last_used_at.getTime() <= now.getTime() - STAFF_IDLE_SLIDE_MS
    ) {
      const idleMs = (await this.config.get('CFG-STAFF-SESSION-IDLE')) * 60_000;
      await this.db.execute(
        slideStaffIdle,
        sessionId,
        now,
        new Date(now.getTime() + idleMs),
        new Date(now.getTime() - STAFF_IDLE_SLIDE_MS),
      );
    }
    return row.family_id;
  }
}
