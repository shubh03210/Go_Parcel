// Access tables (Plan P2-01; schema §5, §11; docs/approved/modules/access.md §2, test T-DB-ACC-02 and the
// structural part of T-DB-ACC-01). Grants and the raw-object registry are covered by database.test.ts.
import { randomUUID } from 'node:crypto';
import {
  ACTOR_TYPES,
  APPROVAL_STATUSES,
  CONSENT_KINDS,
  DEDUP_SIGNAL_TYPES,
  FACE_REFERENCE_KINDS,
  KYC_ATTEMPT_PURPOSES,
  KYC_ATTEMPT_STATUSES,
  KYC_METHODS,
  KYC_STATUSES,
  LANGUAGES,
  OTP_CHANNELS,
  OTP_PURPOSES,
  RESTRICTION_ACTOR_TYPES,
  RESTRICTION_REASONS,
  SENSITIVE_ACCESS_KINDS,
  SESSION_REVOKE_REASONS,
  SESSION_SUBJECT_TYPES,
  STAFF_ROLES,
  STAFF_USER_STATUSES,
  USER_STATUSES,
} from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

async function sqlState(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    return (error as { code?: string }).code ?? 'no-code';
  }
  return 'ok';
}

const UNIQUE = '23505';
const CHECK = '23514';

