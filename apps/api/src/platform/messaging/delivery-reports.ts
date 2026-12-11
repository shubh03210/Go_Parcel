// Delivery reports (platform spec §14.8): applies one provider status to its dispatch row, forward only, and
// emits `platform.message.delivery_reported` when the row FIRST reaches DELIVERED (directly or through READ)
// or FAILED, in the same transaction. The conditional update is the deduplication: a repeated, late or
// out-of-order status changes nothing and emits nothing. Used by the WhatsApp webhook and, for the console
// adapter, by the service itself.
import type { MessageFailureClass, MessageStatus } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { Metrics } from '../metrics/metrics.js';
import { Outbox } from '../outbox/outbox.js';
import { applyReport, type DispatchRow, lockByProviderId } from './dispatch-store.js';

/** Provider statuses the service understands (Graph webhook `statuses[].status`); others are ignored. */
export const PROVIDER_STATUSES = ['sent', 'delivered', 'read', 'failed'] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

export interface StatusReport {
  readonly providerMessageId: string;
  readonly status: ProviderStatus;
  /** The provider's time of the status (webhook `timestamp`). */
  readonly at: Date;
  /** FAILED only. */
  readonly failureClass?: MessageFailureClass;
  readonly providerErrorCode?: number | undefined;
}

/** `applied`: the row moved; `unchanged`: duplicate, late or out of order; `unknown`: no row has the id. */
export type ReportOutcome = 'applied' | 'unchanged' | 'unknown';

const RANK: Readonly<Record<MessageStatus, number>> = {
  REQUESTED: 0,
  SENT: 1,
  DELIVERED: 2,
  READ: 3,
  FAILED: 9,
  SUPPRESSED: 9,
};

interface Next {
  readonly status: MessageStatus;
  readonly sentAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly readAt: Date | null;
  readonly failedAt: Date | null;
  readonly failureClass: MessageFailureClass | null;
  readonly providerErrorCode: number | null;
}

/** The row after the report, or null when the report does not move it forward. */
function next(row: DispatchRow, report: StatusReport): Next | null {
  const base = {
    sentAt: row.sent_at,
    deliveredAt: row.delivered_at,
    readAt: row.read_at,
    failedAt: row.failed_at,
    failureClass: null,
    providerErrorCode: null,
  };
  const from = RANK[row.status];
  switch (report.status) {
    case 'sent':
      return from < RANK.SENT
        ? { ...base, status: 'SENT', sentAt: row.sent_at ?? report.at }
        : null;
    case 'delivered':
      return from < RANK.DELIVERED
        ? { ...base, status: 'DELIVERED', deliveredAt: report.at }
        : null;
    case 'read':
      return from < RANK.READ
        ? { ...base, status: 'READ', readAt: report.at, deliveredAt: row.delivered_at ?? report.at }
        : null;
    case 'failed':
      // Only from REQUESTED or SENT: a failure after delivery is ignored.
      return from <= RANK.SENT
        ? {
            ...base,
            status: 'FAILED',
            failedAt: report.at,
            failureClass: report.failureClass ?? 'PROVIDER',
            providerErrorCode: report.providerErrorCode ?? null,
          }
        : null;
  }
}

@Injectable()
export class DeliveryReports {
  private readonly logger = new Logger('Messaging');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
  ) {}

  async apply(report: StatusReport): Promise<ReportOutcome> {
    const result = await this.db.tx(async () => {
      const [row] = await this.db.query(lockByProviderId, report.providerMessageId);
      if (row === undefined) return { outcome: 'unknown' as const };
      const after = next(row, report);
      if (after === null) {
        if (report.status === 'failed' && RANK[row.status] < RANK.FAILED) {
          this.logger.log({ msg: 'failed report after delivery ignored', messageId: row.id });
        }
        return { outcome: 'unchanged' as const };
      }
      await this.db.execute(
        applyReport,
        row.id,
        row.status,
        after.status,
        after.sentAt,
        after.deliveredAt,
        after.readAt,
        after.failedAt,
        after.failureClass,
        after.providerErrorCode,
        this.clock.now(),
      );
      const firstDelivered = RANK[row.status] < RANK.DELIVERED && after.status !== 'FAILED';
      const failed = after.status === 'FAILED';
      if (firstDelivered && RANK[after.status] >= RANK.DELIVERED) {
        await this.emit(row, 'DELIVERED', null);
      } else if (failed) {
        await this.emit(row, 'FAILED', after.failureClass);
      }
      return {
        outcome: 'applied' as const,
        row,
        deliveredAt:
          firstDelivered && RANK[after.status] >= RANK.DELIVERED ? after.deliveredAt : null,
      };
    });
    // NFR-PERF-04 input (P2-12): send-to-delivery time of authentication codes, after the commit.
    if (result.outcome === 'applied' && result.row.kind === 'AUTH' && result.deliveredAt !== null) {
      const seconds = (result.deliveredAt.getTime() - result.row.requested_at.getTime()) / 1000;
      this.metrics.emit('messaging.otp_delivery_seconds', Math.max(0, seconds), 'Seconds', {
        adapter: result.row.adapter,
      });
    }
    return result.outcome;
  }

  private emit(
    row: DispatchRow,
    status: 'DELIVERED' | 'FAILED',
    failureClass: MessageFailureClass | null,
  ): Promise<string> {
    return this.outbox.emit({
      name: 'platform.message.delivery_reported',
      aggregateType: 'plt_message_dispatch',
      aggregateId: row.id,
      payload: {
        messageId: row.id,
        providerMessageId: row.provider_message_id,
        subjectType: row.subject_type,
        subjectId: row.subject_id,
        status,
        failureClass,
      },
    });
  }
}
