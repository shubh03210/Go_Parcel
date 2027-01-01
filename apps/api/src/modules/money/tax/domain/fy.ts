// Financial year of an earning event (arch §8.15; custody spec OP-6): from the server verification time in IST
// (UTC+05:30); April to March, written `2026-27` (= 1 Apr 2026 00:00 IST … 31 Mar 2027 23:59:59 IST).
const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;

export function financialYearIst(at: Date): string {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? year : year - 1; // getUTCMonth: 0 = January, 3 = April
  return `${String(start)}-${String((start + 1) % 100).padStart(2, '0')}`;
}