describe('access tables (P2-01)', () => {
  let db: MigratedDatabase;
  let owner: pg.Client;
  let api: pg.Client;

  beforeAll(async () => {
    db = await startMigratedDatabase();
    [owner, api] = await Promise.all([db.connect('owner'), db.connect('api')]);
  }, 240_000);

  afterAll(async () => {
    await Promise.all([owner, api].map((c) => c.end()));
    await db.stop();
  });

  const now = new Date('2026-12-11T10:00:00Z');

  async function user(
    status = 'ACTIVE',
    phoneHmac: Buffer | null = randomBytes(),
  ): Promise<string> {
    const id = randomUUID();
    await api.query(
      `INSERT INTO app.idn_user (id, updated_at, status, phone_hmac, deleted_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, now, status, phoneHmac, status === 'DELETED' ? now : null],
    );
    return id;
  }

  async function staff(): Promise<string> {
    const id = randomUUID();
    await api.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
       VALUES ($1, $2, 'Test Staff', $3, $4)`,
      [id, now, randomBytes(), randomBytes()],
    );
    return id;
  }

  async function kyc(userId: string, status = 'NOT_STARTED', dedup: Buffer | null = null) {
    const id = randomUUID();
    await api.query(
      `INSERT INTO app.kyc_record (id, updated_at, user_id, status, dedup_key_hmac) VALUES ($1, $2, $3, $4, $5)`,
      [id, now, userId, status, dedup],
    );
    return id;
  }

  describe('CHECK value lists equal the contracts lists', () => {
    const cases: [string, string, readonly string[]][] = [
      ['idn_user', 'idn_user_status_chk', USER_STATUSES],
      ['idn_restriction', 'idn_restriction_reason_chk', RESTRICTION_REASONS],
      ['idn_restriction', 'idn_restriction_opened_by_chk', RESTRICTION_ACTOR_TYPES],
      ['idn_restriction', 'idn_restriction_lifted_by_chk', RESTRICTION_ACTOR_TYPES],
      ['usr_profile', 'usr_profile_language_chk', LANGUAGES],
      ['idn_sensitive_access', 'idn_sensitive_access_kind_chk', SENSITIVE_ACCESS_KINDS],
      ['idn_sensitive_access', 'idn_sensitive_access_viewer_chk', ACTOR_TYPES],
      ['usr_consent', 'usr_consent_kind_chk', CONSENT_KINDS],
      ['idn_otp_challenge', 'idn_otp_challenge_purpose_chk', OTP_PURPOSES],
      ['idn_otp_challenge', 'idn_otp_challenge_channel_chk', OTP_CHANNELS],
      ['idn_session', 'idn_session_subject_type_chk', SESSION_SUBJECT_TYPES],
      ['idn_session', 'idn_session_revoke_reason_chk', SESSION_REVOKE_REASONS],
      ['idn_staff_user', 'idn_staff_user_status_chk', STAFF_USER_STATUSES],
      ['idn_staff_role_grant', 'idn_staff_role_grant_role_chk', STAFF_ROLES],
      ['kyc_record', 'kyc_record_status_chk', KYC_STATUSES],
      ['kyc_record', 'kyc_record_method_chk', KYC_METHODS],
      ['kyc_attempt', 'kyc_attempt_purpose_chk', KYC_ATTEMPT_PURPOSES],
      ['kyc_attempt', 'kyc_attempt_status_chk', KYC_ATTEMPT_STATUSES],
      ['kyc_face_reference', 'kyc_face_reference_kind_chk', FACE_REFERENCE_KINDS],
      ['kyc_dedup_signal', 'kyc_dedup_signal_type_chk', DEDUP_SIGNAL_TYPES],
      ['idn_state_event', 'idn_state_event_actor_type_chk', ACTOR_TYPES],
      ['kyc_state_event', 'kyc_state_event_actor_type_chk', ACTOR_TYPES],
      // P2-05: backoffice-owned, created early (access spec §2.1, §6.5)
      ['adm_pending_approval', 'adm_pending_approval_status_chk', APPROVAL_STATUSES],
    ];

    it.each(cases)('%s %s', async (table, name, list) => {
      const { rows } = await owner.query<{ def: string }>(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
          WHERE c.conrelid = $1::regclass AND c.conname = $2`,
        [`app.${table}`, name],
      );
      expect(rows).toHaveLength(1);
      const values = [...(rows[0]?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1]);
      expect(values.sort()).toEqual([...list].sort());
    });
  });

  describe('T-DB-ACC-02 partial unique indexes and CHECKs reject bad rows', () => {
    it('one live account per phone number; a deleted account frees it', async () => {
      const phone = randomBytes();
      await user('DELETED', phone);
      await user('ACTIVE', phone);
      expect(await sqlState(user('ACTIVE', phone))).toBe(UNIQUE);
    });

    it('an account needs a phone unless it was released or deleted', async () => {
      expect(await sqlState(user('ACTIVE', null))).toBe(CHECK);
    });

    it('one open restriction per reason; DUES is system-only; staff rows name the staff member', async () => {
      const u = await user();
      const open = (reason: string, by: string, byId: string | null) =>
        api.query(
          `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type, opened_by_actor_id)
           VALUES ($1, $2, $3, $4, $2, $5, $6)`,
          [randomUUID(), now, u, reason, by, byId],
        );
      await open('RISK', 'SYSTEM', null);
      expect(await sqlState(open('RISK', 'SYSTEM', null))).toBe(UNIQUE);
      await api.query(
        `UPDATE app.idn_restriction SET lifted_at = $2, lifted_by_actor_type = 'SYSTEM' WHERE user_id = $1`,
        [u, now],
      );
      await open('RISK', 'SYSTEM', null);
      expect(await sqlState(open('DUES', 'STAFF', randomUUID()))).toBe(CHECK);
      expect(await sqlState(open('STAFF', 'STAFF', null))).toBe(CHECK);
      await open('DUES', 'SYSTEM', null);
      expect(
        await sqlState(
          api.query(
            `UPDATE app.idn_restriction SET lifted_at = $2, lifted_by_actor_type = 'STAFF', lifted_by_actor_id = $3
              WHERE user_id = $1 AND reason = 'DUES'`,
            [u, now, randomUUID()],
          ),
        ),
      ).toBe(CHECK);
    });

    it('one open OTP challenge per number and purpose; one end state; attempts within the limit; WhatsApp only', async () => {
      const phone = randomBytes();
      const challenge = (over: Record<string, unknown> = {}) => {
        const row = {
          purpose: 'LOGIN',
          channel: 'WHATSAPP',
          attempts: 0,
          consumed: null,
          locked: null,
          ...over,
        };
        return api.query(
          `INSERT INTO app.idn_otp_challenge
             (id, updated_at, phone_hmac, purpose, channel, code_hmac, expires_at, attempts, max_attempts, consumed_at, locked_at)
           VALUES ($1, $2, $3, $4, $5, $6, $2, $7, 5, $8, $9)`,
          [
            randomUUID(),
            now,
            phone,
            row.purpose,
            row.channel,
            randomBytes(),
            row.attempts,
            row.consumed,
            row.locked,
          ],
        );
      };
      await challenge();
      expect(await sqlState(challenge())).toBe(UNIQUE);
      await challenge({ purpose: 'PHONE_CHANGE' });
      await challenge({ consumed: now });
      expect(await sqlState(challenge({ consumed: now, locked: now }))).toBe(CHECK);
      expect(await sqlState(challenge({ purpose: 'DELETION', attempts: 6 }))).toBe(CHECK);
      expect(await sqlState(challenge({ purpose: 'DELETION', channel: 'SMS' }))).toBe(CHECK);
    });

    it('a session belongs to exactly its subject; revoked sessions carry a reason', async () => {
      const u = await user();
      const s = await staff();
      const session = (
        subject: string,
        userId: string | null,
        staffId: string | null,
        revoked = false,
      ) =>
        api.query(
          `INSERT INTO app.idn_session (id, updated_at, subject_type, user_id, staff_user_id, family_id,
             refresh_token_hmac, idle_expires_at, absolute_expires_at, revoked_at)
           VALUES ($1, $2, $3, $4, $5, $1, $6, $2, $2, $7)`,
          [randomUUID(), now, subject, userId, staffId, randomBytes(), revoked ? now : null],
        );
      await session('USER', u, null);
      await session('STAFF', null, s);
      expect(await sqlState(session('USER', u, s))).toBe(CHECK);
      expect(await sqlState(session('STAFF', u, null))).toBe(CHECK);
      expect(await sqlState(session('USER', u, null, true))).toBe(CHECK);
    });

    it('one active grant per role; grantor and approver differ; seed grants have neither', async () => {
      const holder = await staff();
      const a = await staff();
      const b = await staff();
      const grant = (role: string, by: string | null, approver: string | null) =>
        api.query(
          `INSERT INTO app.idn_staff_role_grant (id, updated_at, staff_user_id, role, granted_by, approved_by, granted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $2)`,
          [randomUUID(), now, holder, role, by, approver],
        );
      await grant('SENIOR_ADMIN', null, null);
      await grant('OPS', a, b);
      expect(await sqlState(grant('OPS', a, b))).toBe(UNIQUE);
      expect(await sqlState(grant('FINANCE', a, a))).toBe(CHECK);
      expect(await sqlState(grant('AUDITOR', a, b))).toBe(CHECK);
    });

    it('adm_pending_approval (P2-05): the decider is never the proposer; decision columns follow the status', async () => {
      const proposer = await staff();
      const other = await staff();
      const approval = (
        status: string,
        decidedBy: string | null,
        decidedAt: Date | null,
        executedAt: Date | null,
      ) =>
        api.query(
          `INSERT INTO app.adm_pending_approval
             (id, updated_at, command, payload, reason, proposed_by_staff_id, status, expires_at,
              decided_by_staff_id, decided_at, executed_at)
           VALUES ($1, $2, 'STAFF_ROLE_GRANT', '{}'::jsonb, 'NEW_HIRE', $3, $4, $2, $5, $6, $7)`,
          [randomUUID(), now, proposer, status, decidedBy, decidedAt, executedAt],
        );
      expect(await sqlState(approval('PENDING', null, null, null))).toBe('ok');
      expect(await sqlState(approval('EXPIRED', null, null, null))).toBe('ok');
      expect(await sqlState(approval('APPROVED', other, now, now))).toBe('ok');
      expect(await sqlState(approval('REJECTED', other, now, null))).toBe('ok');
      // Two people (schema §8.4).
      expect(await sqlState(approval('APPROVED', proposer, now, now))).toBe(CHECK);
      expect(await sqlState(approval('REJECTED', proposer, now, null))).toBe(CHECK);
      // A decision names its decider and time; only an approval is executed.
      expect(await sqlState(approval('APPROVED', null, null, now))).toBe(CHECK);
      expect(await sqlState(approval('APPROVED', other, now, null))).toBe(CHECK);
      expect(await sqlState(approval('REJECTED', other, now, now))).toBe(CHECK);
      expect(await sqlState(approval('PENDING', other, now, null))).toBe(CHECK);
      expect(await sqlState(approval('WITHDRAWN', null, null, null))).toBe(CHECK);
    });

    it('one verified identity per dedup key; scores, document digits and face references are checked', async () => {
      const dedup = randomBytes();
      await kyc(await user(), 'VERIFIED', dedup);
      await kyc(await user(), 'REJECTED', dedup);
      expect(await sqlState(kyc(await user(), 'VERIFIED', dedup))).toBe(UNIQUE);
      expect(await sqlState(kyc(await user(), 'APPROVED'))).toBe(CHECK);
      const k = await kyc(await user());
      expect(
        await sqlState(
          api.query('UPDATE app.kyc_record SET face_score_bp = 10001 WHERE id = $1', [k]),
        ),
      ).toBe(CHECK);
      expect(
        await sqlState(
          api.query("UPDATE app.kyc_record SET doc_last4 = 'ab12' WHERE id = $1", [k]),
        ),
      ).toBe(CHECK);
      const face = (kind: string, template: string | null, image: string | null) =>
        api.query(
          `INSERT INTO app.kyc_face_reference (id, updated_at, kyc_record_id, kind, provider_template_ref, image_object_key)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [randomUUID(), now, k, kind, template, image],
        );
      expect(await sqlState(face('PROVIDER_TEMPLATE', null, null))).toBe(CHECK);
      expect(await sqlState(face('ENCRYPTED_IMAGE', 'tmpl', 'key'))).toBe(CHECK);
      await face('PROVIDER_TEMPLATE', 'tmpl-1', null);
    });

    it('a profile may start without a first name (access spec OP-6), but a name has 2–40 characters', async () => {
      const profile = (name: string | null) =>
        api.query(
          'INSERT INTO app.usr_profile (user_id, updated_at, display_first_name) VALUES ($1, $2, $3)',
          [randomUUID(), now, name],
        );
      const u = await user();
      await api.query('INSERT INTO app.usr_profile (user_id, updated_at) VALUES ($1, $2)', [
        u,
        now,
      ]);
      const { rows } = await api.query<{ language: string; whatsapp_opt_in: boolean }>(
        'SELECT language, whatsapp_opt_in FROM app.usr_profile WHERE user_id = $1',
        [u],
      );
      expect(rows[0]).toEqual({ language: 'en', whatsapp_opt_in: false });
      expect(await sqlState(profile('A'))).toBe(CHECK);
    });
  });

  describe('read views (schema §11; access spec §2.3)', () => {
    it('idn_v_user_status lists the open restriction reasons, oldest first', async () => {
      const u = await user('RESTRICTED');
      const open = (reason: string, at: string, lifted: boolean) =>
        api.query(
          `INSERT INTO app.idn_restriction (id, updated_at, user_id, reason, opened_at, opened_by_actor_type,
             lifted_at, lifted_by_actor_type)
           VALUES ($1, $2, $3, $4, $5, 'SYSTEM', $6, $7)`,
          [randomUUID(), now, u, reason, at, lifted ? now : null, lifted ? 'SYSTEM' : null],
        );
      await open('RISK', '2026-12-02T00:00:00Z', false);
      await open('DUES', '2026-12-01T00:00:00Z', false);
      await open('RELIABILITY', '2026-11-30T00:00:00Z', true);
      const { rows } = await api.query(
        'SELECT user_id, status, open_reasons FROM app.idn_v_user_status WHERE user_id = $1',
        [u],
      );
      expect(rows).toEqual([{ user_id: u, status: 'RESTRICTED', open_reasons: ['DUES', 'RISK'] }]);
      // P5-07 (money OP-18): when the open DUES restriction began; NULL without one.
      const since = await api.query<{ dues_restricted_since: Date | null }>(
        'SELECT dues_restricted_since FROM app.idn_v_user_status WHERE user_id = ANY($1::uuid[]) ORDER BY user_id = $2',
        [[u, await user()], u],
      );
      expect(since.rows.map((r) => r.dues_restricted_since?.toISOString() ?? null)).toEqual([
        null,
        '2026-12-01T00:00:00.000Z',
      ]);
    });

    it('kyc_v_kyc_status exposes the status and dates only', async () => {
      const u = await user();
      await kyc(u, 'PENDING');
      const { rows, fields } = await api.query(
        'SELECT * FROM app.kyc_v_kyc_status WHERE user_id = $1',
        [u],
      );
      expect(fields.map((f) => f.name)).toEqual([
        'user_id',
        'kyc_status',
        'verified_at',
        'reverify_requested_at',
      ]);
      expect(rows[0]).toMatchObject({ kyc_status: 'PENDING', verified_at: null });
    });
  });

  describe('T-DB-ACC-01 (structure): personal data is stored only as ciphertext or a blind index', () => {
    it('every *_enc and *_hmac column is bytea, and no text column holds a phone, email, birth date or secret', async () => {
      const { rows } = await owner.query<{ table: string; column: string; type: string }>(
        `SELECT table_name AS table, column_name AS column, data_type AS type FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name ~ '^(idn|usr|kyc)_' AND table_name NOT LIKE '%\\_v\\_%'`,
      );
      expect(rows.length).toBeGreaterThan(100);
      for (const { table, column, type } of rows) {
        if (/_(enc|hmac|hash)$/.test(column))
          expect(`${table}.${column}:${type}`).toMatch(/:bytea$/);
        if (type === 'text') {
          expect(`${table}.${column}`).not.toMatch(/(phone|email|dob|legal_name|secret|pan)$/);
        }
      }
    });
  });
});

function randomBytes(): Buffer {
  return Buffer.from(randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', ''), 'hex');
}
