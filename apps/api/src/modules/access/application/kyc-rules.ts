// KYC decision rules (access spec §8.3, OP-17; PRD KYC-001 workflow step 5, USER-001). Pure functions, so the
// result use case and the unit tests share one rule.
import {
  DISPLAY_FIRST_NAME_LENGTH,
  type KycInReviewCause,
  type KycOutcomeReason,
} from '@goparcel/contracts';
import type { KycProviderResult } from './kyc-provider.js';

export type KycDecision =
  | { readonly status: 'VERIFIED' }
  | { readonly status: 'IN_REVIEW'; readonly cause: KycInReviewCause }
  | { readonly status: 'REJECTED'; readonly reason: KycOutcomeReason };

/** The name others see, from the verified legal name (USER-001; access spec §7.1). */
export interface NameFromKyc {
  readonly firstName: string;
  readonly lastNameInitial: string | null;
}

const IST_OFFSET_MS = 330 * 60 * 1000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LETTER = /\p{L}/u;
/** Letters, combining marks, and the separators names use; no digits, control or format characters. */
const NAME_WORD = /^[\p{L}\p{M}.'’-]+$/u;

/** The legal name in one canonical form: NFC, single spaces, trimmed. */
export function canonicalLegalName(legalName: string): string {
  return legalName.normalize('NFC').trim().split(/\s+/u).join(' ');
}

/**
 * First given name and the initial of the last name (§7.1: "first given name; initial of the last name"), or null
 * when the name is unreadable: no words, a word with digits or symbols, or a first name outside 2–40 characters
 * (the `display_first_name` CHECK). A one-word name has no initial.
 */
export function nameFromLegalName(legalName: string | null): NameFromKyc | null {
  if (legalName === null) return null;
  const canonical = canonicalLegalName(legalName);
  if (canonical === '') return null;
  const words = canonical.split(' ');
  if (!words.every((w) => NAME_WORD.test(w) && LETTER.test(w))) return null;
  const firstName = words[0] ?? '';
  const length = Array.from(firstName).length;
  if (length < DISPLAY_FIRST_NAME_LENGTH.min || length > DISPLAY_FIRST_NAME_LENGTH.max) return null;
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  const initial = last === undefined ? undefined : Array.from(last).find((c) => LETTER.test(c));
  return { firstName, lastNameInitial: initial === undefined ? null : initial.toUpperCase() };
}

/** Age in whole years on today's date in India (IST), or null for a date that is not a real `YYYY-MM-DD`. */
export function ageOn(dateOfBirth: string, now: Date): number | null {
  const match = ISO_DATE.exec(dateOfBirth);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  const today = new Date(now.getTime() + IST_OFFSET_MS);
  const [ty, tm, td] = [today.getUTCFullYear(), today.getUTCMonth() + 1, today.getUTCDate()];
  if (year > ty || (year === ty && (month > tm || (month === tm && day > td)))) return null;
  return ty - year - (tm < month || (tm === month && td < day) ? 1 : 0);
}

/**
 * The outcome of a finished verification before the duplicate check (§8.3 step 3; OP-17): failed checks →
 * REJECTED with the provider's reason (PROVIDER_REJECTED when it gives none); inconclusive checks or an unknown
 * birth date → IN_REVIEW (INCONCLUSIVE); under `CFG-MIN-AGE` → REJECTED (UNDER_AGE, counted as a retry); name
 * unreadable → IN_REVIEW (NAME_UNREADABLE); otherwise VERIFIED. A duplicate identity (step 2) overrides this.
 */
export function decideKyc(
  result: KycProviderResult,
  rules: { readonly minAge: number; readonly now: Date },
): KycDecision {
  if (result.checks === 'FAILED') {
    return { status: 'REJECTED', reason: result.failureReason ?? 'PROVIDER_REJECTED' };
  }
  if (result.checks === 'INCONCLUSIVE') return { status: 'IN_REVIEW', cause: 'INCONCLUSIVE' };
  const age = result.dateOfBirth === null ? null : ageOn(result.dateOfBirth, rules.now);
  if (age === null) return { status: 'IN_REVIEW', cause: 'INCONCLUSIVE' };
  if (age < rules.minAge) return { status: 'REJECTED', reason: 'UNDER_AGE' };
  if (nameFromLegalName(result.legalName) === null) {
    return { status: 'IN_REVIEW', cause: 'NAME_UNREADABLE' };
  }
  return { status: 'VERIFIED' };
}

/** `doc_last4` as the CHECK allows it (`^[0-9A-Z]{4}$`), or null. */
export function storableDocLast4(value: string | null): string | null {
  if (value === null) return null;
  const upper = value.toUpperCase();
  return /^[0-9A-Z]{4}$/.test(upper) ? upper : null;
}

/** Name words for comparison: accents and case dropped, punctuation splits words ("A.K. Verma" → a, k, verma). */
export function nameTokens(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w !== '');
}

/**
 * `access.compareLegalName` rule (access spec §14, v1.7; network spec OP-11) [PROPOSED]: order-insensitive; every
 * word of the candidate pairs with a different word of the legal name, either the same word or an initial of it (in
 * either direction); at least one pair is a whole word; and the candidate has at least as many words as the legal
 * name, up to two (a one-word candidate can match only a one-word legal name). An empty candidate is NOT_PRESENT.
 */
export function compareNames(
  legalName: string,
  candidate: string,
): 'MATCH' | 'MISMATCH' | 'NOT_PRESENT' {
  const wanted = nameTokens(candidate);
  if (wanted.length === 0) return 'NOT_PRESENT';
  const legal = nameTokens(legalName);
  if (wanted.length < Math.min(2, legal.length) || wanted.length > legal.length) return 'MISMATCH';
  const fits = (a: string, b: string): 'WORD' | 'INITIAL' | null => {
    if (a === b) return a.length > 1 ? 'WORD' : 'INITIAL';
    if ((a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b))) {
      return 'INITIAL';
    }
    return null;
  };
  // Small inputs: try every assignment of candidate words to distinct legal words (whole words first).
  const used = new Set<number>();
  const assign = (i: number, wholeWord: boolean): boolean => {
    if (i === wanted.length) return wholeWord;
    const word = wanted[i] ?? '';
    for (const [j, other] of legal.entries()) {
      if (used.has(j)) continue;
      const fit = fits(word, other);
      if (fit === null) continue;
      used.add(j);
      if (assign(i + 1, wholeWord || fit === 'WORD')) return true;
      used.delete(j);
    }
    return false;
  };
  return assign(0, false) ? 'MATCH' : 'MISMATCH';
}

/** A face score in basis points as the CHECK allows it (0–10 000, integer), or null. */
export function storableFaceScore(value: number | null): number | null {
  return value !== null && Number.isInteger(value) && value >= 0 && value <= 10_000 ? value : null;
}
