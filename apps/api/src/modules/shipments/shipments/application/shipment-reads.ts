// Owner reads and the parcel form's lists (shipments spec §4.2, §9; OP-8, OP-19; T-SHP-02).
import {
  SIZE_CLASSES,
  type ShipmentCategoriesResponse,
  type ShipmentListQuery,
  type ShipmentListResponse,
  type ShipmentResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { decodeCursor, encodeCursor } from '../domain/shipment-rules.js';
import { allCategories, listShipments } from '../infrastructure/shipments.sql.js';
import { ShipmentRecords } from './shipment-records.js';

const toIso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

@Injectable()
export class ShipmentReads {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly records: ShipmentRecords,
  ) {}

  /** `GET /shipments/{id}`: own parcel, any status; another user's or unknown → `NOT_FOUND`. */
  async get(senderId: string, shipmentId: string): Promise<ShipmentResponse> {
    return this.records.ownerView(await this.records.row(shipmentId, senderId));
  }

  /** `GET /shipments`: own parcels, newest first; without `status` every status but CANCELLED (OP-19). */
  async list(senderId: string, query: ShipmentListQuery): Promise<ShipmentListResponse> {
    const limit = query.limit ?? 20;
    const after = query.cursor === undefined ? null : decodeCursor(query.cursor);
    if (query.cursor !== undefined && after === null) {
      throw new DomainError('VALIDATION_FAILED', { errors: [{ path: 'cursor', code: 'invalid' }] });
    }
    const rows = await this.db.query(
      listShipments,
      senderId,
      query.status ?? null,
      after?.createdAt ?? null,
      after?.id ?? null,
      limit + 1,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => ({
        id: r.id,
        status: r.status,
        originCityId: r.origin_city_id,
        destinationCityId: r.destination_city_id,
        sizeClass: r.size_class,
        windowEnd: toIso(r.window_end),
        expiresAt: toIso(r.expires_at),
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      })),
      nextCursor:
        rows.length > limit && last !== undefined ? encodeCursor(last.created_at, last.id) : null,
    };
  }

  /**
   * `GET /shipment-categories` (OP-8): active categories that are not prohibited (SHIP-002 "not selectable"), the
   * names of the active prohibited ones for the declaration page, and `CFG-SIZE-DIMENSIONS` per class (T-SHP-02).
   */
  async categories(): Promise<ShipmentCategoriesResponse> {
    const rows = await this.db.query(allCategories);
    const dimensions = await this.config.get('CFG-SIZE-DIMENSIONS');
    return {
      items: rows
        .filter((c) => c.active && !c.prohibited)
        .map((c) => ({ id: c.id, code: c.code, name: c.name, nameHi: c.name_hi })),
      prohibitedExamples: rows.filter((c) => c.active && c.prohibited).map((c) => c.name),
      sizeClasses: SIZE_CLASSES.map((sizeClass) => ({ sizeClass, ...dimensions[sizeClass] })),
    };
  }
}
