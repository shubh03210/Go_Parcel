// Outbox relay (worker; architecture §7.5; platform spec §5.2). Claims unrelayed events with
// FOR UPDATE SKIP LOCKED (two workers never take the same row), sends one pg-boss job per subscribing
// handler and marks the row relayed, all on one transaction: a row is relayed exactly once. A row whose
// send fails keeps relayed_at NULL, gets attempts + 1 and is retried on the next pass.
import { Logger } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Clock } from '../clock/clock.js';
import type { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';
import { handlersOf } from '../outbox/on-event.js';
import type { Jobs } from './jobs.js';

export const RELAY_BATCH = 100;

export interface OutboxRow {
  id: string;
  event_name: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: unknown;
  request_id: string | null;
}

/** What a handler job carries (ids and non-personal facts only, like the event). */
export interface EventJobData {
  readonly eventId: string;
  readonly event: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: unknown;
  readonly requestId: string | null;
}

const claimBatch = defineSql<[number], OutboxRow>(`
  SELECT id::text, event_name, aggregate_type, aggregate_id::text, payload, request_id
    FROM app.plt_outbox
   WHERE relayed_at IS NULL
   ORDER BY created_at, id
   LIMIT $1
     FOR UPDATE SKIP LOCKED`);
const markRelayed = defineSql<[string, Date]>(
  'UPDATE app.plt_outbox SET relayed_at = $2::timestamptz WHERE id = $1::uuid',
);
const countFailure = defineSql<[string]>(
  'UPDATE app.plt_outbox SET attempts = attempts + 1 WHERE id = $1::uuid',
);

export class OutboxRelay {
  private readonly logger = new Logger('OutboxRelay');
  private running = false;
  private loop: Promise<void> | undefined;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly jobs: Jobs,
    private readonly idleMs = 1_000,
  ) {}

  /** Polls every `idleMs` while idle, at once again while batches are full (no LISTEN connection). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = (async () => {
      while (this.running) {
        let relayed = 0;
        try {
          relayed = await this.relayBatch();
        } catch (error) {
          this.logger.error(
            `relay pass failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (relayed < RELAY_BATCH) await sleep(this.idleMs);
      }
    })();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loop;
  }

  /** One pass; returns how many rows it claimed. */
  relayBatch(limit = RELAY_BATCH): Promise<number> {
    return this.db.tx(async () => {
      const rows = await this.db.query(claimBatch, limit);
      for (const row of rows) {
        await this.db.savepoint('relay_row');
        try {
          for (const handler of handlersOf(row.event_name)) {
            const data: EventJobData = {
              eventId: row.id,
              event: row.event_name,
              aggregateType: row.aggregate_type,
              aggregateId: row.aggregate_id,
              payload: row.payload,
              requestId: row.request_id,
            };
            await this.jobs.send(handler, data);
          }
          await this.db.execute(markRelayed, row.id, this.clock.now());
        } catch (error) {
          await this.db.rollbackToSavepoint('relay_row');
          await this.db.execute(countFailure, row.id);
          this.logger.error(
            `event ${row.id} (${row.event_name}) not relayed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        await this.db.releaseSavepoint('relay_row');
      }
      return rows.length;
    });
  }
}
