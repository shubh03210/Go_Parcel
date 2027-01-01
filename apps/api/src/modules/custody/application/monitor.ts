// Delivery monitor reads (custody spec §13, App Flow §11.1, arch §13.4; P6-09a): `CustodyMonitor.list(view, cursor)`,
// `summaries(ids)` (the rows of backoffice's `early` view) and `detail(deliveryId)`. Keyset pages (`(sort_at, id)`,
// oldest first) of at most `REVIEW_PAGE_SIZE_MAX`; each page costs three queries whatever its size. Ids, statuses,
// times, counts and flags only — no names, phones, codes, object keys or ciphertext. Nothing is logged or audited here:
// the backoffice route checks the staff command and audits the detail.
import {
  DELIVERY_MONITOR_FLAGS,
  type DeliveryMonitorFlag,
  type DeliveryMonitorView,
  type DeliveryStatus,
  type EvidenceStage,
  type EvidenceStatus,
  type ExceptionCause,
  type HandoverStage,
  STAGE_LIVE_STATUS,
  type VerifiedBySide,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../platform/clock/index.js';
import { Config } from '../../../platform/config/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import {
  monitorAllStages,
  monitorClaims,
  monitorClaimsOf,
  monitorCustodyEvents,
  monitorDeliveries,
  type MonitorDeliveryRow,
  evidenceCountsOf,
  monitorEvidence,
  monitorExceptions,
  type MonitorKey,
  monitorLatestStages,
  monitorOverdue,
  monitorPendingSync,
  monitorReports,
  type MonitorStageRow,
  monitorStateEvents,
  monitorToday,
} from '../infrastructure/monitor.sql.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** India has one time zone and no daylight saving: the IST day is UTC + 5:30. */
const IST_OFFSET_MS = 330 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The views custody answers; `early` is driven by backoffice's open `EARLY_DELIVERY` items (custody spec §13). */
export type CustodyMonitorView = Exclude<DeliveryMonitorView, 'early'>;

export interface MonitorStage {
  readonly stage: HandoverStage;
  readonly round: number;
  readonly windowStartsAt: Date;
  readonly seatRevealAt: Date;
  readonly seatRevealedAt: Date | null;
  readonly syncDueAt: Date;
  readonly syncAlertedAt: Date | null;
  readonly approach30At: Date | null;
  readonly arrivedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly verifiedBySide: VerifiedBySide | null;
  readonly claimedAt: Date | null;
  readonly attempts: number;
  readonly lockedAt: Date | null;
  readonly regeneratedCount: number;
  readonly reportPendingAt: Date | null;
}

/** One monitor row (custody's part): the delivery, the latest round of each stage and the derived flags. */
export interface MonitorDelivery {
  readonly id: string;
  readonly bookingId: string;
  readonly tripId: string;
  readonly status: DeliveryStatus;
  readonly exceptionCause: ExceptionCause | null;
  readonly expectedArrivalAt: Date;
  readonly overdueAlertedAt: Date | null;
  readonly earlyDeliveryFlag: boolean;
  readonly terminalAt: Date | null;
  readonly createdAt: Date;
  readonly stages: readonly MonitorStage[];
  readonly flags: readonly DeliveryMonitorFlag[];
}

export interface MonitorPage {
  readonly items: readonly MonitorDelivery[];
  readonly nextCursor: string | null;
}

/** The detail's custody timeline (custody spec §13): every round, claims, events, evidence metadata, report ids. */
export interface MonitorDetail {
  readonly delivery: MonitorDelivery;
  readonly rounds: readonly MonitorStage[];
  readonly claims: readonly {
    readonly id: string;
    readonly stage: HandoverStage;
    readonly round: number;
    readonly party: string;
    readonly claimedAt: Date | null;
    readonly receivedAt: Date;
  }[];
  readonly stateEvents: readonly {
    readonly at: Date;
    readonly fromStatus: string | null;
    readonly toStatus: string;
    readonly cause: string;
    readonly actorType: string;
  }[];
  readonly custodyEvents: readonly {
    readonly at: Date;
    readonly type: string;
    readonly actorType: string;
    readonly verifiedAt: Date | null;
    readonly claimedAt: Date | null;
    readonly flags: readonly string[];
  }[];
  readonly evidence: readonly {
    readonly id: string;
    readonly stage: string;
    readonly status: string;
    readonly uploadedByActorType: string;
    readonly capturedAt: Date | null;
    readonly uploadedAt: Date | null;
    readonly dueAt: Date | null;
    readonly flaggedAt: Date | null;
    readonly sizeBytes: number | null;
    readonly legalHold: boolean;
  }[];
  readonly reports: readonly {
    readonly id: string;
    readonly kind: 'EXCEPTION' | 'RECIPIENT';
    readonly type: string;
    readonly createdAt: Date;
  }[];
}

