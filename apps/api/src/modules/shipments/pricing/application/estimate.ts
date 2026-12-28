// Draft estimate (shipments spec §8.4; SHIP-001, PRICE-001, PD-37; arch §8.4): the price of the city-pair distance
// for the draft's size and payment method (ONLINE when unset). Any status of the sender's own parcel; nothing is
// persisted and no quote or booking ever reads it (PRICE-001: quotes use the trip's route distance).
import type { ShipmentEstimateResponse } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Metrics } from '../../../../platform/metrics/index.js';
import { NetworkMatching } from '../../../network/contracts/index.js';
import { ShipmentRecords } from '../../shipments/application/shipment-records.js';
import { price } from '../domain/price.js';
import { Pricing } from './pricing.js';

@Injectable()
export class ShipmentEstimates {
  constructor(
    private readonly records: ShipmentRecords,
    private readonly network: NetworkMatching,
    private readonly pricing: Pricing,
    private readonly metrics: Metrics,
  ) {}

  /** `GET /shipments/{id}/estimate`: the sender's own parcel (else `NOT_FOUND`). */
  async estimate(senderId: string, shipmentId: string): Promise<ShipmentEstimateResponse> {
    const result = await this.compute(senderId, shipmentId);
    this.metrics.emit('shipments.estimate_total', 1, 'Count', {
      available: String(result.available),
    });
    return result;
  }

  private async compute(senderId: string, shipmentId: string): Promise<ShipmentEstimateResponse> {
    const row = await this.records.row(shipmentId, senderId);
    const { origin_city_id: origin, destination_city_id: destination, size_class: size } = row;
    if (origin === null || destination === null || size === null) {
      return { available: false, reason: 'INCOMPLETE' };
    }
    const pair = await this.network.cityPair(origin, destination);
    if (pair === null) return { available: false, reason: 'NO_CITY_PAIR' };
    const snapshot = await this.pricing.snapshot();
    if (snapshot === null) return { available: false, reason: 'NOT_PRICED' };
    const result = price(size, pair.distanceM, row.payment_method ?? 'ONLINE', snapshot.cfg);
    if ('unpriced' in result) {
      this.metrics.emit('pricing.unpriced_total', 1, 'Count', { reason: result.unpriced });
      return { available: false, reason: 'NOT_PRICED' };
    }
    return {
      available: true,
      estimatePaise: result.P,
      distanceM: pair.distanceM,
      band: result.band,
    };
  }
}
