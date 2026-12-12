// Profile, preferences and consents of the signed-in user (access spec §7, §11.1, §11.3; USER-001, USER-002,
// PRIV-001):
// - `GET /me` (§7.4): account, own decrypted profile, preferences, KYC, `restrictionReasons[]`, `reconsent[]`.
// - `PATCH /me` (§7.1, §7.3): first name (read-only once KYC verified the user), email (stored unverified,
//   OP-19), emergency contact (phone in E.164 before encryption), and `consents[]` from the re-consent screen —
//   the only field a SUSPENDED or PENDING_DELETION account may send.
// - `PATCH /me/preferences` (§7.2): language, WhatsApp and marketing opt-ins; each opt-in change records a
//   consent row (WhatsApp also its time and text version).
// Locks (§2.4, arch §7.2 rank 1): user(share) → kyc_record(share, profile edit only) → usr_profile(update). The
// KYC result (P2-07) takes kyc_record FOR UPDATE, so a name edit and the name from the legal name never interleave.
import {
  type ConsentKind,
  KYC_STATUSES,
  type KycStatus,
  LANGUAGES,
  type Language,
  LEGAL_DOCUMENTS,
  MARKETING_CONSENT_VERSION,
  type Me,
  type MeUpdateRequest,
  normalizePhoneE164,
  type Preferences,
  type PreferencesUpdateRequest,
  RESTRICTION_REASONS,
  type RestrictionReason,
  USER_STATUSES,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { insertConsent, latestConsents } from '../infrastructure/account.sql.js';
import {
  meById,
  type MeRow,
  openRestrictionReasons,
  setDisplayFirstName,
  setEmail,
  setEmergencyContact,
  setLanguage,
  setMarketingOptIn,
  setWhatsappOptIn,
} from '../infrastructure/profile.sql.js';
import { consentVersionProblem, reconsentKinds } from './consents.js';

/** Encryption contexts of the profile's fields (platform spec §7.1: `"<table>.<column>:<rowId>"`; row id = user id). */
export const profileContext = (
  column: 'email_enc' | 'emergency_contact_name_enc' | 'emergency_contact_phone_enc',
  userId: string,
): string => `usr_profile.${column}:${userId}`;

/** An email as stored and blind-indexed: trimmed and lower case. */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

interface ProblemIssue {
  readonly path: string;
  readonly code: string;
}

@Injectable()
export class Profile {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
  ) {}

  /** `GET /me` (§7.4). */
  async me(userId: string): Promise<Me> {
    const row = await this.row(userId);
    // One after another: inside PATCH /me these run on the request's single transaction connection.
    const reasons = await this.db.query(openRestrictionReasons, userId);
    const consents = await this.db.query(latestConsents, userId);
    const maxRetries = await this.config.get('CFG-KYC-MAX-RETRIES');
    const emergencyContact =
      row.emergency_contact_name_enc !== null && row.emergency_contact_phone_enc !== null
        ? {
            name: await this.decrypt(
              row.emergency_contact_name_enc,
              'emergency_contact_name_enc',
              userId,
            ),
            phone: await this.decrypt(
              row.emergency_contact_phone_enc,
              'emergency_contact_phone_enc',
              userId,
            ),
          }
        : null;
    return {
      id: row.id,
      status: oneOf(USER_STATUSES, row.status, 'idn_user.status'),
      statusReason: row.status_reason,
      restrictionReasons: reasons.map((r): RestrictionReason =>
        oneOf(RESTRICTION_REASONS, r.reason, 'idn_restriction.reason'),
      ),
      phoneLast4: row.phone_last4,
      profile: {
        displayFirstName: row.display_first_name,
        lastNameInitial: row.last_name_initial,
        nameFromKyc: row.kyc_verified_at !== null,
        email:
          row.email_enc === null ? null : await this.decrypt(row.email_enc, 'email_enc', userId),
        emailVerified: row.email_verified_at !== null,
        emergencyContact,
        needsProfile: row.display_first_name === null,
      },
      preferences: preferencesOf(row),
      kyc: {
        status: oneOf(KYC_STATUSES, row.kyc_status, 'kyc_record.status') satisfies KycStatus,
        retriesLeft: Math.max(0, maxRetries - row.kyc_retries_used),
      },
      reconsent: reconsentKinds(consents),
      hasEmergencyContact: emergencyContact !== null,
      deletionDueAt: row.deletion_due_at?.toISOString() ?? null,
    };
  }

  /** `PATCH /me` (§7.1, §7.3). Runs on the request's idempotent transaction; returns the new `GET /me` body. */
  async update(userId: string, patch: MeUpdateRequest, ip: string): Promise<Me> {
    return this.db.tx(async () => {
      await this.db.lockSet([
        { table: 'idn_user', keys: [userId], mode: 'share' },
        { table: 'kyc_record', keys: [userId], mode: 'share' },
        { table: 'usr_profile', keys: [userId] },
      ]);
      const row = await this.row(userId);
      const editsProfile =
        patch.displayFirstName !== undefined ||
        patch.email !== undefined ||
        patch.emergencyContact !== undefined;
      // §7.3, §11.3: consents only in every status; the profile only while ACTIVE or RESTRICTED. The status is
      // re-read here under the lock (the guard's view may be up to 30 s old).
      if (editsProfile) assertMayEdit(row.status);

      const issues: ProblemIssue[] = [];
      const consents = patch.consents ?? [];
      const seen = new Set<string>();
      consents.forEach((consent, i) => {
        if (seen.has(consent.kind))
          issues.push({ path: `consents.${String(i)}.kind`, code: 'duplicate' });
        seen.add(consent.kind);
        if (consent.kind === 'WHATSAPP' && !row.whatsapp_opt_in) {
          // WhatsApp is accepted by opting in (PATCH /me/preferences); re-consent applies only to an opt-in.
          issues.push({ path: `consents.${String(i)}.kind`, code: 'not_opted_in' });
        }
        const problem = consentVersionProblem(consent.kind, consent.version);
        if (problem !== undefined)
          issues.push({ path: `consents.${String(i)}.version`, code: problem });
      });
      if (
        patch.displayFirstName !== undefined &&
        row.kyc_verified_at !== null &&
        patch.displayFirstName !== row.display_first_name
      ) {
        // §7.1: after KYC the name comes from the legal name.
        issues.push({ path: 'displayFirstName', code: 'read_only' });
      }
      if (issues.length > 0) throw new DomainError('VALIDATION_FAILED', { errors: issues });

      const now = this.clock.now();
      if (
        patch.displayFirstName !== undefined &&
        patch.displayFirstName !== row.display_first_name
      ) {
        await this.db.execute(setDisplayFirstName, userId, now, patch.displayFirstName);
      }
      if (patch.email !== undefined) await this.writeEmail(userId, row, patch.email, now);
      if (patch.emergencyContact !== undefined) {
        const contact = patch.emergencyContact;
        await this.db.execute(
          setEmergencyContact,
          userId,
          now,
          contact === null
            ? null
            : await this.encrypt(contact.name, 'emergency_contact_name_enc', userId),
          contact === null
            ? null
            : await this.encrypt(
                normalizePhoneE164(contact.phone),
                'emergency_contact_phone_enc',
                userId,
              ),
        );
      }
      for (const consent of consents) {
        await this.recordConsent(userId, consent.kind, consent.version, true, ip, now);
        if (consent.kind === 'WHATSAPP') {
          // Re-accepting the opt-in text keeps the profile's opt-in record current (USER-002).
          await this.db.execute(setWhatsappOptIn, userId, now, true, consent.version);
        }
      }
      return this.me(userId);
    });
  }

  /** `GET /me/preferences` (§7.2). */
  async preferences(userId: string): Promise<Preferences> {
    return preferencesOf(await this.row(userId));
  }

  /** `PATCH /me/preferences` (§7.2). Only a change writes; an opt-in change records a consent row. */
  async updatePreferences(
    userId: string,
    patch: PreferencesUpdateRequest,
    ip: string,
  ): Promise<Preferences> {
    return this.db.tx(async () => {
      await this.db.lockSet([
        { table: 'idn_user', keys: [userId], mode: 'share' },
        { table: 'usr_profile', keys: [userId] },
      ]);
      const row = await this.row(userId);
      assertMayEdit(row.status);
      const now = this.clock.now();
      if (patch.language !== undefined && patch.language !== row.language) {
        await this.db.execute(setLanguage, userId, now, patch.language);
      }
      if (patch.whatsappOptIn !== undefined && patch.whatsappOptIn !== row.whatsapp_opt_in) {
        const version = LEGAL_DOCUMENTS.WHATSAPP.current;
        await this.db.execute(setWhatsappOptIn, userId, now, patch.whatsappOptIn, version);
        await this.recordConsent(userId, 'WHATSAPP', version, patch.whatsappOptIn, ip, now);
      }
      if (patch.marketingOptIn !== undefined && patch.marketingOptIn !== row.marketing_opt_in) {
        await this.db.execute(setMarketingOptIn, userId, now, patch.marketingOptIn);
        await this.recordConsent(
          userId,
          'MARKETING',
          MARKETING_CONSENT_VERSION,
          patch.marketingOptIn,
          ip,
          now,
        );
      }
      return preferencesOf(await this.row(userId));
    });
  }

  private async row(userId: string): Promise<MeRow> {
    const [row] = await this.db.query(meById, userId);
    if (row === undefined) throw new DomainError('UNAUTHENTICATED');
    return row;
  }

  private async writeEmail(
    userId: string,
    row: MeRow,
    email: string | null,
    now: Date,
  ): Promise<void> {
    if (email === null) {
      if (row.email_enc !== null) await this.db.execute(setEmail, userId, now, null, null);
      return;
    }
    const normalized = normalizeEmail(email);
    const hmac = this.crypto.blindIndex('EMAIL', normalized);
    // The same address again changes nothing (and keeps a verification, once one exists).
    if (row.email_hmac !== null && this.crypto.safeEqual(Buffer.from(row.email_hmac), hmac)) return;
    await this.db.execute(
      setEmail,
      userId,
      now,
      await this.encrypt(normalized, 'email_enc', userId),
      hmac,
    );
  }

  private async recordConsent(
    userId: string,
    kind: ConsentKind,
    version: string,
    accepted: boolean,
    ip: string,
    now: Date,
  ): Promise<void> {
    await this.db.execute(
      insertConsent,
      uuidv7({ msecs: now.getTime() }),
      now,
      userId,
      kind,
      version,
      accepted,
      this.crypto.blindIndex('RATE_LIMIT', ip),
    );
  }

  private encrypt(
    value: string,
    column: Parameters<typeof profileContext>[0],
    userId: string,
  ): Promise<Buffer> {
    return this.crypto.encrypt(Buffer.from(value, 'utf8'), profileContext(column, userId));
  }

  private async decrypt(
    value: Uint8Array,
    column: Parameters<typeof profileContext>[0],
    userId: string,
  ): Promise<string> {
    return (await this.crypto.decrypt(Buffer.from(value), profileContext(column, userId))).toString(
      'utf8',
    );
  }
}

/** §11.3: profile and preference edits need ACTIVE or RESTRICTED. */
function assertMayEdit(status: string): void {
  if (status === 'ACTIVE' || status === 'RESTRICTED') return;
  if (status === 'SUSPENDED') throw new DomainError('ACCOUNT_SUSPENDED');
  throw new DomainError('FORBIDDEN');
}

function preferencesOf(row: MeRow): Preferences {
  return {
    language: oneOf(LANGUAGES, row.language, 'usr_profile.language') satisfies Language,
    whatsappOptIn: row.whatsapp_opt_in,
    marketingOptIn: row.marketing_opt_in,
  };
}

function oneOf<T extends string>(values: readonly T[], value: string, column: string): T {
  if (!(values as readonly string[]).includes(value)) {
    throw new Error(`${column} ${value} is not a known value`);
  }
  return value as T;
}
