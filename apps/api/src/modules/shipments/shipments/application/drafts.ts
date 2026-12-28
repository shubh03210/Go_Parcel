// Draft and autosave (shipments spec §4.1; SHIP-001, SHIP-004; App Flow §5.1). `POST /shipments` creates a DRAFT
// with any subset of the fields; `PATCH /shipments/{id}` changes any subset while the parcel is a DRAFT (an OPEN
// parcel is never edited directly → `STATE_CONFLICT`). Checks are per field; completeness waits for publish (§5).
// No KYC and no user lock for drafts; the shipment is locked FOR UPDATE (rank 3), so a PATCH racing a publish waits
// and then sees OPEN.
import {
  type Actor,
  DECLARED_VALUE_PAISE,
  normalizePhoneE164,
  type ProblemIssue,
  type ShipmentDraftRequest,
  type ShipmentResponse,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Crypto } from '../../../../platform/crypto/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { NetworkMatching } from '../../../network/contracts/index.js';
import { type DraftFacts, draftFieldIssues, issue } from '../domain/shipment-rules.js';
import {
  categoryById,
  type DraftColumns,
  insertShipment,
  type ShipmentRow,
  updateDraft,
} from '../infrastructure/shipments.sql.js';
import { ShipmentRecords } from './shipment-records.js';

/** The stored draft columns, with the recipient ciphertexts. */
interface DraftValues {
  originCityId: string | null;
  destinationCityId: string | null;
  sizeClass: ShipmentRow['size_class'];
  weightG: number | null;
  categoryId: string | null;
  description: string | null;
  declaredValuePaise: number | null;
  fragile: boolean;
  windowStart: Date | null;
  windowEnd: Date | null;
  recipientNameEnc: Buffer | null;
  recipientPhoneEnc: Buffer | null;
  recipientPhoneHmac: Buffer | null;
  recipientIsSender: boolean;
  recipientConsent: boolean;
  paymentMethod: ShipmentRow['payment_method'];
}

const EMPTY: DraftValues = {
  originCityId: null,
  destinationCityId: null,
  sizeClass: null,
  weightG: null,
  categoryId: null,
  description: null,
  declaredValuePaise: null,
  fragile: false,
  windowStart: null,
  windowEnd: null,
  recipientNameEnc: null,
  recipientPhoneEnc: null,
  recipientPhoneHmac: null,
  recipientIsSender: false,
  recipientConsent: false,
  paymentMethod: null,
};

const buf = (v: Uint8Array | null): Buffer | null => (v === null ? null : Buffer.from(v));

function valuesOf(row: ShipmentRow): DraftValues {
  return {
    originCityId: row.origin_city_id,
    destinationCityId: row.destination_city_id,
    sizeClass: row.size_class,
    weightG: row.weight_g,
    categoryId: row.category_id,
    description: row.description,
    declaredValuePaise: row.declared_value_paise,
    fragile: row.fragile,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    recipientNameEnc: buf(row.recipient_name_enc),
    recipientPhoneEnc: buf(row.recipient_phone_enc),
    recipientPhoneHmac: buf(row.recipient_phone_hmac),
    recipientIsSender: row.recipient_is_sender,
    recipientConsent: row.recipient_consent,
    paymentMethod: row.payment_method,
  };
}

const columns = (v: DraftValues): DraftColumns => [
  v.originCityId,
  v.destinationCityId,
  v.sizeClass,
  v.weightG,
  v.categoryId,
  v.description,
  v.declaredValuePaise,
  v.fragile,
  v.windowStart,
  v.windowEnd,
  v.recipientNameEnc,
  v.recipientPhoneEnc,
  v.recipientPhoneHmac,
  v.recipientIsSender,
  v.recipientConsent,
  v.paymentMethod,
];

export function factsOf(v: DraftValues): DraftFacts {
  return {
    originCityId: v.originCityId,
    destinationCityId: v.destinationCityId,
    sizeClass: v.sizeClass,
    weightG: v.weightG,
    categoryId: v.categoryId,
    description: v.description,
    declaredValuePaise: v.declaredValuePaise,
    windowStart: v.windowStart,
    windowEnd: v.windowEnd,
    recipientIsSender: v.recipientIsSender,
    recipientHasContact: v.recipientNameEnc !== null && v.recipientPhoneEnc !== null,
    recipientConsent: v.recipientConsent,
    paymentMethod: v.paymentMethod,
  };
}

export function rowFacts(row: ShipmentRow): DraftFacts {
  return factsOf(valuesOf(row));
}

const dateOrNull = (v: string | null): Date | null => (v === null ? null : new Date(v));

