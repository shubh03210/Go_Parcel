// The staff delivery monitor `/admin/deliveries` (custody spec §13, App Flow §11.1, arch §13.4, OP-33; P6-09a).
// Backoffice composes custody's monitor reads (`CustodyMonitor`) with marketplace (short code, payment method, booking
// status, `pendingReports.listForMonitor`), network (trip mode) and its own review items and support cases. A page
// costs a fixed number of queries (no per-row reads). Rows carry ids, statuses, times, flags and counts — never a name,
// phone, code or PNR. The list writes no audit row (ids only, like every queue list, backoffice spec §10); the detail
// writes one `DELIVERY_VIEW` audit row in the same transaction.
import {
  type Actor,
  type DeliveryMonitorDetailResponse,
  type DeliveryMonitorListResponse,
  type DeliveryMonitorQuery,
  type DeliveryMonitorRow,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Audit } from '../../../platform/audit/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import {
  CustodyMonitor,
  type MonitorDelivery,
  type MonitorStage,
} from '../../custody/contracts/index.js';
import {
  MarketplaceMonitor,
  type MonitorPendingReport,
} from '../../marketplace/contracts/index.js';
import { NetworkTrips } from '../../network/contracts/index.js';
import {
  earlyDeliveryKeys,
  openReviewItemsOf,
  reviewItemsOfDelivery,
  supportCaseCountsOf,
} from '../infrastructure/delivery-monitor.sql.js';
import { SupportCases } from './support-cases.js';

const PAGE_DEFAULT = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

const stageBody = (s: MonitorStage) => ({
  stage: s.stage,
  round: s.round,
  windowStartsAt: s.windowStartsAt.toISOString(),
  seatRevealAt: s.seatRevealAt.toISOString(),
  seatRevealedAt: iso(s.seatRevealedAt),
  syncDueAt: s.syncDueAt.toISOString(),
  syncAlertedAt: iso(s.syncAlertedAt),
  approach30At: iso(s.approach30At),
  arrivedAt: iso(s.arrivedAt),
  verifiedAt: iso(s.verifiedAt),
  verifiedBySide: s.verifiedBySide,
  claimedAt: iso(s.claimedAt),
  attempts: s.attempts,
  lockedAt: iso(s.lockedAt),
  regeneratedCount: s.regeneratedCount,
  reportPendingAt: iso(s.reportPendingAt),
});

const reportBody = (r: MonitorPendingReport, now: Date) => ({
  id: r.id,
  stage: r.stage,
  type: r.type,
  status: r.status,
  reporterActorType: r.reporterActorType,
  reportedAt: r.reportedAt.toISOString(),
  applyAt: r.applyAt.toISOString(),
  deferred: r.status === 'PENDING' && r.applyAt.getTime() <= now.getTime(),
});

const encodeCursor = (at: Date, id: string): string =>
  Buffer.from(`${at.toISOString()}|${id}`, 'utf8').toString('base64url');

function decodeCursor(cursor: string): { at: Date; id: string } {
  const [stamp, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const at = stamp === undefined ? new Date(Number.NaN) : new Date(stamp);
  if (id === undefined || !UUID.test(id) || Number.isNaN(at.getTime())) {
    throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });
  }
  return { at, id };
}

