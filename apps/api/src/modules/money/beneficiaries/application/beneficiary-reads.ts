// Beneficiary reads and anonymisation (money spec §12.1 "Read", §12.2, §19; P5-08): `GET /me/beneficiaries`,
// `MoneyBeneficiaries.getVerified` (P8 payout run, "awaiting account" screens, PD-07) and `anonymiseSubject`. Masked
// values only leave money. Stateless; provided in both `MoneyModule` and `BeneficiariesModule`.
import type { BeneficiariesResponse, BeneficiaryKind } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import {
  anonymiseBeneficiaries,
  beneficiaryChangedAt,
  latestPendingOfPerson,
  verifiedOfPerson,
} from '../infrastructure/beneficiary.sql.js';

const HOUR_MS = 60 * 60_000;

/** `MoneyBeneficiaries.getVerified` (§12.2). */
export interface VerifiedBeneficiary {
  readonly beneficiaryId: string;
  readonly kind: BeneficiaryKind;
  readonly masked: string;
  readonly payeeRef: string | null;
}

@Injectable()
export class BeneficiaryReads {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
  ) {}

  /** §12.1 "Read": the VERIFIED account, the newest PENDING one (`IN_REVIEW` after a name mismatch) and the hold. */
  async view(personId: string): Promise<BeneficiariesResponse> {
    const [current] = await this.db.query(verifiedOfPerson, personId);
    const [pending] = await this.db.query(latestPendingOfPerson, personId);
    const [user] = await this.db.query(beneficiaryChangedAt, personId);
    const changedAt = user?.beneficiary_changed_at ?? null;
    const until = changedAt === null ? null : await this.holdUntil(changedAt);
    return {
      current:
        current === undefined || current.verified_at === null
          ? null
          : {
              id: current.id,
              kind: current.kind as BeneficiaryKind,
              masked: current.masked,
              verifiedAt: current.verified_at.toISOString(),
            },
      pending:
        pending === undefined
          ? null
          : {
              id: pending.id,
              kind: pending.kind as BeneficiaryKind,
              masked: pending.masked,
              status: pending.name_match_bp === null ? 'PENDING' : 'IN_REVIEW',
            },
      holdUntil: until?.toISOString() ?? null,
    };
  }

  /**
   * `beneficiary_changed_at + CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE` while it is still ahead (the hold notice,
   * PD-56); null once it has passed (the P8 payout run reads the same rule, arch §8.1).
   */
  async holdUntil(changedAt: Date): Promise<Date | null> {
    const hours = await this.config.get('CFG-PAYOUT-HOLD-AFTER-BENEFICIARY-CHANGE');
    const until = new Date(changedAt.getTime() + hours * HOUR_MS);
    return until.getTime() > this.clock.now().getTime() ? until : null;
  }

  /** §12.2: the person's VERIFIED account, or null. */
  async getVerified(personId: string): Promise<VerifiedBeneficiary | null> {
    const [row] = await this.db.query(verifiedOfPerson, personId);
    if (row === undefined) return null;
    return {
      beneficiaryId: row.id,
      kind: row.kind as BeneficiaryKind,
      masked: row.masked,
      payeeRef: row.payee_ref,
    };
  }

  /** §19 (schema §10): nulls the details and the name at the bank, masked copy `****`; returns the rows changed. */
  async anonymiseSubject(personId: string): Promise<number> {
    return (await this.db.query(anonymiseBeneficiaries, personId, this.clock.now())).length;
  }
}
