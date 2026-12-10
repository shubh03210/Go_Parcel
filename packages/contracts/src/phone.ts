// Phone numbers in E.164 (platform spec §7.1: phone values are normalised to E.164 before blind indexing,
// so one number in any written form gets the same index). The pilot is India-only: a number without a
// country code is read as Indian (+91).

export class InvalidPhoneError extends Error {
  constructor() {
    super('not a valid phone number');
    this.name = 'InvalidPhoneError';
  }
}

/** `"+91 98765-43210"`, `"098765 43210"`, `"919876543210"`, `"0091…"` → `"+919876543210"`. */
export function normalizePhoneE164(value: string): string {
  const compact = value.trim().replace(/[\s\-().]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return checkIndian(compact);
  if (/^00[1-9]\d{7,14}$/.test(compact)) return checkIndian(`+${compact.slice(2)}`);
  if (/^0?[6-9]\d{9}$/.test(compact)) return `+91${compact.slice(-10)}`;
  if (/^91[6-9]\d{9}$/.test(compact)) return `+${compact}`;
  throw new InvalidPhoneError();
}

/** Indian numbers are +91 followed by 10 digits starting 6–9. */
function checkIndian(e164: string): string {
  if (e164.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(e164)) throw new InvalidPhoneError();
  return e164;
}
