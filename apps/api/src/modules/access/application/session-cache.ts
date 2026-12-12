// Per-process cache of user session checks (access spec §5.4 step 3; arch §8.1: "≤ 30 s staleness for users").
// An entry lives at most USER_SESSION_CACHE_MS. When this process revokes sessions, the matching entries are
// dropped at once and a short-lived tombstone is kept, so a request that re-reads a row before the revoking
// transaction commits cannot cache it as valid again (T-SES-01: immediate on the revoking instance). A
// tombstone covers only sessions created before the revocation, so signing in again right after logout-all or
// a suspension works at once.
import type { UserStatus } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../platform/clock/index.js';

/** Longest staleness of a user session check on another instance (arch §8.1; access spec OP-24). */
export const USER_SESSION_CACHE_MS = 30_000;
/** Bound on entries per process; the oldest are dropped first. */
export const USER_SESSION_CACHE_MAX = 10_000;

export interface CachedUserSession {
  readonly userId: string;
  readonly familyId: string;
  readonly createdAt: Date;
  /** False: revoked or past its absolute expiry. */
  readonly valid: boolean;
  readonly absoluteExpiresAt: Date;
  readonly status: UserStatus;
}

/** What a local revocation covers. */
export type RevokedScope =
  | { readonly kind: 'family'; readonly familyId: string }
  | { readonly kind: 'user'; readonly userId: string };

type SessionKey = Pick<CachedUserSession, 'userId' | 'familyId' | 'createdAt'>;

interface Entry {
  readonly value: CachedUserSession;
  readonly until: number;
}

interface Tombstone {
  /** When this process revoked. */
  readonly at: number;
  readonly until: number;
}

@Injectable()
export class SessionCache {
  private readonly entries = new Map<string, Entry>();
  private readonly tombstones = new Map<string, Tombstone>();

  constructor(private readonly clock: Clock) {}

  get(sessionId: string): CachedUserSession | undefined {
    const now = this.clock.now().getTime();
    const entry = this.entries.get(sessionId);
    if (entry === undefined) return undefined;
    if (entry.until <= now || this.isTombstoned(entry.value, now)) {
      this.entries.delete(sessionId);
      return undefined;
    }
    return entry.value;
  }

  set(sessionId: string, value: CachedUserSession): void {
    const now = this.clock.now().getTime();
    // A row read while a local revocation may not have committed yet is not cached as valid.
    if (value.valid && this.isTombstoned(value, now)) return;
    this.entries.delete(sessionId);
    if (this.entries.size >= USER_SESSION_CACHE_MAX) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(sessionId, { value, until: now + USER_SESSION_CACHE_MS });
  }

  /** True when this process revoked the session's family or user within the cache window. */
  isRevokedLocally(value: SessionKey): boolean {
    return this.isTombstoned(value, this.clock.now().getTime());
  }

  /** Called by `Sessions` whenever this process revokes sessions. */
  revoked(scope: RevokedScope): void {
    const now = this.clock.now().getTime();
    const key = scope.kind === 'family' ? `f:${scope.familyId}` : `u:${scope.userId}`;
    this.tombstones.set(key, { at: now, until: now + USER_SESSION_CACHE_MS });
    for (const [id, entry] of this.entries) {
      const hit =
        scope.kind === 'family'
          ? entry.value.familyId === scope.familyId
          : entry.value.userId === scope.userId;
      if (hit) this.entries.delete(id);
    }
    for (const [k, t] of this.tombstones) if (t.until <= now) this.tombstones.delete(k);
  }

  private isTombstoned(value: SessionKey, now: number): boolean {
    for (const key of [`f:${value.familyId}`, `u:${value.userId}`]) {
      const t = this.tombstones.get(key);
      if (t !== undefined && t.until > now && value.createdAt.getTime() < t.at) return true;
    }
    return false;
  }
}
