// Indian mobile numbers as typed on /login, /recover and the settings (App Flow §3.1: 10 digits starting 6–9).
// The API normalises again (contracts normalizePhoneE164); this is only the inline check.

/** The 10 national digits from what was typed ("+91 98765-43210", "098765 43210" → "9876543210"). */
export function nationalDigits(typed: string): string {
  const digits = typed.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

export const isIndianMobile = (digits: string): boolean => /^[6-9]\d{9}$/.test(digits);

export const toE164 = (digits: string): string => `+91${digits}`;
