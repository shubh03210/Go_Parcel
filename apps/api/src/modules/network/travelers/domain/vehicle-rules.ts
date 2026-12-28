// Pure vehicle rules (network spec §3.3, §8.2, §8.3; KYC-005, OP-13, OP-14).
import {
  VEHICLE_DOCUMENT_KINDS,
  type VehicleDocumentKind,
  type VehicleDocumentStatus,
} from '@goparcel/contracts';

/** `MP09AB1234` → `MP09AB••34` (network spec §8.2: `XX00XX••12`); the owner's lists never show the full plate. */
export function maskRegistration(registration: string): string {
  if (registration.length <= 4) return '••';
  return `${registration.slice(0, -4)}••${registration.slice(-2)}`;
}

/** A vehicle is VERIFIED when the newest document of every kind is VERIFIED (§3.3). */
export function allDocumentsVerified(
  newest: readonly { kind: VehicleDocumentKind; status: VehicleDocumentStatus }[],
): boolean {
  return VEHICLE_DOCUMENT_KINDS.every((kind) =>
    newest.some((d) => d.kind === kind && d.status === 'VERIFIED'),
  );
}

export interface DocumentInput {
  readonly kind: VehicleDocumentKind;
  readonly number?: string | undefined;
  readonly nameOnDocument?: string | undefined;
  readonly expiresOn?: string | undefined;
}

/**
 * Field errors of a new document (§8.3 step 1): INSURANCE needs `expiresOn`. An already-expired date is
 * `VEHICLE_INSURANCE_EXPIRED`, decided by the caller with `isExpired`.
 */
export function documentErrors(input: DocumentInput): { path: string; code: string }[] {
  const errors: { path: string; code: string }[] = [];
  if (input.kind === 'INSURANCE' && input.expiresOn === undefined) {
    errors.push({ path: 'expiresOn', code: 'required' });
  }
  return errors;
}

/** `expiresOn` (YYYY-MM-DD) before `today` (YYYY-MM-DD, India time): the document is no longer valid. */
export function isExpired(expiresOn: string | undefined, today: string): boolean {
  return expiresOn !== undefined && expiresOn < today;
}
