// Messaging incidents (platform spec §6.5, architecture §7.7): while one is open, custody relaxes the
// code-delivery rules. P1 has the storage and these functions; the alert that opens an incident comes with
// P2-02 and the ops endpoints with backoffice. Reads are direct (no cache): custody calls isOpen() inside
// its transaction (arch §7.2).
import type { MessagingIncidentCause } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';

const open = defineSql<[string, Date, string, string], { id: string }>(`
  INSERT INTO app.plt_messaging_incident (id, updated_at, cause, opened_at, opened_by)
  VALUES ($1::uuid, $2, $3, $2, $4)
  ON CONFLICT (cause) WHERE closed_at IS NULL DO NOTHING
  RETURNING id::text`);
const close = defineSql<[string, Date, string], { id: string }>(`
  UPDATE app.plt_messaging_incident
     SET closed_at = $2, closed_by = $3::uuid, updated_at = $2, version = version + 1
   WHERE cause = $1 AND closed_at IS NULL
  RETURNING id::text`);
const isOpen = defineSql<[string], { open: boolean }>(
  `SELECT EXISTS (SELECT 1 FROM app.plt_messaging_incident WHERE cause = $1 AND closed_at IS NULL) AS open`,
);

@Injectable()
export class MessagingIncidents {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /** Opens an incident (openedBy: `SYSTEM` or a staff id); null if one with this cause is already open. */
  async open(cause: MessagingIncidentCause, openedBy: string): Promise<string | null> {
    const now = this.clock.now();
    const [row] = await this.db.tx(() =>
      this.db.query(open, uuidv7({ msecs: now.getTime() }), now, cause, openedBy),
    );
    return row?.id ?? null;
  }

  /** Closes the open incident; returns false if none was open. */
  async close(
    staffId: string,
    cause: MessagingIncidentCause = 'BOTH_CHANNELS_FAILING',
  ): Promise<boolean> {
    const rows = await this.db.tx(() => this.db.query(close, cause, this.clock.now(), staffId));
    return rows.length === 1;
  }

  async isOpen(cause: MessagingIncidentCause = 'BOTH_CHANNELS_FAILING'): Promise<boolean> {
    const [row] = await this.db.query(isOpen, cause);
    return row?.open ?? false;
  }
}