const stageOf = (r: MonitorStageRow): MonitorStage => ({
  stage: r.stage,
  round: r.round,
  windowStartsAt: r.window_starts_at,
  seatRevealAt: r.seat_reveal_at,
  seatRevealedAt: r.seat_revealed_at,
  syncDueAt: r.sync_due_at,
  syncAlertedAt: r.sync_alerted_at,
  approach30At: r.approach_30_at,
  arrivedAt: r.arrived_at,
  verifiedAt: r.verified_at,
  verifiedBySide: r.verified_by_side,
  claimedAt: r.claimed_at,
  attempts: r.attempts,
  lockedAt: r.locked_at,
  regeneratedCount: r.regenerated_count,
  reportPendingAt: r.report_pending_at,
});

/** The flags of a row, in `DELIVERY_MONITOR_FLAGS` order (custody spec §13). */
export function monitorFlags(
  d: MonitorDeliveryRow,
  stages: readonly MonitorStage[],
  now: Date,
  overdueBefore: Date,
): DeliveryMonitorFlag[] {
  const flags = new Set<DeliveryMonitorFlag>();
  if (d.early_delivery_flag) flags.add('EARLY');
  if (d.status === 'IN_TRANSIT' && d.expected_arrival_at.getTime() <= overdueBefore.getTime()) {
    flags.add('OVERDUE');
  }
  if (d.status === 'EXCEPTION') flags.add('EXCEPTION');
  for (const s of stages) {
    if (s.verifiedAt !== null) continue;
    if (s.reportPendingAt !== null) flags.add('PENDING_REPORT');
    if (d.status !== STAGE_LIVE_STATUS[s.stage]) continue;
    if (s.syncDueAt.getTime() <= now.getTime()) flags.add('SYNC_OVERDUE');
    if (s.claimedAt !== null) flags.add('CLAIMED');
    if (s.lockedAt !== null) flags.add('LOCKED');
  }
  return DELIVERY_MONITOR_FLAGS.filter((f) => flags.has(f));
}

const encodeCursor = (key: MonitorKey): string =>
  Buffer.from(`${key.sort_at.toISOString()}|${key.id}`, 'utf8').toString('base64url');

function decodeCursor(cursor: string): { at: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const at = iso === undefined ? new Date(Number.NaN) : new Date(iso);
  if (id === undefined || !UUID.test(id) || Number.isNaN(at.getTime())) {
    throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });
  }
  return { at, id };
}

/** The IST calendar day holding `now`, as UTC instants [start, end). */
export function istDay(now: Date): { start: Date; end: Date } {
  const start = Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  return { start: new Date(start), end: new Date(start + DAY_MS) };
}

