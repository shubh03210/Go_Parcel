// Master-data reads for the screens (network spec §2.6, §10.1, OP-4; ROUTE-001, ROUTE-002): the active cities for the
// parcel form (PD-14) and the active places for trip stops. Meeting points are listed only when public (ROUTE-002).
import type {
  CityListResponse,
  PlaceListQuery,
  PlaceListResponse,
  PlaceType,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Db } from '../../../../platform/db/index.js';
import { activeCities, activePlaces } from '../infrastructure/routes.sql.js';

@Injectable()
export class MasterData {
  constructor(private readonly db: Db) {}

  async cities(pilotOnly: boolean): Promise<CityListResponse> {
    const rows = await this.db.query(activeCities, pilotOnly);
    return {
      items: rows.map((r) => ({ id: r.id, name: r.name, nameHi: r.name_hi, state: r.state })),
    };
  }

  async places(filter: PlaceListQuery): Promise<PlaceListResponse> {
    const rows = await this.db.query(activePlaces, filter.cityId ?? null, filter.type ?? null);
    return {
      items: rows.map((r) => ({
        id: r.id,
        type: r.type as PlaceType,
        name: r.name,
        nameHi: r.name_hi,
        code: r.code,
        cityId: r.city_id,
        location: { lat: r.lat, lon: r.lon },
      })),
    };
  }
}
