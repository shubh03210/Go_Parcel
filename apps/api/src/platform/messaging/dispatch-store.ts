// plt_message_dispatch (platform spec §14.4, OP-9): one row per message; never the number, the code, the
// parameters or a body. Every write runs in its own short transaction that locks nothing else, so it never
// joins (or delays) a business transaction.
import type {
  Language,
  MessageFailureClass,
  MessageKind,
  MessageStatus,
  MessageSubjectType,
  MessagingAdapterName,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';

export interface NewDispatch {
  readonly kind: MessageKind;
  readonly subjectType: MessageSubjectType;
  readonly subjectId: string;
  readonly adapter: MessagingAdapterName;
  readonly template: string;
  readonly language: Language;
  /** REQUESTED before a provider call; SUPPRESSED or FAILED (CIRCUIT_OPEN) when no call is made. */
  readonly status: Extract<MessageStatus, 'REQUESTED' | 'SUPPRESSED' | 'FAILED'>;
  readonly failureClass?: MessageFailureClass;
}

/** A row as the delivery-report path reads it. */
export interface DispatchRow {
  readonly id: string;
  readonly kind: MessageKind;
  readonly subject_type: MessageSubjectType;
  readonly subject_id: string;
  readonly adapter: MessagingAdapterName;
  readonly status: MessageStatus;
  readonly provider_message_id: string;
  readonly requested_at: Date;
  readonly sent_at: Date | null;
  readonly delivered_at: Date | null;
  readonly read_at: Date | null;
  readonly failed_at: Date | null;
}

const insert = defineSql<
  [string, Date, string, string, string, string, string, string, string, string | null]
>(`
  INSERT INTO app.plt_message_dispatch
    (id, updated_at, kind, subject_type, subject_id, channel, adapter, template, language, status,
     failure_class, requested_at, failed_at)
  VALUES ($1::uuid, $2::timestamptz, $3, $4, $5::uuid, 'WHATSAPP', $6, $7, $8, $9, $10::text,
          $2::timestamptz, CASE WHEN $9::text = 'FAILED' THEN $2::timestamptz END)`);

// Step 6: guarded by status = 'REQUESTED', in case a delivery report already moved the row.
const markSent = defineSql<[string, string, Date]>(`
  UPDATE app.plt_message_dispatch
     SET status = 'SENT', provider_message_id = $2, sent_at = $3::timestamptz,
         updated_at = $3::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'REQUESTED'`);

const markFailed = defineSql<[string, string, number | null, Date]>(`
  UPDATE app.plt_message_dispatch
     SET status = 'FAILED', failure_class = $2, provider_error_code = $3::integer,
         failed_at = $4::timestamptz, updated_at = $4::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = 'REQUESTED'`);

/** The row a provider message id names, locked for the delivery report's update. */
export const lockByProviderId = defineSql<[string], DispatchRow>(`
  SELECT id::text, kind, subject_type, subject_id::text, adapter, status, provider_message_id,
         requested_at, sent_at, delivered_at, read_at, failed_at
    FROM app.plt_message_dispatch
   WHERE provider_message_id = $1
     FOR UPDATE`);

/** Moves a row forward; guarded by the status it was read with. */
export const applyReport = defineSql<
  [
    string,
    string,
    string,
    Date | null,
    Date | null,
    Date | null,
    Date | null,
    string | null,
    number | null,
    Date,
  ]
>(`
  UPDATE app.plt_message_dispatch
     SET status = $3, sent_at = $4::timestamptz, delivered_at = $5::timestamptz, read_at = $6::timestamptz,
         failed_at = $7::timestamptz, failure_class = $8::text, provider_error_code = $9::integer,
         updated_at = $10::timestamptz, version = version + 1
   WHERE id = $1::uuid AND status = $2`);

@Injectable()
export class DispatchStore {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Inserts and commits a row; returns its id (UUIDv7). */
  async insert(row: NewDispatch): Promise<string> {
    const now = this.clock.now();
    const id = uuidv7({ msecs: now.getTime() });
    await this.db.tx(() =>
      this.db.execute(
        insert,
        id,
        now,
        row.kind,
        row.subjectType,
        row.subjectId,
        row.adapter,
        row.template,
        row.language,
        row.status,
        row.failureClass ?? null,
      ),
    );
    return id;
  }

  async markSent(id: string, providerMessageId: string): Promise<boolean> {
    const now = this.clock.now();
    return (await this.db.tx(() => this.db.execute(markSent, id, providerMessageId, now))) === 1;
  }

  async markFailed(
    id: string,
    failureClass: MessageFailureClass,
    providerErrorCode: number | undefined,
  ): Promise<boolean> {
    const now = this.clock.now();
    const changed = await this.db.tx(() =>
      this.db.execute(markFailed, id, failureClass, providerErrorCode ?? null, now),
    );
    return changed === 1;
  }
}
