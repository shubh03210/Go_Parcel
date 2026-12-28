// Shared shipment persistence (shipments spec §3, §4.2, §11.1): the row with the ownership check, conditional status
// changes with their state event, the encrypted recipient columns and the owner's view.
import {
  type Actor,
  type ShipmentResponse,
  type ShipmentStatus,
  type SizeClass,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Crypto } from '../../../../platform/crypto/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { isUuid } from '../domain/shipment-rules.js';
import {
  insertShipmentStateEvent,
  latestDeclaration,
  shipmentById,
  type ShipmentRow,
  transitionShipment,
} from '../infrastructure/shipments.sql.js';

export type RecipientColumn = 'recipient_name_enc' | 'recipient_phone_enc';

/** AAD of an encrypted shipment column (§4.1, §11.1): `shp_shipment.<column>:<shipmentId>`. */
export const shipmentContext = (column: RecipientColumn, shipmentId: string): string =>
  `shp_shipment.${column}:${shipmentId}`;

/** AAD of the typed declaration name (§5.1): `shp_declaration.typed_name_enc:<declarationId>`. */
export const declarationContext = (declarationId: string): string =>
  `shp_declaration.typed_name_enc:${declarationId}`;

const toIso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

@Injectable()
export class ShipmentRecords {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly config: Config,
  ) {}

  /** The shipment; `NOT_FOUND` when absent or (with `ownerId`) someone else's — no existence leak (§9). */
  async row(shipmentId: string, ownerId?: string): Promise<ShipmentRow> {
    const [row] = isUuid(shipmentId) ? await this.db.query(shipmentById, shipmentId) : [];
    if (row === undefined || (ownerId !== undefined && row.sender_id !== ownerId)) {
      throw new DomainError('NOT_FOUND');
    }
    return row;
  }

  /** Locks the shipment FOR UPDATE (rank 3, §2.3) on the current transaction and reads it again. */
  async lock(shipmentId: string, ownerId?: string): Promise<ShipmentRow> {
    if (isUuid(shipmentId)) await this.db.lockSet([{ table: 'shp_shipment', keys: [shipmentId] }]);
    return this.row(shipmentId, ownerId);
  }

  /**
   * A new row id: UUIDv7 on the process's monotonic generator, so rows written in one millisecond (several state
   * events of one transaction) keep their order; `created_at` comes from the injected clock.
   */
  newId(): string {
    return uuidv7();
  }

  /**
   * A status change (§3): conditional UPDATE from `from`; zero rows → `STATE_CONFLICT` with the current status.
   * Writes the state event in the same transaction. Returns the row's `expires_at` after the change.
   */
  async transition(
    shipmentId: string,
    from: ShipmentStatus,
    to: ShipmentStatus,
    cause: string,
    actor: Actor,
  ): Promise<Date | null> {
    const [updated] = await this.db.query(
      transitionShipment,
      shipmentId,
      from,
      to,
      this.clock.now(),
    );
    if (updated === undefined) await this.conflict(shipmentId);
    await this.stateEvent(shipmentId, from, to, cause, actor);
    return updated?.expires_at ?? null;
  }

  async stateEvent(
    shipmentId: string,
    from: ShipmentStatus | null,
    to: ShipmentStatus,
    cause: string,
    actor: Actor,
  ): Promise<void> {
    await this.db.execute(
      insertShipmentStateEvent,
      this.newId(),
      this.clock.now(),
      shipmentId,
      from,
      to,
      cause,
      actor.type,
      actor.id,
      RequestContext.requestId() ?? 'none',
    );
  }

  /** Throws `STATE_CONFLICT` with the shipment's current status. */
  async conflict(shipmentId: string): Promise<never> {
    const [row] = await this.db.query(shipmentById, shipmentId);
    throw new DomainError('STATE_CONFLICT', { currentStatus: row?.status ?? 'UNKNOWN' });
  }

  async encrypt(column: RecipientColumn, shipmentId: string, value: string): Promise<Buffer> {
    return this.crypto.encrypt(Buffer.from(value, 'utf8'), shipmentContext(column, shipmentId));
  }

  async decrypt(
    column: RecipientColumn,
    shipmentId: string,
    value: Uint8Array | null,
  ): Promise<string | null> {
    return value === null
      ? null
      : (
          await this.crypto.decrypt(Buffer.from(value), shipmentContext(column, shipmentId))
        ).toString('utf8');
  }

  /** The class weight limit of `CFG-SIZE-DIMENSIONS` (OP-2), read once per command. */
  async weightLimits(): Promise<(sizeClass: SizeClass) => number> {
    const dimensions = await this.config.get('CFG-SIZE-DIMENSIONS');
    return (sizeClass) => dimensions[sizeClass].maxWeightG;
  }

  /** The owner's view (§4.2): every field, the recipient decrypted (own data, not logged — OP-13). */
  async ownerView(row: ShipmentRow): Promise<ShipmentResponse> {
    const [declaration] = await this.db.query(latestDeclaration, row.id);
    return {
      id: row.id,
      status: row.status,
      originCityId: row.origin_city_id,
      destinationCityId: row.destination_city_id,
      sizeClass: row.size_class,
      weightG: row.weight_g,
      categoryId: row.category_id,
      description: row.description,
      declaredValuePaise: row.declared_value_paise,
      fragile: row.fragile,
      windowStart: toIso(row.window_start),
      windowEnd: toIso(row.window_end),
      recipient: {
        isSender: row.recipient_is_sender,
        name: await this.decrypt('recipient_name_enc', row.id, row.recipient_name_enc),
        phone: await this.decrypt('recipient_phone_enc', row.id, row.recipient_phone_enc),
        consent: row.recipient_consent,
      },
      paymentMethod: row.payment_method,
      published: row.published_at !== null,
      publishedAt: toIso(row.published_at),
      expiresAt: toIso(row.expires_at),
      cancelledAt: toIso(row.cancelled_at),
      declarationSignedAt: toIso(declaration?.signed_at ?? null),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}
