// Dues reads (money spec §10.2; PAY-009, PAY-010, PD-58; P5-07): the real implementations behind
// `MoneyDues.hasUnpaidSenderDues` and `MoneyDues.cashThrottled` (the P3/P4 stubs; signatures unchanged) and the
// `GET /me/dues` summary. All read `ldg_v_party_dues` / `ldg_dues_item`: written-off dues count, items whose reversal
// is decided do not.
import type { DuesRole, DuesSource } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import {
  openLinkOfPerson,
  outstandingItemsOfPerson,
  partyDues,
  throttledTravelers,
} from '../infrastructure/dues.sql.js';

export interface DuesSummaryItem {
  readonly id: string;
  readonly role: DuesRole;
  readonly source: DuesSource;
  readonly bookingId: string | null;
  readonly amountPaise: number;
  readonly outstandingPaise: number;
  readonly createdAt: string;
  readonly writtenOff: boolean;
}

/** `MoneyDues.getSummary` (§10.2): the body of `GET /me/dues`. */
export interface DuesSummary {
  readonly totalPaise: number;
  readonly senderPaise: number;
  readonly travelerPaise: number;
  readonly writtenOffPaise: number;
  readonly oldestUnpaidAt: string | null;
  readonly items: DuesSummaryItem[];
  readonly openLink: {
    readonly id: string;
    readonly amountPaise: number;
    readonly expiresAt: string;
    readonly url: string;
  } | null;
}

@Injectable()
export class DuesReads {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
  ) {}

  /** Any unpaid sender dues, any amount (written-off included) → `DUES_BLOCKED` at publish, request, accept. */
  async hasUnpaidSenderDues(userId: string): Promise<boolean> {
    const [row] = await this.db.query(partyDues, userId);
    return row !== undefined && Number(row.sender_outstanding_paise) > 0;
  }

  /** Travelers whose traveler dues reach `CFG-DUES-THROTTLE` (traveler role only, PAY-009); one query. */
  async cashThrottled(travelerIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (travelerIds.length === 0) return new Set();
    const threshold = await this.config.get('CFG-DUES-THROTTLE');
    const rows = await this.db.query(throttledTravelers, [...travelerIds], threshold);
    const found = new Set(rows.map((r) => r.person_id.toLowerCase()));
    // Answer in the caller's spelling of each id.
    return new Set(travelerIds.filter((id) => found.has(id.toLowerCase())));
  }

  /** §10.2 `getSummary`: totals, the outstanding items oldest first, and the open unexpired link with its URL. */
  async getSummary(userId: string): Promise<DuesSummary> {
    const [[totals], items, [link]] = await Promise.all([
      this.db.query(partyDues, userId),
      this.db.query(outstandingItemsOfPerson, userId),
      this.db.query(openLinkOfPerson, userId),
    ]);
    const now = this.clock.now().getTime();
    return {
      totalPaise: Number(totals?.total_outstanding_paise ?? 0),
      senderPaise: Number(totals?.sender_outstanding_paise ?? 0),
      travelerPaise: Number(totals?.traveler_outstanding_paise ?? 0),
      writtenOffPaise: Number(totals?.written_off_outstanding_paise ?? 0),
      oldestUnpaidAt: totals?.oldest_unpaid_at?.toISOString() ?? null,
      items: items.map((i) => ({
        id: i.id,
        role: i.role,
        source: i.source,
        bookingId: i.booking_id,
        amountPaise: i.amount_paise,
        outstandingPaise: i.amount_paise - i.paid_amount_paise - i.reversed_amount_paise,
        createdAt: i.created_at.toISOString(),
        writtenOff: i.written_off_at !== null,
      })),
      openLink:
        link !== undefined && link.checkout_url !== null && link.expires_at.getTime() > now
          ? {
              id: link.id,
              amountPaise: link.amount_paise,
              expiresAt: link.expires_at.toISOString(),
              url: link.checkout_url,
            }
          : null,
    };
  }
}
