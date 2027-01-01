// Support-case subscribers (custody spec §11.2, OP-8, OP-17, OP-18; access spec §13; PRD SUP-001, AUTH-004; P6-07).
// Worker only. Each runs once per event (`plt_processed_event`) in the handler's transaction and opens at most one case
// per source event (`ops_support_case.source_event_id` UNIQUE, `ON CONFLICT DO NOTHING`). Text is read from the owning
// module's contract and stored only encrypted; nothing personal is logged.
//   custody.recipient.report_submitted → RECIPIENT / RECIPIENT_REPORT (every report until P8-03, OP-8)
//   access.recovery.rematch_failed     → USER / ACCOUNT_RECOVERY, SYSTEM message
//   custody.delivery.exception_opened  → USER (the traveler) / CUSTODY
import type { EventPayload } from '@goparcel/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { type EventMeta, OnEvent } from '../../../platform/outbox/index.js';
import { CustodyReports } from '../../custody/contracts/index.js';
import { SupportCases } from './support-cases.js';

@Injectable()
export class SupportCaseSubscriber {
  private readonly logger = new Logger('SupportCases');

  constructor(
    private readonly cases: SupportCases,
    private readonly reports: CustodyReports,
  ) {}

  /** §11.2 row 1: the report description is the first message (author RECIPIENT, id = the delivery id). */
  @OnEvent('custody.recipient.report_submitted', {
    handler: 'backoffice.open-support-case-recipient-report',
  })
  async onRecipientReport(
    payload: EventPayload<'custody.recipient.report_submitted'>,
    meta: EventMeta,
  ): Promise<void> {
    const report = await this.reports.get(payload.reportId);
    if (report === null) {
      this.logger.warn(`recipient report ${payload.reportId} not found; no case opened`);
      return;
    }
    this.opened(
      meta,
      await this.cases.openCase({
        raisedByType: 'RECIPIENT',
        deliveryId: payload.deliveryId,
        bookingId: payload.bookingId,
        category: 'RECIPIENT_REPORT',
        firstMessage: {
          authorType: 'RECIPIENT',
          authorId: payload.deliveryId,
          body: report.description,
        },
        sourceEventId: meta.eventId,
      }),
    );
  }

  /** §11.2 row 2: no personal data in the message (purpose and cause codes only). */
  @OnEvent('access.recovery.rematch_failed', {
    handler: 'backoffice.open-support-case-rematch-failed',
  })
  async onRematchFailed(
    payload: EventPayload<'access.recovery.rematch_failed'>,
    meta: EventMeta,
  ): Promise<void> {
    this.opened(
      meta,
      await this.cases.openCase({
        raisedByType: 'USER',
        userId: payload.userId,
        category: 'ACCOUNT_RECOVERY',
        firstMessage: {
          authorType: 'SYSTEM',
          authorId: null,
          body: `Selfie re-match failed (${payload.purpose}, ${payload.cause})`,
        },
        sourceEventId: meta.eventId,
      }),
    );
  }

  /** §11.2 row 3 (OP-18): the traveler's exception description is the first message (author USER). */
  @OnEvent('custody.delivery.exception_opened', {
    handler: 'backoffice.open-support-case-exception',
  })
  async onExceptionOpened(
    payload: EventPayload<'custody.delivery.exception_opened'>,
    meta: EventMeta,
  ): Promise<void> {
    const report = await this.reports.getException(payload.reportId);
    if (report === null) {
      this.logger.warn(`exception report ${payload.reportId} not found; no case opened`);
      return;
    }
    this.opened(
      meta,
      await this.cases.openCase({
        raisedByType: 'USER',
        userId: report.reportedByUserId,
        deliveryId: payload.deliveryId,
        bookingId: payload.bookingId,
        category: 'CUSTODY',
        firstMessage: {
          authorType: 'USER',
          authorId: report.reportedByUserId,
          body: report.description,
        },
        sourceEventId: meta.eventId,
      }),
    );
  }

  private opened(meta: EventMeta, id: string | null): void {
    if (id === null) this.logger.debug(`no new support case for event ${meta.eventId} (replay)`);
  }
}
