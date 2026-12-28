// Pure shipment rules (shipments spec §3, §4.1, §5.1, §5.2): the SHIP-006 transition table, the field checks that
// need no I/O, publish completeness, the declaration and the list cursor. No clock, no database.
import {
  CURRENT_DECLARATION_TEXT_VERSION,
  type ProblemIssue,
  PUBLISH_MIN_WINDOW_MINUTES,
  type ShipmentFieldIssue,
  type ShipmentStatus,
  type SizeClass,
  TYPED_NAME_LENGTH,
} from '@goparcel/contracts';

/** One allowed status change (§3) with its state-event cause (§2.4; a `:` suffix is added by the caller). */
export interface ShipmentTransition {
  readonly from: ShipmentStatus;
  readonly to: ShipmentStatus;
  readonly cause: string;
}

/** SHIP-006 (§3; arch §7.1). Deleting a never-published draft is not a transition (§7). */
export const SHIPMENT_TRANSITIONS: readonly ShipmentTransition[] = [
  { from: 'DRAFT', to: 'OPEN', cause: 'PUBLISHED' },
  { from: 'OPEN', to: 'DRAFT', cause: 'WITHDRAWN' },
  { from: 'OPEN', to: 'DRAFT', cause: 'UNPUBLISHED' },
  { from: 'DRAFT', to: 'CANCELLED', cause: 'CANCELLED' },
  { from: 'OPEN', to: 'CANCELLED', cause: 'CANCELLED' },
  { from: 'OPEN', to: 'EXPIRED', cause: 'EXPIRED' },
  { from: 'OPEN', to: 'LOCKED', cause: 'LOCKED' },
  { from: 'LOCKED', to: 'OPEN', cause: 'UNLOCKED' },
  { from: 'LOCKED', to: 'IN_DELIVERY', cause: 'PICKED_UP' },
  { from: 'IN_DELIVERY', to: 'CLOSED', cause: 'CLOSED' },
  { from: 'CLOSED', to: 'IN_DELIVERY', cause: 'REOPENED' },
];

export function isAllowedTransition(from: ShipmentStatus, to: ShipmentStatus): boolean {
  return SHIPMENT_TRANSITIONS.some((t) => t.from === from && t.to === to);
}

/** Statuses a sender may cancel from (§6.2; SHIP-006); others → `CANCEL_NOT_ALLOWED`. */
export const CANCELLABLE_STATUSES: readonly ShipmentStatus[] = ['DRAFT', 'OPEN'];

export const issue = (path: string, code: ShipmentFieldIssue): ProblemIssue => ({ path, code });

/** The fields of a draft the rules look at, after a patch is merged over the stored row. */
export interface DraftFacts {
  readonly originCityId: string | null;
  readonly destinationCityId: string | null;
  readonly sizeClass: SizeClass | null;
  readonly weightG: number | null;
  readonly categoryId: string | null;
  readonly description: string | null;
  readonly declaredValuePaise: number | null;
  readonly windowStart: Date | null;
  readonly windowEnd: Date | null;
  readonly recipientIsSender: boolean;
  readonly recipientHasContact: boolean;
  readonly recipientConsent: boolean;
  readonly paymentMethod: string | null;
}

/** Which fields a patch touched (`undefined` = not sent), so autosave checks only what changed (§4.1). */
export type Touched = ReadonlySet<string>;

/**
 * The autosave checks that need no I/O (§4.1): same city, weight against the class limit, window order and a window
 * that ends in the past. `maxWeightG` is the class limit of `CFG-SIZE-DIMENSIONS` (OP-2).
 */
