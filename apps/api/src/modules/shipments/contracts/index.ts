// Contracts `shipments` offers to other modules (shipments spec §6.3, §11.2, §11.3, §14; architecture §6.2). The only
// files of this module another module may import. Commands run on the caller's transaction (`db.tx` joins) and
// assume the caller holds the higher-ranked locks (arch §7.2). The `pricing.*` contracts are added by P3-07.
import type { Actor, RestrictionReason } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import {
  type RecipientContact,
  type ShipmentFacts,
  ShipmentLifecycle,
} from '../shipments/application/lifecycle.js';

export type { RecipientContact, ShipmentFacts } from '../shipments/application/lifecycle.js';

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

  /** OPEN → DRAFT on an owner restriction (marketplace P4-07). */
  unpublish(shipmentId: string, cause: RestrictionReason): Promise<void> {
    return this.lifecycle.unpublish(shipmentId, cause);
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
