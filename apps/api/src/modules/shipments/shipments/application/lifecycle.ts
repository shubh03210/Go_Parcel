// Shipment status changes other than publish (shipments spec §3, §6; SHIP-004 … SHIP-006) and the reads offered to
// higher modules (§6.3, §11.2, §11.3). The commands join the caller's transaction and assume the caller's locks;
// the user routes (withdraw, cancel) lock the shipment FOR UPDATE (rank 3) first. From P4 the user routes go through
// marketplace P4-11, which cancels REQUESTED/OFFERED bookings in the same transaction.
import {
  type Actor,
  type CascadeTrigger,
  type PaymentMethod,
  type ShipmentSensitiveField,
  type ShipmentStatus,
  type SizeClass,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { AccessProfiles } from '../../../access/contracts/index.js';
import { CANCELLABLE_STATUSES } from '../domain/shipment-rules.js';
import {
  anonymiseRecipients,
  categoryById,
  expireShipment,
  insertShipmentSensitiveAccess,
  listDueExpire,
  shipmentIdsBySender,
} from '../infrastructure/shipments.sql.js';
import { ShipmentRecords } from './shipment-records.js';

export const SYSTEM_ACTOR: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };

/** Non-personal facts of a parcel (§6.3 `getFacts`): never the recipient (schema §2, §11.1). */
export interface ShipmentFacts {
  readonly id: string;
  readonly senderId: string;
  readonly status: ShipmentStatus;
  readonly originCityId: string | null;
  readonly destinationCityId: string | null;
  readonly sizeClass: SizeClass | null;
  readonly weightG: number | null;
  readonly categoryId: string | null;
  /** The category's English name (marketplace OP-6: booking and request screens, BOOK-002). */
  readonly categoryName: string | null;
  /** The sender's contents description (marketplace OP-6). */
  readonly description: string | null;
  readonly fragile: boolean;
  readonly windowStart: Date | null;
  readonly windowEnd: Date | null;
  readonly declaredValuePaise: number | null;
  readonly paymentMethod: PaymentMethod | null;
  readonly publishedAt: Date | null;
  readonly expiresAt: Date | null;
}

/** The recipient's contact (§11.2); for "send to myself" the sender's own number from access (OP-4). */
export interface RecipientContact {
  readonly recipientIsSender: boolean;
  readonly name: string | null;
  readonly phoneE164: string | null;
}

