// Support-case core (custody spec §11, OP-17, OP-29; backoffice spec §2.4; schema §8.4; PRD SUP-001; P6-07).
// `openCase` is the `BackofficeSupport.openCase` of custody spec §11.1: one case (and its first message, encrypted,
// AAD `ops_support_message.body_enc:<id>`) on the caller's transaction, at most one per source event. The staff
// reads of §11.3 (`SUPPORT_CASE_VIEW`, S, O, SA): a list with ids and codes only, and a detail that decrypts the
// messages and writes one `SUPPORT_CASE_VIEW` audit row in the same transaction. Commands are P9-07; user routes P8-05.
import {
  type Actor,
  SUPPORT_CASE_STATUSES,
  type SupportAuthorType,
  type SupportCaseCategory,
  type SupportCaseDetailResponse,
  type SupportCaseListQuery,
  type SupportCaseListResponse,
  type SupportCaseRaisedByType,
  type SupportCaseStatus,
  type SupportCaseSummary,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Audit } from '../../../platform/audit/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import {
  insertSupportCase,
  insertSupportCaseStateEvent,
  insertSupportMessage,
  listSupportCases,
  supportCaseById,
  supportCaseHistory,
  type SupportCaseRow,
  supportMessagesOf,
} from '../infrastructure/support-case.sql.js';

const PAGE_DEFAULT = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OpenSupportCase {
  readonly raisedByType: SupportCaseRaisedByType;
  readonly userId?: string | null;
  readonly deliveryId?: string | null;
  readonly bookingId?: string | null;
  readonly tripId?: string | null;
  readonly category: SupportCaseCategory;
  readonly firstMessage: {
    readonly authorType: SupportAuthorType;
    readonly authorId: string | null;
    readonly body: string;
  };
  readonly sourceEventId?: string | null;
}

/** AAD of a support message body (schema §8.4). */
export const supportMessageAad = (messageId: string): string =>
  `ops_support_message.body_enc:${messageId}`;

const summary = (row: SupportCaseRow): SupportCaseSummary => ({
  id: row.id,
  createdAt: row.created_at.toISOString(),
  raisedByType: row.raised_by_type,
  userId: row.user_id,
  deliveryId: row.delivery_id,
  bookingId: row.booking_id,
  tripId: row.trip_id,
  category: row.category,
  status: row.status,
  assignedStaffId: row.assigned_staff_id,
  resolvedAt: row.resolved_at?.toISOString() ?? null,
});

const encodeCursor = (at: Date, id: string): string =>
  Buffer.from(`${at.toISOString()}|${id}`, 'utf8').toString('base64url');

function decodeCursor(cursor: string): { at: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const at = iso === undefined ? new Date(Number.NaN) : new Date(iso);
  if (id === undefined || !UUID.test(id) || Number.isNaN(at.getTime())) {
    throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });
  }
  return { at, id };
}

function statusesOf(status: string | undefined): SupportCaseStatus[] | null {
  if (status === undefined || status.trim() === '') return null;
  const list = status.split(',').map((s) => s.trim());
  if (list.some((s) => !(SUPPORT_CASE_STATUSES as readonly string[]).includes(s))) {
    throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'status', code: 'invalid' }] });
  }
  return list as SupportCaseStatus[];
}

@Injectable()
export class SupportCases {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly audit: Audit,
    private readonly metrics: Metrics,
  ) {}

  /**
   * §11.1: the case (status OPEN), its first message and the `— → OPEN` state event; null when a case already exists
   * for `sourceEventId` (a replay). Metric `backoffice.support_case.opened_total{category}`.
   */
  async openCase(input: OpenSupportCase): Promise<string | null> {
    return this.db.tx(async () => {
      const now = this.clock.now();
      const [inserted] = await this.db.query(
        insertSupportCase,
        uuidv7(),
        now,
        input.raisedByType,
        input.userId ?? null,
        input.deliveryId ?? null,
        input.bookingId ?? null,
        input.tripId ?? null,
        input.category,
        input.sourceEventId ?? null,
      );
      if (inserted === undefined) return null;
      const messageId = uuidv7();
      await this.db.execute(
        insertSupportMessage,
        messageId,
        now,
        inserted.id,
        input.firstMessage.authorType,
        input.firstMessage.authorId,
        await this.crypto.encrypt(
          Buffer.from(input.firstMessage.body, 'utf8'),
          supportMessageAad(messageId),
        ),
      );
      await this.db.execute(
        insertSupportCaseStateEvent,
        uuidv7(),
        now,
        inserted.id,
        null,
        'OPEN',
        input.category,
        'SYSTEM',
        SYSTEM_ACTOR_ID,
        RequestContext.requestId() ?? 'none',
      );
      this.metrics.emit('backoffice.support_case.opened_total', 1, 'Count', {
        category: input.category,
      });
      return inserted.id;
    });
  }

  /** `GET /admin/support-cases`: newest first; ids and codes only (nothing decrypted, nothing audited). */
  async list(query: SupportCaseListQuery): Promise<SupportCaseListResponse> {
    const limit = query.limit ?? PAGE_DEFAULT;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const rows = await this.db.query(
      listSupportCases,
      query.deliveryId?.toLowerCase() ?? null,
      query.userId?.toLowerCase() ?? null,
      statusesOf(query.status),
      cursor?.at ?? null,
      cursor?.id ?? null,
      limit + 1,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(summary),
      nextCursor:
        rows.length > limit && last !== undefined ? encodeCursor(last.created_at, last.id) : null,
    };
  }

  /** `GET /admin/support-cases/{id}`: messages decrypted; one `SUPPORT_CASE_VIEW` audit row (ids only). */
  async detail(id: string, staff: Actor): Promise<SupportCaseDetailResponse> {
    return this.db.tx(async () => {
      const [row] = await this.db.query(supportCaseById, id);
      if (row === undefined) throw new DomainError('NOT_FOUND');
      const messages = await this.db.query(supportMessagesOf, id);
      const history = await this.db.query(supportCaseHistory, id);
      await this.audit.record({
        action: 'SUPPORT_CASE_VIEW',
        entityType: 'ops_support_case',
        entityId: row.id,
        actor: staff,
        after: { category: row.category, status: row.status, messages: messages.length },
      });
      return {
        ...summary(row),
        messages: await Promise.all(
          messages.map(async (m) => ({
            id: m.id,
            createdAt: m.created_at.toISOString(),
            authorType: m.author_type,
            authorId: m.author_id,
            body: (
              await this.crypto.decrypt(Buffer.from(m.body_enc), supportMessageAad(m.id))
            ).toString('utf8'),
          })),
        ),
        history: history.map((h) => ({
          fromStatus: h.from_status,
          toStatus: h.to_status,
          cause: h.cause,
          actorType: h.actor_type,
          at: h.created_at.toISOString(),
        })),
      };
    });
  }
}
