// Restriction reasons in banner order (App Flow §2.2, Plan P2-10): DUES first (it has a self-service action),
// then RELIABILITY, then the others in the order GET /me gives them (opening time). GET /me already orders
// them (access spec §7.4); sorting again keeps the screens right even if a caller passes another list.
import type { Me } from '../auth/client';

export type RestrictionReason = Me['restrictionReasons'][number];

const RANK: Readonly<Record<string, number>> = { DUES: 0, RELIABILITY: 1 };

export function orderedReasons(reasons: readonly RestrictionReason[]): RestrictionReason[] {
  return reasons
    .map((reason, index) => ({ reason, index }))
    .sort((a, b) => (RANK[a.reason] ?? 2) - (RANK[b.reason] ?? 2) || a.index - b.index)
    .map((r) => r.reason);
}

/** Message key under `account.restriction` for a reason (Design Brief §10.2 variants). */
export function reasonKey(reason: RestrictionReason): 'dues' | 'reliability' | 'other' {
  if (reason === 'DUES') return 'dues';
  if (reason === 'RELIABILITY') return 'reliability';
  return 'other';
}