export function draftFieldIssues(
  facts: DraftFacts,
  touched: Touched,
  options: { now: Date; maxWeightG: (sizeClass: SizeClass) => number },
): ProblemIssue[] {
  const issues: ProblemIssue[] = [];
  if (
    (touched.has('originCityId') || touched.has('destinationCityId')) &&
    facts.originCityId !== null &&
    facts.originCityId === facts.destinationCityId
  ) {
    issues.push(issue('destinationCityId', 'same_city'));
  }
  if (
    (touched.has('weightG') || touched.has('sizeClass')) &&
    facts.weightG !== null &&
    facts.sizeClass !== null &&
    facts.weightG > options.maxWeightG(facts.sizeClass)
  ) {
    issues.push(issue('weightG', 'above_class_limit'));
  }
  if (touched.has('windowStart') || touched.has('windowEnd')) {
    if (
      facts.windowStart !== null &&
      facts.windowEnd !== null &&
      facts.windowEnd.getTime() <= facts.windowStart.getTime()
    ) {
      issues.push(issue('windowEnd', 'window_order'));
    }
    if (
      touched.has('windowEnd') &&
      facts.windowEnd !== null &&
      facts.windowEnd.getTime() <= options.now.getTime()
    ) {
      issues.push(issue('windowEnd', 'window_past'));
    }
  }
  return issues;
}

const REQUIRED: readonly (keyof DraftFacts)[] = [
  'originCityId',
  'destinationCityId',
  'sizeClass',
  'weightG',
  'categoryId',
  'description',
  'declaredValuePaise',
  'windowStart',
  'windowEnd',
  'paymentMethod',
];

/**
 * Publish completeness (§5.2): every field of §4.1 present, a recipient (or "send to myself") with consent, the
 * weight within the class limit, and a window that ends more than `PUBLISH_MIN_WINDOW_MINUTES` from now.
 */
export function completenessIssues(
  facts: DraftFacts,
  options: { now: Date; maxWeightG: (sizeClass: SizeClass) => number },
): ProblemIssue[] {
  const issues = REQUIRED.filter((key) => facts[key] === null).map((key) => issue(key, 'required'));
  if (!facts.recipientIsSender && !facts.recipientHasContact) {
    issues.push(issue('recipient', 'required'));
  }
  if (!facts.recipientConsent) issues.push(issue('recipient.consent', 'consent_required'));
  if (
    facts.windowEnd !== null &&
    facts.windowEnd.getTime() <= options.now.getTime() + PUBLISH_MIN_WINDOW_MINUTES * 60_000
  ) {
    issues.push(issue('windowEnd', 'window_past'));
  }
  if (
    facts.windowStart !== null &&
    facts.windowEnd !== null &&
    facts.windowEnd.getTime() <= facts.windowStart.getTime()
  ) {
    issues.push(issue('windowEnd', 'window_order'));
  }
  if (
    facts.weightG !== null &&
    facts.sizeClass !== null &&
    facts.weightG > options.maxWeightG(facts.sizeClass)
  ) {
    issues.push(issue('weightG', 'above_class_limit'));
  }
  return issues;
}

export interface DeclarationInput {
  readonly textVersion: string;
  readonly typedName: string;
  readonly accepted: boolean;
}

/**
 * The declaration (§5.1; SHIP-002 AC 2): present, accepted, the current text version and a typed name of 2–80
 * characters after trimming. Every issue has the path `declaration`. Returns the trimmed name when valid.
 */
export function checkDeclaration(
  declaration: DeclarationInput | undefined,
): { ok: true; typedName: string } | { ok: false; issues: ProblemIssue[] } {
  if (declaration === undefined) return { ok: false, issues: [issue('declaration', 'missing')] };
  const issues: ProblemIssue[] = [];
  if (!declaration.accepted) issues.push(issue('declaration', 'not_accepted'));
  if (declaration.textVersion !== CURRENT_DECLARATION_TEXT_VERSION) {
    issues.push(issue('declaration', 'old_version'));
  }
  const typedName = declaration.typedName.trim();
  if (typedName.length < TYPED_NAME_LENGTH.min || typedName.length > TYPED_NAME_LENGTH.max) {
    issues.push(issue('declaration', 'name_length'));
  }
  return issues.length === 0 ? { ok: true, typedName } : { ok: false, issues };
}

export function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (iso === undefined || id === undefined) return null;
  const createdAt = new Date(iso);
  if (Number.isNaN(createdAt.getTime()) || !/^[0-9a-f-]{36}$/.test(id)) return null;
  return { createdAt, id };
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