@Injectable()
export class DeliveryMonitor {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
  ) {}

  /** `custody.monitor.list(view, cursor)`: one keyset page of the view, oldest problem first. */
  async list(
    view: CustodyMonitorView,
    cursor: string | undefined,
    limit: number,
  ): Promise<MonitorPage> {
    const after = cursor === undefined ? null : decodeCursor(cursor);
    const now = this.clock.now();
    const overdueBefore = await this.overdueBefore(now);
    const keyset = [after?.at ?? null, after?.id ?? null, limit + 1] as const;
    let keys: MonitorKey[];
    switch (view) {
      case 'today': {
        const day = istDay(now);
        keys = await this.db.query(monitorToday, ...keyset, day.start, day.end);
        break;
      }
      case 'overdue':
        keys = await this.db.query(monitorOverdue, ...keyset, overdueBefore);
        break;
      case 'pending-sync':
        keys = await this.db.query(monitorPendingSync, ...keyset, now);
        break;
      case 'claims':
        keys = await this.db.query(monitorClaims, ...keyset);
        break;
      case 'exceptions':
        keys = await this.db.query(monitorExceptions, ...keyset);
        break;
    }
    const pageKeys = keys.slice(0, limit);
    const last = pageKeys[pageKeys.length - 1];
    return {
      items: await this.rows(
        pageKeys.map((k) => k.id),
        now,
        overdueBefore,
      ),
      nextCursor: keys.length > limit && last !== undefined ? encodeCursor(last) : null,
    };
  }

  /** The rows of the listed deliveries, in the given order; unknown ids are left out (backoffice's `early` view). */
  async summaries(deliveryIds: readonly string[]): Promise<MonitorDelivery[]> {
    const now = this.clock.now();
    return this.rows(deliveryIds, now, await this.overdueBefore(now));
  }

  /** `custody.monitor.detail(deliveryId)`: the row and the custody timeline; null for an unknown delivery. */
  async detail(deliveryId: string): Promise<MonitorDetail | null> {
    if (!UUID.test(deliveryId)) return null;
    const now = this.clock.now();
    const [delivery] = await this.rows([deliveryId], now, await this.overdueBefore(now));
    if (delivery === undefined) return null;
    const rounds = await this.db.query(monitorAllStages, delivery.id);
    const claims = await this.db.query(monitorClaimsOf, delivery.id);
    const states = await this.db.query(monitorStateEvents, delivery.id);
    const events = await this.db.query(monitorCustodyEvents, delivery.id);
    const evidence = await this.db.query(monitorEvidence, delivery.id);
    const reports = await this.db.query(monitorReports, delivery.id);
    return {
      delivery,
      rounds: rounds.map(stageOf),
      claims: claims.map((c) => ({
        id: c.id,
        stage: c.stage,
        round: c.round,
        party: c.party,
        claimedAt: c.claimed_at,
        receivedAt: c.created_at,
      })),
      stateEvents: states.map((e) => ({
        at: e.created_at,
        fromStatus: e.from_status,
        toStatus: e.to_status,
        cause: e.cause,
        actorType: e.actor_type,
      })),
      custodyEvents: events.map((e) => ({
        at: e.created_at,
        type: e.type,
        actorType: e.actor_type,
        verifiedAt: e.verified_at,
        claimedAt: e.claimed_at,
        flags: e.flags ?? [],
      })),
      evidence: evidence.map((e) => ({
        id: e.id,
        stage: e.stage,
        status: e.status,
        uploadedByActorType: e.uploaded_by_actor_type,
        capturedAt: e.captured_at,
        uploadedAt: e.uploaded_at,
        dueAt: e.due_at,
        flaggedAt: e.flagged_at,
        sizeBytes: e.size_bytes,
        legalHold: e.legal_hold,
      })),
      reports: reports.map((r) => ({
        id: r.id,
        kind: r.kind,
        type: r.type,
        createdAt: r.created_at,
      })),
    };
  }

  /** Evidence counts by stage and status (the party delivery view, `GET /deliveries/{id}`). */
  async evidenceCounts(
    deliveryId: string,
  ): Promise<{ stage: EvidenceStage; status: EvidenceStatus; count: number }[]> {
    return this.db.query(evidenceCountsOf, deliveryId);
  }

  private async overdueBefore(now: Date): Promise<Date> {
    const graceHours = await this.config.get('CFG-DELIVERY-OVERDUE-GRACE');
    return new Date(now.getTime() - graceHours * HOUR_MS);
  }

  private async rows(
    ids: readonly string[],
    now: Date,
    overdueBefore: Date,
  ): Promise<MonitorDelivery[]> {
    const wanted = ids.filter((id) => UUID.test(id)).map((id) => id.toLowerCase());
    if (wanted.length === 0) return [];
    const deliveries = await this.db.query(monitorDeliveries, wanted);
    const stages = await this.db.query(monitorLatestStages, wanted);
    const byDelivery = new Map<string, MonitorStage[]>();
    for (const s of stages) {
      const list = byDelivery.get(s.delivery_id) ?? [];
      list.push(stageOf(s));
      byDelivery.set(s.delivery_id, list);
    }
    const found = new Map(deliveries.map((d) => [d.id, d]));
    return wanted.flatMap((id) => {
      const d = found.get(id);
      if (d === undefined) return [];
      const own = byDelivery.get(id) ?? [];
      return [
        {
          id: d.id,
          bookingId: d.booking_id,
          tripId: d.trip_id,
          status: d.status,
          exceptionCause: d.exception_cause,
          expectedArrivalAt: d.expected_arrival_at,
          overdueAlertedAt: d.overdue_alerted_at,
          earlyDeliveryFlag: d.early_delivery_flag,
          terminalAt: d.terminal_at,
          createdAt: d.created_at,
          stages: own,
          flags: monitorFlags(d, own, now, overdueBefore),
        },
      ];
    });
  }
}