@Injectable()
export class DeliveryMonitorReads {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly audit: Audit,
    private readonly custody: CustodyMonitor,
    private readonly marketplace: MarketplaceMonitor,
    private readonly trips: NetworkTrips,
    private readonly supportCases: SupportCases,
  ) {}

  /** `GET /admin/deliveries?view=`: one keyset page, oldest problem first; ids, statuses, times and counts only. */
  async list(query: DeliveryMonitorQuery): Promise<DeliveryMonitorListResponse> {
    const limit = query.limit ?? PAGE_DEFAULT;
    const asOf = this.clock.now();
    let deliveries: readonly MonitorDelivery[];
    let nextCursor: string | null;
    if (query.view === 'early') {
      const after = query.cursor === undefined ? null : decodeCursor(query.cursor);
      const keys = await this.db.query(
        earlyDeliveryKeys,
        after?.at ?? null,
        after?.id ?? null,
        limit + 1,
      );
      const page = keys.slice(0, limit);
      const last = page[page.length - 1];
      deliveries = await this.custody.summaries(page.map((k) => k.id));
      nextCursor =
        keys.length > limit && last !== undefined ? encodeCursor(last.sort_at, last.id) : null;
    } else {
      const page = await this.custody.list(query.view, query.cursor, limit);
      deliveries = page.items;
      nextCursor = page.nextCursor;
    }
    return {
      view: query.view,
      asOf: asOf.toISOString(),
      items: await this.rows(deliveries, asOf),
      nextCursor,
    };
  }

  /** `GET /admin/deliveries/{id}`: row, timeline, review items, support cases; one `DELIVERY_VIEW` audit row. */
  async detail(deliveryId: string, staff: Actor): Promise<DeliveryMonitorDetailResponse> {
    return this.db.tx(async () => {
      const detail = await this.custody.detail(deliveryId);
      if (detail === null) throw new DomainError('NOT_FOUND');
      const now = this.clock.now();
      const [row] = await this.rows([detail.delivery], now);
      const reports = await this.marketplace.listPendingReports([detail.delivery.bookingId], {
        pendingOnly: false,
      });
      const reviewItems = await this.db.query(reviewItemsOfDelivery, detail.delivery.id);
      const cases = await this.supportCases.list({ deliveryId: detail.delivery.id, limit: 50 });
      if (row === undefined) throw new DomainError('NOT_FOUND');
      await this.audit.record({
        action: 'DELIVERY_VIEW',
        entityType: 'cur_delivery',
        entityId: detail.delivery.id,
        actor: staff,
        after: {
          status: detail.delivery.status,
          evidence: detail.evidence.length,
          reviewItems: reviewItems.length,
          supportCases: cases.items.length,
        },
      });
      return {
        delivery: row,
        rounds: detail.rounds.map(stageBody),
        claims: detail.claims.map((c) => ({
          id: c.id,
          stage: c.stage,
          round: c.round,
          party: c.party as DeliveryMonitorDetailResponse['claims'][number]['party'],
          claimedAt: iso(c.claimedAt),
          receivedAt: c.receivedAt.toISOString(),
        })),
        stateEvents: detail.stateEvents.map((e) => ({
          at: e.at.toISOString(),
          fromStatus: e.fromStatus,
          toStatus: e.toStatus,
          cause: e.cause,
          actorType: e.actorType,
        })),
        custodyEvents: detail.custodyEvents.map((e) => ({
          at: e.at.toISOString(),
          type: e.type,
          actorType: e.actorType,
          verifiedAt: iso(e.verifiedAt),
          claimedAt: iso(e.claimedAt),
          flags: [...e.flags],
        })),
        evidence: detail.evidence.map((e) => ({
          id: e.id,
          stage: e.stage as DeliveryMonitorDetailResponse['evidence'][number]['stage'],
          status: e.status as DeliveryMonitorDetailResponse['evidence'][number]['status'],
          uploadedByActorType: e.uploadedByActorType,
          capturedAt: iso(e.capturedAt),
          uploadedAt: iso(e.uploadedAt),
          dueAt: iso(e.dueAt),
          flaggedAt: iso(e.flaggedAt),
          sizeBytes: e.sizeBytes,
          legalHold: e.legalHold,
        })),
        reports: detail.reports.map((r) => ({
          id: r.id,
          kind: r.kind,
          type: r.type,
          createdAt: r.createdAt.toISOString(),
        })),
        pendingReports: reports.map((r) => reportBody(r, now)),
        reviewItems: reviewItems.map((i) => ({
          id: i.id,
          type: i.type,
          status: i.status,
          slaDueAt: i.sla_due_at.toISOString(),
          createdAt: i.created_at.toISOString(),
        })),
        supportCases: cases.items,
      };
    });
  }

  /** Composes a page: five batch reads whatever the page size. */
  private async rows(
    deliveries: readonly MonitorDelivery[],
    now: Date,
  ): Promise<DeliveryMonitorRow[]> {
    if (deliveries.length === 0) return [];
    const deliveryIds = deliveries.map((d) => d.id);
    const bookingIds = deliveries.map((d) => d.bookingId);
    // Sequential on purpose: one pooled connection per request (a small pool serves many staff screens).
    const facts = await this.marketplace.bookingFacts(bookingIds);
    const reports = await this.marketplace.listPendingReports(bookingIds);
    const modes = await this.trips.modesOf(deliveries.map((d) => d.tripId));
    const items = await this.db.query(openReviewItemsOf, deliveryIds);
    const counts = await this.db.query(supportCaseCountsOf, deliveryIds);
    const reportsOf = new Map<string, MonitorPendingReport[]>();
    for (const r of reports) {
      const key = r.bookingId.toLowerCase();
      reportsOf.set(key, [...(reportsOf.get(key) ?? []), r]);
    }
    const itemsOf = new Map<string, (typeof items)[number][]>();
    for (const i of items) itemsOf.set(i.delivery_id, [...(itemsOf.get(i.delivery_id) ?? []), i]);
    const countsOf = new Map(counts.map((c) => [c.delivery_id, c]));
    return deliveries.map((d) => {
      const booking = facts.get(d.bookingId.toLowerCase());
      const count = countsOf.get(d.id);
      return {
        deliveryId: d.id,
        bookingId: d.bookingId,
        shortCode: booking?.shortCode ?? null,
        bookingStatus: booking?.status ?? null,
        paymentMethod: booking?.paymentMethod ?? null,
        tripId: d.tripId,
        tripMode: modes.get(d.tripId.toLowerCase()) ?? null,
        status: d.status,
        exceptionCause: d.exceptionCause,
        expectedArrivalAt: d.expectedArrivalAt.toISOString(),
        overdueAlertedAt: iso(d.overdueAlertedAt),
        terminalAt: iso(d.terminalAt),
        flags: [...d.flags],
        stages: d.stages.map(stageBody),
        pendingReports: (reportsOf.get(d.bookingId.toLowerCase()) ?? []).map((r) =>
          reportBody(r, now),
        ),
        openReviewItems: (itemsOf.get(d.id) ?? []).map((i) => ({
          id: i.id,
          type: i.type,
          status: i.status,
        })),
        supportCases: { open: count?.open ?? 0, total: count?.total ?? 0 },
      };
    });
  }
}
