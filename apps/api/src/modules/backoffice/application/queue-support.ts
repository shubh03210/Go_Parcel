// Shared helpers of the P3 review queues (backoffice spec §10, §11, §15; P3-10a): the staff actor of the request,
// the queue cursor and the decision metric.
import type { Actor, ReviewQueue } from '@goparcel/contracts';
import { DomainError } from '../../../platform/errors/index.js';
import type { Metrics } from '../../../platform/metrics/index.js';
import { RequestContext } from '../../../platform/request/index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The signed-in staff member (the route's `@Staff(command)` guard already checked the role). */
export function staffActor(): Actor {
  const actor = RequestContext.actor();
  if (actor?.type !== 'STAFF') throw new DomainError('UNAUTHENTICATED');
  return actor;
}

/** A path id that is not a UUID names nothing (`NOT_FOUND`, arch §9.1); returned lower-cased. */
export function pathId(id: string): string {
  if (!UUID.test(id)) throw new DomainError('NOT_FOUND');
  return id.toLowerCase();
}

/** `backoffice.decisions_total{queue,decision}` (§15), counted once the decision's use case returned. */
export function recordDecision(metrics: Metrics, queue: ReviewQueue, decision: string): void {
  metrics.emit('backoffice.decisions_total', 1, 'Count', { queue, decision });
}

/** Keyset cursor of the review-item list: overdue rank, creation time, id. */
export function encodeQueueCursor(rank: number, at: Date, id: string): string {
  return Buffer.from(`${String(rank)}|${at.toISOString()}|${id}`, 'utf8').toString('base64url');
}

export function decodeQueueCursor(cursor: string): { rank: number; at: Date; id: string } | null {
  const [rank, iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (rank !== '0' && rank !== '1') return null;
  if (iso === undefined || id === undefined || !UUID.test(id)) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : { rank: Number(rank), at, id };
}

/** A page request without `undefined` members (the contracts take optional, not undefined, fields). */
export function pageOf(query: { cursor?: string | undefined; limit?: number | undefined }): {
  cursor?: string;
  limit?: number;
} {
  return {
    ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    ...(query.limit === undefined ? {} : { limit: query.limit }),
  };
}
