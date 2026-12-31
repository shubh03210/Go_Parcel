// Compensation reserve commands (money spec §13.2; E22; OQ-17; OP-8; P5-09). Two-person ledger adjustments (PRD §3.5):
// FINANCE proposes (`MoneyReserve.proposeFund` / `proposeTopUp` → approval actions `RESERVE_FUND` / `RESERVE_TOP_UP`),
// FINANCE or SA approves (a different person). The handler runs in the approver's transaction (approval rank 0, the
// kernel → ledger; E22 touches global accounts only, so no balance row is locked) and posts:
// - `RESERVE_FUND`: Dr bank_reserve / Cr owner_funding;
// - `RESERVE_TOP_UP`: Dr provider_merchant_balance / Cr bank_reserve (M10).
// `getReserveBalance()` is Σ postings on `bank_reserve`. Endpoints and screen P9-05 (ADMIN-006).
import { type Actor, APPROVAL_TTL_HOURS, STAFF_REASON_CODE } from '@goparcel/contracts';
import { Injectable, type OnModuleInit, Optional } from '@nestjs/common';
import { z } from 'zod';
import { type ApprovalContext, Approvals } from '../../../../platform/approvals/index.js';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Ledger } from '../../ledger/application/ledger.js';
import { e22ReserveFund, e22ReserveTopUp } from '../../ledger/domain/rules.js';
import { reserveBalance } from '../infrastructure/reconciliation.sql.js';

const HOUR_MS = 60 * 60_000;
/** Upper bound of one reserve command (₹1 crore), a guard against a mistyped amount. */
const MAX_RESERVE_PAISE = 1_000_000_000;

const reservePayload = z
  .object({ amountPaise: z.int().positive().max(MAX_RESERVE_PAISE) })
  .strict();

export interface ReserveProposal {
  readonly amountPaise: number;
  /** The staff reason code (UPPER_SNAKE_CASE, PRD §3.5 rule 3). */
  readonly reason: string;
  readonly staff: Actor;
}

type ReserveAction = 'RESERVE_FUND' | 'RESERVE_TOP_UP';

@Injectable()
export class Reserve implements OnModuleInit {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly ledger: Ledger,
    @Optional() private readonly approvals?: Approvals,
  ) {}

  onModuleInit(): void {
    this.approvals?.register('RESERVE_FUND', (payload, context) =>
      this.execute('RESERVE_FUND', reservePayload.parse(payload).amountPaise, context),
    );
    this.approvals?.register('RESERVE_TOP_UP', (payload, context) =>
      this.execute('RESERVE_TOP_UP', reservePayload.parse(payload).amountPaise, context),
    );
  }

  proposeFund(input: ReserveProposal): Promise<{ approvalId: string }> {
    return this.propose('RESERVE_FUND', input);
  }

  proposeTopUp(input: ReserveProposal): Promise<{ approvalId: string }> {
    return this.propose('RESERVE_TOP_UP', input);
  }

  async getReserveBalance(): Promise<{ balancePaise: number }> {
    const [row] = await this.db.query(reserveBalance);
    return { balancePaise: row?.balance ?? 0 };
  }

  private async propose(
    action: ReserveAction,
    input: ReserveProposal,
  ): Promise<{ approvalId: string }> {
    if (this.approvals === undefined) throw new Error('approvals are not available');
    if (input.staff.type !== 'STAFF' || !(input.staff.roles ?? []).includes('FINANCE')) {
      throw new DomainError('FORBIDDEN');
    }
    if (!STAFF_REASON_CODE.test(input.reason)) throw new DomainError('VALIDATION_FAILED');
    const parsed = reservePayload.safeParse({ amountPaise: input.amountPaise });
    if (!parsed.success) throw new DomainError('VALIDATION_FAILED');
    return this.approvals.propose({
      action,
      targetType: 'ldg_account',
      targetId: null,
      payload: parsed.data,
      reasonCode: input.reason,
      proposer: input.staff,
      expiresAt: new Date(this.clock.now().getTime() + APPROVAL_TTL_HOURS * HOUR_MS),
    });
  }

  /** The approval handler, in the approver's transaction. */
  private async execute(
    action: ReserveAction,
    amountPaise: number,
    context: ApprovalContext,
  ): Promise<void> {
    const journal =
      action === 'RESERVE_FUND'
        ? e22ReserveFund({ amountPaise })
        : e22ReserveTopUp({ amountPaise });
    await this.ledger.post({
      ...journal,
      cause: { type: 'adm_pending_approval', id: context.approvalId },
      actor: { type: 'STAFF', id: context.approvedBy },
      occurredAt: this.clock.now(),
    });
  }
}
