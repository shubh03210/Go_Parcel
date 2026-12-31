// Payout account details (money spec §2.1, §12.1, §19; P5-08): the request body → the provider's shape, the stored
// plaintext (encrypted with AAD `pay_beneficiary.details_enc:<id>`) and the masked copy, the only form that leaves money
// (`masked` = UPI `ab****@okbank`, bank `XXXXXX1234 · IFSC HDFC0…`). Pure.
import type { BeneficiaryKind, BeneficiaryStartRequest } from '@goparcel/contracts';
import { z } from 'zod';
import type { BeneficiaryDetails } from '../../payments/infrastructure/provider/port.js';

export const detailsAad = (id: string): string => `pay_beneficiary.details_enc:${id}`;
export const nameAtBankAad = (id: string): string => `pay_beneficiary.name_at_bank_enc:${id}`;

/** The OTP and re-match context of a beneficiary (access `beneficiary:<id>`, schema §3). */
export const beneficiaryContext = (id: string): string => `beneficiary:${id}`;

/** The request body (already checked by `beneficiaryStartSchema`: the fields of its kind are present). */
export function detailsOf(body: BeneficiaryStartRequest): BeneficiaryDetails {
  if (body.kind === 'UPI' && body.upiId !== undefined) return { kind: 'UPI', vpa: body.upiId };
  if (body.kind === 'BANK' && body.accountNumber !== undefined && body.ifsc !== undefined) {
    return { kind: 'BANK', accountNumber: body.accountNumber, ifsc: body.ifsc };
  }
  throw new Error('beneficiary start body does not match its kind');
}

export function maskDetails(details: BeneficiaryDetails): string {
  if (details.kind === 'UPI') {
    const at = details.vpa.lastIndexOf('@');
    return `${details.vpa.slice(0, Math.min(2, at))}****${details.vpa.slice(at)}`;
  }
  return `XXXXXX${details.accountNumber.slice(-4)} · IFSC ${details.ifsc.slice(0, 5)}…`;
}

const stored = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('UPI'), vpa: z.string() }).strict(),
  z.object({ kind: z.literal('BANK'), accountNumber: z.string(), ifsc: z.string() }).strict(),
]);

export function serializeDetails(details: BeneficiaryDetails): Buffer {
  return Buffer.from(JSON.stringify(details), 'utf8');
}

export function parseDetails(plain: Buffer, kind: BeneficiaryKind): BeneficiaryDetails {
  const details = stored.parse(JSON.parse(plain.toString('utf8')));
  if (details.kind !== kind) throw new Error('pay_beneficiary.details_enc does not match its kind');
  return details;
}