@Injectable()
export class ShipmentLifecycle {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly records: ShipmentRecords,
    private readonly profiles: AccessProfiles,
  ) {}

  // --- user routes (§6.1, §6.2) ----------------------------------------------------------------------------

  /** `POST /shipments/{id}/withdraw`: own parcel; no account guard (a restricted sender may still withdraw). */
  async withdrawOwn(senderId: string, shipmentId: string): Promise<{ status: 'DRAFT' }> {
    await this.records.row(shipmentId, senderId);
    await this.db.tx(async () => {
      await this.records.lock(shipmentId, senderId);
      await this.withdraw(shipmentId, { type: 'USER', id: senderId });
    });
    return { status: 'DRAFT' };
  }

  /** `POST /shipments/{id}/cancel` (App Flow "Delete draft"): own parcel; no account guard. */
  async cancelOwn(senderId: string, shipmentId: string): Promise<{ status: 'CANCELLED' }> {
    await this.records.row(shipmentId, senderId);
    await this.db.tx(async () => {
      await this.records.lock(shipmentId, senderId);
      await this.cancel(shipmentId, { type: 'USER', id: senderId });
    });
    return { status: 'CANCELLED' };
  }

  // --- commands (§6.3) -------------------------------------------------------------------------------------

  /**
   * OPEN → DRAFT (`WITHDRAWN`, SHIP-004): `published_at` and `expires_at` keep their values; the next publish needs a
   * new declaration. Any other status → `STATE_CONFLICT` (a LOCKED parcel has a live booking).
   */
  withdraw(shipmentId: string, actor: Actor): Promise<void> {
    return this.step(shipmentId, 'OPEN', 'DRAFT', 'WITHDRAWN', actor);
  }

  /** DRAFT or OPEN → CANCELLED (SHIP-006); other statuses → `CANCEL_NOT_ALLOWED` with `currentStatus`. */
  async cancel(shipmentId: string, actor: Actor): Promise<void> {
    await this.db.tx(async () => {
      const row = await this.records.row(shipmentId);
      if (!CANCELLABLE_STATUSES.includes(row.status)) {
        throw new DomainError('CANCEL_NOT_ALLOWED', { currentStatus: row.status });
      }
      await this.records.transition(shipmentId, row.status, 'CANCELLED', 'CANCELLED', actor);
    });
  }

  /** OPEN → DRAFT on an owner restriction (`UNPUBLISHED:<reason>`; marketplace P4-07). */
  unpublish(shipmentId: string, cause: CascadeTrigger): Promise<void> {
    return this.step(shipmentId, 'OPEN', 'DRAFT', `UNPUBLISHED:${cause}`, SYSTEM_ACTOR);
  }

  /** The sender's parcels in `statuses`, by id (marketplace P4-07 cascade enumeration; marketplace OP-6). */
  async listIdsBySender(senderId: string, statuses: readonly ShipmentStatus[]): Promise<string[]> {
    return (await this.db.query(shipmentIdsBySender, senderId, [...statuses])).map((r) => r.id);
  }

  /** OPEN parcels whose window has ended, oldest first (the P4-05 sweeper's read). */
  async listDueExpire(now: Date, limit = 100): Promise<string[]> {
    return (await this.db.query(listDueExpire, now, limit)).map((r) => r.id);
  }

  /** OPEN with `expires_at ≤ now` → EXPIRED (SHIP-005); not due or not OPEN → `STATE_CONFLICT`. */
  async expire(shipmentId: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    await this.db.tx(async () => {
      const [updated] = await this.db.query(expireShipment, shipmentId, this.clock.now());
      if (updated === undefined) {
        const row = await this.records.row(shipmentId);
        throw new DomainError('STATE_CONFLICT', {
          currentStatus: row.status,
          ...(row.status === 'OPEN' ? { reason: 'not_due' } : {}),
        });
      }
      await this.records.stateEvent(shipmentId, 'OPEN', 'EXPIRED', 'EXPIRED', actor);
    });
  }

  /** OPEN → LOCKED (a booking was accepted; marketplace P4). */
  lock(shipmentId: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    return this.step(shipmentId, 'OPEN', 'LOCKED', 'LOCKED', actor);
  }

  /** LOCKED → OPEN (`UNLOCKED:<cause>`; the booking ended before pickup). */
  unlock(shipmentId: string, cause: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    return this.step(shipmentId, 'LOCKED', 'OPEN', `UNLOCKED:${cause}`, actor);
  }

  /** LOCKED → IN_DELIVERY (`PICKED_UP`; custody P6). */
  markPickedUp(shipmentId: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    return this.step(shipmentId, 'LOCKED', 'IN_DELIVERY', 'PICKED_UP', actor);
  }

  /** IN_DELIVERY → CLOSED (`CLOSED:<outcome>`). */
  close(shipmentId: string, outcome: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    return this.step(shipmentId, 'IN_DELIVERY', 'CLOSED', `CLOSED:${outcome}`, actor);
  }

  /** CLOSED → IN_DELIVERY (`REOPENED`; a custody case reopened). */
  reopen(shipmentId: string, actor: Actor = SYSTEM_ACTOR): Promise<void> {
    return this.step(shipmentId, 'CLOSED', 'IN_DELIVERY', 'REOPENED', actor);
  }

  private async step(
    shipmentId: string,
    from: ShipmentStatus,
    to: ShipmentStatus,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    await this.db.tx(() => this.records.transition(shipmentId, from, to, cause, actor));
  }

  // --- reads (§6.3, §11.2, §11.3) --------------------------------------------------------------------------

  /** `shipments.getFacts(id)`: non-personal fields only (`NOT_FOUND` for an unknown id). */
  async getFacts(shipmentId: string): Promise<ShipmentFacts> {
    const row = await this.records.row(shipmentId);
    return {
      id: row.id,
      senderId: row.sender_id,
      status: row.status,
      originCityId: row.origin_city_id,
      destinationCityId: row.destination_city_id,
      sizeClass: row.size_class,
      weightG: row.weight_g,
      categoryId: row.category_id,
      categoryName:
        row.category_id === null
          ? null
          : ((await this.db.query(categoryById, row.category_id))[0]?.name ?? null),
      description: row.description,
      fragile: row.fragile,
      windowStart: row.window_start,
      windowEnd: row.window_end,
      declaredValuePaise: row.declared_value_paise,
      paymentMethod: row.payment_method,
      publishedAt: row.published_at,
      expiresAt: row.expires_at,
    };
  }

  /**
   * `shipments.getRecipientContact(id, viewer, purpose)` (§11.2; arch §8.13): decrypts the recipient's name and
   * phone and writes one `shp_sensitive_access` row per decrypted field on the caller's transaction —
   * `STAFF_REVEAL` for staff (purpose = the reason), `RECIPIENT_CONTACT_DECRYPT` otherwise (purpose
   * `notification:<id>`). "Send to myself" resolves the sender's own number through access, which logs it (OP-4).
   * Null when the contact was anonymised or never given.
   */
  async getRecipientContact(
    shipmentId: string,
    viewer: Actor,
    purpose: string,
  ): Promise<RecipientContact | null> {
    return this.db.tx(async () => {
      const row = await this.records.row(shipmentId);
      if (row.recipient_is_sender) {
        const contact = await this.profiles.getContactForNotification(
          row.sender_id,
          purpose.replace(/^notification:/, ''),
        );
        return contact === null
          ? null
          : { recipientIsSender: true, name: null, phoneE164: contact.phoneE164 };
      }
      if (row.recipient_name_enc === null && row.recipient_phone_enc === null) return null;
      const now = this.clock.now();
      const kind = viewer.type === 'STAFF' ? 'STAFF_REVEAL' : 'RECIPIENT_CONTACT_DECRYPT';
      const fields: [ShipmentSensitiveField, Uint8Array | null][] = [
        ['recipient_name', row.recipient_name_enc],
        ['recipient_phone', row.recipient_phone_enc],
      ];
      for (const [field, value] of fields) {
        if (value === null) continue;
        await this.db.execute(
          insertShipmentSensitiveAccess,
          this.records.newId(),
          now,
          shipmentId,
          kind,
          field,
          viewer.type,
          viewer.type === 'SYSTEM' ? null : viewer.id,
          purpose,
        );
      }
      return {
        recipientIsSender: false,
        name: await this.records.decrypt('recipient_name_enc', row.id, row.recipient_name_enc),
        phoneE164: await this.records.decrypt(
          'recipient_phone_enc',
          row.id,
          row.recipient_phone_enc,
        ),
      };
    });
  }

  /**
   * `shipments.anonymiseRecipients(before)` (§11.3; schema §10; called by `backoffice.retention`, P9): nulls the
   * recipient ciphertexts and blind index of finished parcels untouched since `before`. Returns how many changed.
   */
  async anonymiseRecipients(before: Date): Promise<number> {
    return (await this.db.query(anonymiseRecipients, before, this.clock.now())).length;
  }
}
