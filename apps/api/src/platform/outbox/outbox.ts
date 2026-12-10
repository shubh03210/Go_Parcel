// Kernel `outbox.emit` (architecture §7.5; platform spec §5.1): writes an integration event into plt_outbox
// on the current transaction, so the event exists exactly when the business change commits.
import { Injectable } from '@nestjs/common';
import { EVENTS, type EventName, type EventPayload } from '@goparcel/contracts';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { NoTransactionError } from '../db/errors.js';
import { defineSql } from '../db/sql.js';
import { RequestContext } from '../request/request-context.js';

const insertEvent = defineSql<[string, string, string, string, string, Date, string | null]>(`
  INSERT INTO app.plt_outbox (id, event_name, aggregate_type, aggregate_id, payload, created_at, request_id)
  VALUES ($1::uuid, $2, $3, $4::uuid, $5::jsonb, $6::timestamptz, $7)`);

export interface EmitInput<N extends EventName> {
  readonly name: N;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: EventPayload<N>;
}

@Injectable()
export class Outbox {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Validates the payload against its contract and inserts the event; returns the event id (UUIDv7). */
  async emit<N extends EventName>(input: EmitInput<N>): Promise<string> {
    if (!this.db.inTransaction()) throw new NoTransactionError('outbox.emit');
    const payload: unknown = EVENTS[input.name].parse(input.payload);
    const id = uuidv7();
    await this.db.execute(
      insertEvent,
      id,
      input.name,
      input.aggregateType,
      input.aggregateId,
      JSON.stringify(payload),
      this.clock.now(),
      RequestContext.requestId() ?? null,
    );
    return id;
  }
}
