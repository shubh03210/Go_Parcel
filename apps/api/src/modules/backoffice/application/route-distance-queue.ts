// Route-distance queue `/admin/routes` (backoffice spec §6, §11; App Flow §11.2; network spec §7.4; P3-10a). Lists the
// open `ROUTE_DISTANCE_FALLBACK` items with network's facts, and runs the decisions: start, accept fallback, override
// segment distance, close (moot). Each decision is one transaction — the item FOR UPDATE (rank 0), network's command
// (trip rank 6), the item's transition and the kernel audit row — inside the request's idempotent transaction.
import {
  type Actor,
  REVIEW_ITEM_OPEN_STATUSES,
  REVIEW_ITEM_STATUSES,
  type ReviewItemDetailResponse,
  type ReviewItemListQuery,
  type ReviewItemListResponse,
  type ReviewItemStatus,
  type ReviewItemSummary,
  type SegmentOverrideRequest,
  type SegmentOverrideResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Audit } from '../../../platform/audit/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { NetworkRoutes, type RouteReviewFacts } from '../../network/contracts/index.js';
import { ReviewItems } from '../review-items/application/review-items.js';
import {
  listReviewItems,
  reviewItemCounts,
  type ReviewItemRow,
  reviewItemStateEvents,
} from '../review-items/infrastructure/review-items.sql.js';
import { decodeQueueCursor, encodeQueueCursor, recordDecision } from './queue-support.js';

const ENTITY = 'ops_review_item';

@Injectable()
export class RouteDistanceQueue {
  constructor(
    private readonly db: Db,
    private readonly items: ReviewItems,
    private readonly routes: NetworkRoutes,
    private readonly audit: Audit,
    private readonly metrics: Metrics,
  ) {}

