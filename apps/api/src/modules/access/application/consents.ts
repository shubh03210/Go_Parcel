// Consent and re-consent rules (access spec §7.3; PRIV-001; OP-18). Pure functions over the latest consent row of
// each kind, so the session response, GET /me and the unit tests share one rule.
import { LEGAL_DOCUMENT_KINDS, LEGAL_DOCUMENTS, type LegalDocumentKind } from '@goparcel/contracts';

export type LegalDocuments = Readonly<
  Record<LegalDocumentKind, { readonly current: string; readonly minimumAccepted: string }>
>;

export interface LatestConsent {
  readonly kind: string;
  readonly version: string;
  readonly accepted: boolean;
}

/** Kinds every account must have accepted, whether or not a row exists (§7.3: TERMS and PRIVACY at sign-up). */
const ALWAYS_REQUIRED: readonly LegalDocumentKind[] = ['TERMS', 'PRIVACY'];

/**
 * Kinds to accept again (§7.3), in `LEGAL_DOCUMENT_KINDS` order: TERMS and PRIVACY when the latest record is
 * missing, refused or below `minimumAccepted`; WHATSAPP and KYC_PURPOSE only when the latest record is an
 * acceptance below the minimum (a user who never opted in, or opted out, has nothing to re-accept). OP-18: the
 * server reports the list; the web gate enforces it.
 */
export function reconsentKinds(
  latest: readonly LatestConsent[],
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): LegalDocumentKind[] {
  const byKind = new Map(latest.map((row) => [row.kind, row]));
  return LEGAL_DOCUMENT_KINDS.filter((kind) => {
    const row = byKind.get(kind);
    if (row === undefined || !row.accepted) return ALWAYS_REQUIRED.includes(kind);
    return row.version < documents[kind].minimumAccepted;
  });
}

/**
 * Why a version cannot be accepted for `kind`, or undefined when it can: it must lie between `minimumAccepted`
 * and `current` (versions are `YYYY-MM-DD` dates, so they compare as strings).
 */
export function consentVersionProblem(
  kind: LegalDocumentKind,
  version: string,
  documents: LegalDocuments = LEGAL_DOCUMENTS,
): 'outdated' | 'unknown_version' | undefined {
  const { current, minimumAccepted } = documents[kind];
  if (version < minimumAccepted) return 'outdated';
  if (version > current) return 'unknown_version';
  return undefined;
}
