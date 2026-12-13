// Messaging incidents (platform spec §6.5, §14.9; architecture §7.7, §8.9): while one is open, custody relaxes
// the code-delivery rules and the login page shows a status message. The messaging health job opens one when
// the WhatsApp channel fails (P2-02); ops close it (backoffice). Reads are direct (no cache): custody calls
// isOpen() inside its transaction (arch §7.2). Only `GET /api/v1/meta` reads through a short cache.
import type { MessagingIncidentCause } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../clock/clock.js';
import { Db } from '../db/db.js';
import { defineSql } from '../db/sql.js';

/** How old the meta endpoint's answer may be (platform spec §14.9: at most 30 s). */
export const INCIDENT_CACHE_MS = 30_000;

/** The one cause after PD-59 (platform spec OP-13). */
const DEFAULT_CAUSE: MessagingIncidentCause = 'WHATSAPP_FAILING';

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
const current = defineSql<[string], { id: string }>(
  `SELECT id::text FROM app.plt_messaging_incident WHERE cause = $1 AND closed_at IS NULL`,
);

@Injectable()
export class MessagingIncidents {
  private cached: { open: boolean; at: number } | undefined;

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
  async close(staffId: string, cause: MessagingIncidentCause = DEFAULT_CAUSE): Promise<boolean> {
    const rows = await this.db.tx(() => this.db.query(close, cause, this.clock.now(), staffId));
    return rows.length === 1;
  }

  async isOpen(cause: MessagingIncidentCause = DEFAULT_CAUSE): Promise<boolean> {
    return (await this.current(cause)) !== null;
  }

  /** Id of the open incident, or null. Direct read. */
  async current(cause: MessagingIncidentCause = DEFAULT_CAUSE): Promise<string | null> {
    const [row] = await this.db.query(current, cause);
    return row?.id ?? null;
  }

  /** `isOpen()` through a per-process cache of at most 30 s (`GET /api/v1/meta`, platform spec §14.9). */
  async isOpenCached(): Promise<boolean> {
    const now = this.clock.now().getTime();
    if (this.cached !== undefined && now - this.cached.at < INCIDENT_CACHE_MS) {
      return this.cached.open;
    }
    const isOpen = await this.isOpen();
    this.cached = { open: isOpen, at: now };
    return isOpen;
  }
}
