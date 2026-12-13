// Current legal text versions for the browser (contracts LEGAL_DOCUMENTS, access spec §7.3), read on the
// server so client bundles do not import the contracts package.
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type { LegalVersions } from '../account/session';

export function legalVersions(): LegalVersions {
  return {
    TERMS: LEGAL_DOCUMENTS.TERMS.current,
    PRIVACY: LEGAL_DOCUMENTS.PRIVACY.current,
    WHATSAPP: LEGAL_DOCUMENTS.WHATSAPP.current,
    KYC_PURPOSE: LEGAL_DOCUMENTS.KYC_PURPOSE.current,
  };
}
