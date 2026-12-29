// Contracts `shipments` offers to other modules (shipments spec §6.3, §11.2, §11.3, §14; architecture §6.2). The only
// files of this module another module may import. Commands run on the caller's transaction (`db.tx` joins) and
// assume the caller holds the higher-ranked locks (arch §7.2). `pricing.*` (§8.3, §14) is `ShipmentPricing` (P3-07).
import type { Actor, CascadeTrigger, ShipmentStatus } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import {
  isUsable,
  type Leg,
  type LegPrice,
  Pricing,
  type Quote,
  type QuoteInput,
} from '../pricing/application/pricing.js';
import {
  type RecipientContact,
  type ShipmentFacts,
  ShipmentLifecycle,
} from '../shipments/application/lifecycle.js';

export type { RecipientContact, ShipmentFacts } from '../shipments/application/lifecycle.js';
export type { Leg, LegPrice, Quote, QuoteInput } from '../pricing/application/pricing.js';

/** `shipments.*` (§6.3): lifecycle commands for marketplace and custody, the expiry read, facts and contact. */
@Injectable()
export class ShipmentCommands {
  constructor(private readonly lifecycle: ShipmentLifecycle) {}

  /** OPEN → DRAFT (SHIP-004); marketplace P4-11 calls it after cancelling REQUESTED/OFFERED bookings. */
  withdraw(shipmentId: string, actor: Actor): Promise<void> {
    return this.lifecycle.withdraw(shipmentId, actor);
  }

  /** DRAFT/OPEN → CANCELLED (SHIP-006); else `CANCEL_NOT_ALLOWED`. Marketplace P4-11. */
  cancel(shipmentId: string, actor: Actor): Promise<void> {
    return this.lifecycle.cancel(shipmentId, actor);
  }

  /** OPEN → DRAFT on an owner restriction, suspension or re-verification (`UNPUBLISHED:<trigger>`, marketplace P4-07). */
  unpublish(shipmentId: string, cause: CascadeTrigger): Promise<void> {
    return this.lifecycle.unpublish(shipmentId, cause);
  }

  /** The sender's parcel ids in `statuses` (marketplace P4-07 cascade; marketplace OP-6). */
  listIdsBySender(senderId: string, statuses: readonly ShipmentStatus[]): Promise<string[]> {
    return this.lifecycle.listIdsBySender(senderId, statuses);
  }

  /** OPEN parcels with `expires_at ≤ now` (P4-05 sweeper). */
  listDueExpire(now: Date, limit?: number): Promise<string[]> {
    return this.lifecycle.listDueExpire(now, limit);
  }

  /** OPEN → EXPIRED when due (SHIP-005); else `STATE_CONFLICT`. */
  expire(shipmentId: string, actor?: Actor): Promise<void> {
    return this.lifecycle.expire(shipmentId, actor);
  }

  lock(shipmentId: string, actor?: Actor): Promise<void> {
    return this.lifecycle.lock(shipmentId, actor);
  }

  unlock(shipmentId: string, cause: string, actor?: Actor): Promise<void> {
    return this.lifecycle.unlock(shipmentId, cause, actor);
  }

  markPickedUp(shipmentId: string, actor?: Actor): Promise<void> {
    return this.lifecycle.markPickedUp(shipmentId, actor);
  }

  close(shipmentId: string, outcome: string, actor?: Actor): Promise<void> {
    return this.lifecycle.close(shipmentId, outcome, actor);
  }

  reopen(shipmentId: string, actor?: Actor): Promise<void> {
    return this.lifecycle.reopen(shipmentId, actor);
  }

  /** Non-personal fields (marketplace P4): never the recipient. */
  getFacts(shipmentId: string): Promise<ShipmentFacts> {
    return this.lifecycle.getFacts(shipmentId);
  }

  /** The recipient's contact, logged in `shp_sensitive_access` per field (comms / custody P4–P6, staff P9-07b). */
  getRecipientContact(
    shipmentId: string,
    viewer: Actor,
    purpose: string,
  ): Promise<RecipientContact | null> {
    return this.lifecycle.getRecipientContact(shipmentId, viewer, purpose);
  }

  /** Recipient data of finished parcels untouched since `before` (backoffice retention, P9). */
  anonymiseRecipients(before: Date): Promise<number> {
    return this.lifecycle.anonymiseRecipients(before);
  }
}

/** `pricing.*` (§8.3, §14): quotes and match prices for marketplace (P4). */
@Injectable()
export class ShipmentPricing {
  constructor(private readonly pricing: Pricing) {}

  /**
   * One `prc_quote` for (parcel, trip, pickup, delivery, method) on the caller's transaction: the trip's route
   * distance between the stops (never the city pair), `valid_until = now + CFG-QUOTE-TTL`. Stops not on the trip,
   * out of order or without distances → `VALIDATION_FAILED`; no price, config unset or earning below
   * `CFG-MIN-TRAVELER-EARNING` → `QUOTE_UNAVAILABLE` with `reason`, no row.
   */
  createQuote(input: QuoteInput): Promise<Quote> {
    return this.pricing.createQuote(input);
  }

  /** A quote by id; `NOT_FOUND` when absent. */
  getQuote(quoteId: string): Promise<Quote> {
    return this.pricing.getQuote(quoteId);
  }

  /** `now < valid_until`: only for creating a request or offer; an attached quote is honoured (PRICE-003, PD-15). */
  isUsable(quote: Pick<Quote, 'validUntil'>, now: Date): boolean {
    return isUsable(quote, now);
  }

  /** The same calculation as a quote for each leg, nothing written (match lists, PD-50 price sort). */
  priceForMatch(legs: readonly Leg[]): Promise<LegPrice[]> {
    return this.pricing.priceLegs(legs);
  }
}