  /** `GET /admin/review-items` (§11): overdue first, then oldest, with network's facts per trip. */
  async list(query: ReviewItemListQuery): Promise<ReviewItemListResponse> {
    const statuses = parseStatuses(query.status);
    const limit = query.limit ?? 50;
    const after = query.cursor === undefined ? null : decodeQueueCursor(query.cursor);
    if (query.cursor !== undefined && after === null) {
      throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });
    }
    const type = query.type ?? null;
    const rows = await this.db.query(
      listReviewItems,
      type,
      statuses,
      after?.rank ?? null,
      after?.at ?? null,
      after?.id ?? null,
      limit + 1,
    );
    const page = rows.slice(0, limit);
    const facts = await this.factsOf(page);
    const [counts] = await this.db.query(reviewItemCounts, type);
    const last = page.at(-1);
    return {
      items: page.map((row) => summary(row, facts.get(row.trip_id ?? '') ?? null)),
      nextCursor:
        rows.length > limit && last !== undefined
          ? encodeQueueCursor(last.overdue_rank, last.created_at, last.id)
          : null,
      counts: { open: counts?.open ?? 0, overdue: counts?.overdue ?? 0 },
    };
  }

  /** `GET /admin/review-items/{id}` (§6): the item, its state events and the trip's stops with distances. */
  async detail(id: string): Promise<ReviewItemDetailResponse> {
    const row = await this.items.row(id);
    const [facts] = row.trip_id === null ? [] : await this.routes.listReview([row.trip_id]);
    const events = await this.db.query(reviewItemStateEvents, row.id);
    return {
      item: {
        ...summary(row, facts ?? null),
        decision: row.decision,
        decidedByStaffId: row.decided_by_staff_id,
        decidedAt: row.decided_at?.toISOString() ?? null,
      },
      stateEvents: events.map((e) => ({
        fromStatus: e.from_status,
        toStatus: e.to_status,
        cause: e.cause,
        actorType: e.actor_type,
        actorId: e.actor_id,
        createdAt: e.created_at.toISOString(),
      })),
      stops: (facts?.stops ?? []).map((s) => ({ ...s })),
    };
  }

  /** `POST …/start` (§3 `start`, OP-2): OPEN → IN_PROGRESS; the staff actor is in the state event. */
  async start(id: string, staff: Actor): Promise<{ status: ReviewItemStatus }> {
    return this.db.tx(async () => {
      const item = await this.items.lock(id);
      await this.items.start(item.id, staff);
      await this.audit.record({
        action: 'REVIEW_ITEM_START',
        entityType: ENTITY,
        entityId: item.id,
        actor: staff,
        before: { status: item.status },
        after: { status: 'IN_PROGRESS', type: item.type },
      });
      return { status: 'IN_PROGRESS' };
    });
  }

  /**
   * `POST …/route-distance/accept-fallback` (§6): network clears `distance_review` (distances unchanged), the item →
   * DECIDED → CLOSED (`ACCEPT_FALLBACK`), audited.
   */
  async acceptFallback(
    id: string,
    input: { reason: string; note?: string | undefined },
    staff: Actor,
  ): Promise<{ status: ReviewItemStatus }> {
    const status = await this.db.tx(async () => {
      const item = await this.openRouteItem(id);
      const result = await this.routes.acceptFallback(item.trip_id ?? '', staff);
      const closed = await this.items.decide(item.id, 'ACCEPT_FALLBACK', staff, {
        close: true,
        lockHeld: true,
      });
      await this.audit.record({
        action: 'ROUTE_DISTANCE_DECIDE',
        entityType: ENTITY,
        entityId: item.id,
        reasonCode: input.reason,
        note: input.note ?? null,
        actor: staff,
        before: {
          status: item.status,
          tripId: item.trip_id,
          distanceReview: result.distanceReviewBefore,
        },
        after: {
          decision: 'ACCEPT_FALLBACK',
          status: closed,
          tripId: item.trip_id,
          distanceReview: result.distanceReviewAfter,
        },
      });
      return closed;
    });
    recordDecision(this.metrics, 'ROUTE_DISTANCE', 'ACCEPT_FALLBACK');
    return { status };
  }

  /**
   * `POST …/route-distance/override` (§6, OP-7): network writes the OPS_OVERRIDE segment and recomputes the trip;
   * when no fallback segment is left the item → DECIDED → CLOSED (`OVERRIDE_SEGMENT`), otherwise it stays open and the
   * response lists the remaining fallback segments. Each override is audited with before/after distances.
   */
  async overrideSegment(
    id: string,
    input: SegmentOverrideRequest,
    staff: Actor,
  ): Promise<SegmentOverrideResponse> {
    const result = await this.db.tx(async () => {
      const item = await this.openRouteItem(id);
      const outcome = await this.routes.overrideSegment(
        item.trip_id ?? '',
        input.fromSeq,
        input.toSeq,
        input.distanceM,
        input.reason,
        staff,
      );
      const status: ReviewItemStatus = outcome.distanceReviewAfter
        ? item.status
        : await this.items.decide(item.id, 'OVERRIDE_SEGMENT', staff, {
            close: true,
            lockHeld: true,
          });
      await this.audit.record({
        action: 'ROUTE_DISTANCE_DECIDE',
        entityType: ENTITY,
        entityId: item.id,
        reasonCode: input.reason,
        note: input.note ?? null,
        actor: staff,
        before: {
          status: item.status,
          tripId: item.trip_id,
          fromSeq: input.fromSeq,
          toSeq: input.toSeq,
          distanceM: outcome.before.distanceM,
          segmentKind: outcome.before.kind,
          distanceReview: outcome.distanceReviewBefore,
        },
        after: {
          decision: 'OVERRIDE_SEGMENT',
          status,
          tripId: item.trip_id,
          fromSeq: input.fromSeq,
          toSeq: input.toSeq,
          distanceM: input.distanceM,
          distanceReview: outcome.distanceReviewAfter,
          remainingFallbackSegments: outcome.remainingFallbackSegments.length,
        },
      });
      return { status, remainingFallbackSegments: [...outcome.remainingFallbackSegments] };
    });
    recordDecision(this.metrics, 'ROUTE_DISTANCE', 'OVERRIDE_SEGMENT');
    return result;
  }

  /**
   * `POST …/close` (§3 `closeMoot`, OP-3, OP-7): OPEN or IN_PROGRESS → CLOSED with decision `SUBJECT_CLOSED` (the
   * trip ended, or nothing is left to decide), audited with the reason.
   */
  async close(
    id: string,
    input: { reason: string; note?: string | undefined },
    staff: Actor,
  ): Promise<{ status: ReviewItemStatus }> {
    await this.db.tx(async () => {
      const item = await this.items.lock(id);
      await this.items.closeMoot(item.id, staff, input.reason);
      await this.audit.record({
        action: 'ROUTE_DISTANCE_DECIDE',
        entityType: ENTITY,
        entityId: item.id,
        reasonCode: input.reason,
        note: input.note ?? null,
        actor: staff,
        before: { status: item.status, tripId: item.trip_id },
        after: { decision: 'SUBJECT_CLOSED', status: 'CLOSED', tripId: item.trip_id },
      });
    });
    recordDecision(this.metrics, 'ROUTE_DISTANCE', 'SUBJECT_CLOSED');
    return { status: 'CLOSED' };
  }

  /** Locks the item (rank 0) and checks it is an open route-distance item, else `STATE_CONFLICT` / `NOT_FOUND`. */
  private async openRouteItem(id: string): Promise<ReviewItemRow> {
    const item = await this.items.lock(id);
    if ((item.type as string) !== 'ROUTE_DISTANCE_FALLBACK' || item.trip_id === null) {
      throw new DomainError('NOT_FOUND');
    }
    if (!(REVIEW_ITEM_OPEN_STATUSES as readonly string[]).includes(item.status)) {
      throw new DomainError('STATE_CONFLICT', { currentStatus: item.status });
    }
    return item;
  }

  private async factsOf(rows: readonly ReviewItemRow[]): Promise<Map<string, RouteReviewFacts>> {
    const tripIds = rows.flatMap((r) => (r.trip_id === null ? [] : [r.trip_id]));
    const facts = await this.routes.listReview(tripIds);
    return new Map(facts.map((f) => [f.tripId, f]));
  }
}

function parseStatuses(value: string | undefined): ReviewItemStatus[] {
  if (value === undefined) return [...REVIEW_ITEM_OPEN_STATUSES];
  const parts = value.split(',').map((s) => s.trim());
  if (
    parts.length === 0 ||
    parts.some((p) => !(REVIEW_ITEM_STATUSES as readonly string[]).includes(p))
  ) {
    throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'status', code: 'invalid' }] });
  }
  return parts as ReviewItemStatus[];
}

function summary(row: ReviewItemRow, facts: RouteReviewFacts | null): ReviewItemSummary {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    tripId: row.trip_id,
    slaDueAt: row.sla_due_at.toISOString(),
    overdue: row.sla_alerted_at !== null,
    createdAt: row.created_at.toISOString(),
    facts:
      facts === null
        ? null
        : {
            tripId: facts.tripId,
            mode: facts.mode,
            tripStatus: facts.tripStatus,
            distanceReview: facts.distanceReview,
            originCityId: facts.originCityId,
            destinationCityId: facts.destinationCityId,
            stopCount: facts.stopCount,
            firstDepartureAt: facts.firstDepartureAt?.toISOString() ?? null,
            fallbackSegments: facts.fallbackSegments.map((s) => ({ ...s })),
          },
  };
}