@Injectable()
export class ShipmentDrafts {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly crypto: Crypto,
    private readonly records: ShipmentRecords,
    private readonly network: NetworkMatching,
  ) {}

  /** `POST /shipments` (§4.1): a DRAFT with the given fields and the `CREATED` state event. */
  async create(senderId: string, input: ShipmentDraftRequest): Promise<ShipmentResponse> {
    const id = this.records.newId();
    const actor: Actor = { type: 'USER', id: senderId };
    await this.db.tx(async () => {
      const values = await this.merge(id, EMPTY, input);
      await this.db.execute(insertShipment, id, this.clock.now(), senderId, ...columns(values));
      await this.records.stateEvent(id, null, 'DRAFT', 'CREATED', actor);
    });
    return this.records.ownerView(await this.records.row(id, senderId));
  }

  /** `PATCH /shipments/{id}` (§4.1): own DRAFT only (`NOT_FOUND`, `STATE_CONFLICT`). */
  async update(
    senderId: string,
    shipmentId: string,
    input: ShipmentDraftRequest,
  ): Promise<ShipmentResponse> {
    await this.records.row(shipmentId, senderId);
    await this.db.tx(async () => {
      const row = await this.records.lock(shipmentId, senderId);
      if (row.status !== 'DRAFT') {
        throw new DomainError('STATE_CONFLICT', { currentStatus: row.status });
      }
      const values = await this.merge(shipmentId, valuesOf(row), input);
      const updated = await this.db.query(
        updateDraft,
        shipmentId,
        this.clock.now(),
        ...columns(values),
      );
      if (updated.length === 0) await this.records.conflict(shipmentId);
    });
    return this.records.ownerView(await this.records.row(shipmentId, senderId));
  }

  /** The patch merged over `base`, after the per-field checks of §4.1; the recipient is encrypted here. */
  private async merge(
    shipmentId: string,
    base: DraftValues,
    input: ShipmentDraftRequest,
  ): Promise<DraftValues> {
    const touched = new Set(
      Object.entries(input)
        .filter(([, v]) => v !== undefined)
        .map(([k]) => k),
    );
    const next: DraftValues = { ...base };
    if (input.originCityId !== undefined) next.originCityId = input.originCityId;
    if (input.destinationCityId !== undefined) next.destinationCityId = input.destinationCityId;
    if (input.sizeClass !== undefined) next.sizeClass = input.sizeClass;
    if (input.weightG !== undefined) next.weightG = input.weightG;
    if (input.categoryId !== undefined) next.categoryId = input.categoryId;
    if (input.description !== undefined) next.description = input.description;
    if (input.declaredValuePaise !== undefined) next.declaredValuePaise = input.declaredValuePaise;
    if (input.fragile !== undefined) next.fragile = input.fragile;
    if (input.windowStart !== undefined) next.windowStart = dateOrNull(input.windowStart);
    if (input.windowEnd !== undefined) next.windowEnd = dateOrNull(input.windowEnd);
    if (input.paymentMethod !== undefined) next.paymentMethod = input.paymentMethod;

    const issues: ProblemIssue[] = [
      ...(await this.cityIssues(input)),
      ...(await this.categoryIssues(input.categoryId)),
      ...draftFieldIssues(factsOf(next), touched, {
        now: this.clock.now(),
        maxWeightG: await this.records.weightLimits(),
      }),
    ];
    if (issues.length > 0) throw new DomainError('VALIDATION_FAILED', { errors: issues });
    if (input.declaredValuePaise !== undefined && input.declaredValuePaise !== null) {
      await this.requireWithinCap(input.declaredValuePaise);
    }

    if (input.recipient !== undefined) {
      const r = input.recipient;
      if (r === null) {
        Object.assign(next, {
          recipientNameEnc: null,
          recipientPhoneEnc: null,
          recipientPhoneHmac: null,
          recipientIsSender: false,
          recipientConsent: false,
        });
      } else if (r.isSender === true) {
        // OP-4: no recipient name or phone is stored; the hidden consent box counts as ticked (SHIP-001).
        Object.assign(next, {
          recipientNameEnc: null,
          recipientPhoneEnc: null,
          recipientPhoneHmac: null,
          recipientIsSender: true,
          recipientConsent: true,
        });
      } else if (r.name !== undefined && r.phone !== undefined) {
        const phone = normalizePhoneE164(r.phone);
        Object.assign(next, {
          recipientNameEnc: await this.records.encrypt('recipient_name_enc', shipmentId, r.name),
          recipientPhoneEnc: await this.records.encrypt('recipient_phone_enc', shipmentId, phone),
          recipientPhoneHmac: this.crypto.blindIndex('PHONE', phone),
          recipientIsSender: false,
          recipientConsent: r.consent ?? false,
        });
      }
    }
    return next;
  }

  /** Origin and destination: active cities of the master list (PD-14; `network.cities.get`). */
  private async cityIssues(input: ShipmentDraftRequest): Promise<ProblemIssue[]> {
    const wanted = (['originCityId', 'destinationCityId'] as const).flatMap((path) => {
      const id = input[path];
      return id === undefined || id === null ? [] : [{ path, id }];
    });
    if (wanted.length === 0) return [];
    const cities = await this.network.cities(wanted.map((w) => w.id));
    return wanted.flatMap(({ path, id }) => {
      const city = cities.find((c) => c.id === id);
      if (city === undefined) return [issue(path, 'unknown')];
      return city.active ? [] : [issue(path, 'inactive')];
    });
  }

  /** An active category that is not prohibited (SHIP-002 "not selectable"). */
  private async categoryIssues(categoryId: string | null | undefined): Promise<ProblemIssue[]> {
    if (categoryId === undefined || categoryId === null) return [];
    const [category] = await this.db.query(categoryById, categoryId);
    if (category === undefined) return [issue('categoryId', 'unknown')];
    if (category.prohibited) return [issue('categoryId', 'prohibited')];
    return category.active ? [] : [issue('categoryId', 'inactive')];
  }

  /**
   * `CFG-DECLARED-VALUE-CAP` (OP-3: already at autosave, again at publish) and never above the database bound:
   * above → `DECLARED_VALUE_ABOVE_CAP` with `capPaise` and the field path.
   */
  async requireWithinCap(declaredValuePaise: number): Promise<void> {
    const cap = Math.min(await this.config.get('CFG-DECLARED-VALUE-CAP'), DECLARED_VALUE_PAISE.max);
    if (declaredValuePaise > cap) {
      throw new DomainError('DECLARED_VALUE_ABOVE_CAP', {
        capPaise: cap,
        errors: [issue('declaredValuePaise', 'above_cap')],
      });
    }
  }
}
