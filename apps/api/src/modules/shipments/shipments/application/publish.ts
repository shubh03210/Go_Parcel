// Parcel publish (shipments spec §5; SHIP-002, SHIP-003, PAY-010; arch §7.3, §7.7, §8.1; Plan P3-06). The route
// serves SUSPENDED accounts to this use case (OP-5), so the order is exactly — first failure wins, one transaction:
//   dues (`money`) → DUES_BLOCKED → access.requireActive (rank 1, FOR SHARE) → ACCOUNT_RESTRICTED / _SUSPENDED →
//   KYC → KYC_REQUIRED → shipment FOR UPDATE (rank 3), DRAFT → completeness, category, weight (VALIDATION_FAILED)
//   → declared-value cap → declaration → switches (direct read) → SERVICE_PAUSED → DRAFT → OPEN + declaration row +
//   state event + `shipments.shipment.published`.
import {
  type Actor,
  type ShipmentPublishRequest,
  type ShipmentPublishResponse,
  type SwitchRef,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Crypto } from '../../../../platform/crypto/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { Outbox } from '../../../../platform/outbox/index.js';
import { Switches } from '../../../../platform/switches/index.js';
import { AccessAccounts, AccessKyc } from '../../../access/contracts/index.js';
import { MoneyDues } from '../../../money/contracts/index.js';
import { NetworkMatching } from '../../../network/contracts/index.js';
import { checkDeclaration, completenessIssues, issue } from '../domain/shipment-rules.js';
import { categoryById, insertDeclaration } from '../infrastructure/shipments.sql.js';
import { rowFacts, ShipmentDrafts } from './drafts.js';
import { declarationContext, ShipmentRecords } from './shipment-records.js';

@Injectable()
export class ShipmentPublisher {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly outbox: Outbox,
    private readonly metrics: Metrics,
    private readonly switches: Switches,
    private readonly records: ShipmentRecords,
    private readonly drafts: ShipmentDrafts,
    private readonly dues: MoneyDues,
    private readonly accounts: AccessAccounts,
    private readonly kyc: AccessKyc,
    private readonly network: NetworkMatching,
  ) {}

  /** `POST /shipments/{id}/publish`: the sender's own parcel (else `NOT_FOUND`). */
  async publish(
    senderId: string,
    shipmentId: string,
    body: ShipmentPublishRequest,
    ip: string | null,
  ): Promise<ShipmentPublishResponse> {
    let outcome = 'ERROR';
    try {
      await this.records.row(shipmentId, senderId);
      const actor: Actor = { type: 'USER', id: senderId };
      const result = await this.db.tx(async () => {
        // 2.1 Dues first (P3-06, P3-11; PAY-010, PD-58).
        if (await this.dues.hasUnpaidSenderDues(senderId)) throw new DomainError('DUES_BLOCKED');
        // 2.2 Account (rank 1, FOR SHARE), 2.3 KYC (SHIP-003; KYC-001 AC 1: the draft is kept).
        await this.accounts.requireActive(senderId);
        const kycStatus = await this.kyc.getKycStatus(senderId);
        if (kycStatus !== 'VERIFIED') throw new DomainError('KYC_REQUIRED', { kycStatus });
        // 2.4 The shipment (rank 3).
        const row = await this.records.lock(shipmentId, senderId);
        if (row.status !== 'DRAFT') {
          throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
        }
        // 2.5 SHIP-002 eligibility.
        const now = this.clock.now();
        const issues = completenessIssues(rowFacts(row), {
          now,
          maxWeightG: await this.records.weightLimits(),
        });
        if (row.category_id !== null) {
          const [category] = await this.db.query(categoryById, row.category_id);
          if (category === undefined || category.prohibited || !category.active) {
            issues.push(
              issue('categoryId', category?.prohibited === true ? 'prohibited' : 'inactive'),
            );
          }
        }
        if (issues.length > 0) throw new DomainError('VALIDATION_FAILED', { errors: issues });
        if (row.declared_value_paise !== null) {
          await this.drafts.requireWithinCap(row.declared_value_paise);
        }
        const declaration = checkDeclaration(body.declaration);
        if (!declaration.ok) {
          throw new DomainError('VALIDATION_FAILED', { errors: declaration.issues });
        }
        // 2.6 Switches, read directly inside the transaction (arch §7.7). No city-pair row → no scoped switch →
        // ON (OP-17).
        const origin = row.origin_city_id ?? '';
        const destination = row.destination_city_id ?? '';
        const pair = await this.network.cityPair(origin, destination);
        await this.requireSwitches([
          'SWITCH-NEW-BOOKINGS',
          ...(pair === null ? [] : [{ key: 'SWITCH-CITY-PAIR' as const, scopeId: pair.id }]),
        ]);
        // 2.7 DRAFT → OPEN; expires_at = window_end (SHIP-005).
        const expiresAt = await this.records.transition(
          shipmentId,
          'DRAFT',
          'OPEN',
          'PUBLISHED',
          actor,
        );
        const declarationId = this.records.newId();
        await this.db.execute(
          insertDeclaration,
          declarationId,
          now,
          shipmentId,
          body.declaration?.textVersion ?? '',
          await this.crypto.encrypt(
            Buffer.from(declaration.typedName, 'utf8'),
            declarationContext(declarationId),
          ),
          ip === null ? null : this.crypto.blindIndex('RATE_LIMIT', ip),
        );
        if (row.size_class === null || expiresAt === null) {
          throw new Error('a published shipment has a size class and an expiry');
        }
        await this.outbox.emit({
          name: 'shipments.shipment.published',
          aggregateType: 'shp_shipment',
          aggregateId: shipmentId,
          payload: {
            shipmentId,
            originCityId: origin,
            destinationCityId: destination,
            sizeClass: row.size_class,
          },
        });
        return { status: 'OPEN' as const, expiresAt: expiresAt.toISOString() };
      });
      outcome = 'OK';
      return result;
    } catch (error) {
      if (error instanceof DomainError) outcome = error.code;
      throw error;
    } finally {
      this.metrics.emit('shipments.publish_total', 1, 'Count', { outcome });
    }
  }

  /** `SERVICE_PAUSED` with every paused switch (`switches`) and the first as `switchKey` (§5.3 step 6). */
  private async requireSwitches(refs: readonly SwitchRef[]): Promise<void> {
    try {
      await this.switches.requireOnTx(refs);
    } catch (error) {
      if (error instanceof DomainError && error.code === 'SERVICE_PAUSED') {
        const switches = (error.extra?.['switches'] ?? []) as readonly string[];
        throw new DomainError('SERVICE_PAUSED', { switches, switchKey: switches[0] ?? null });
      }
      throw error;
    }
  }
}
