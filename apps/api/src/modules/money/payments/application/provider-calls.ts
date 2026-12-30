// The provider call log `pay_provider_call` (money spec §5.1, §19; T-PAY-07): one append-only row per call that
// creates or moves something at the provider (orders, refunds, transfers, payouts, links, validations, payees), with
// ids, the reference, outcome, HTTP status and duration only. Fetches by reference are not logged (they change
// nothing). Written in its own short statement outside any business transaction, so a later rollback keeps the row.
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../../../platform/clock/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { insertProviderCall } from '../infrastructure/attempt.sql.js';
import type { ProviderOutcome, ProviderResult } from '../infrastructure/provider/port.js';

export type ProviderCallKind =
  | 'ORDER'
  | 'REFUND'
  | 'TRANSFER'
  | 'PAYOUT'
  | 'PAYMENT_LINK'
  | 'LINK_CANCEL'
  | 'VALIDATE'
  | 'REGISTER_PAYEE';

export type ProviderCallTarget =
  | 'PAYMENT_ATTEMPT'
  | 'REFUND'
  | 'RELEASE_INSTRUCTION'
  | 'PAYOUT'
  | 'DUES_PAYMENT_LINK'
  | 'BENEFICIARY';

export interface ProviderCallInput {
  readonly kind: ProviderCallKind;
  readonly target: { readonly type: ProviderCallTarget; readonly id: string };
  readonly ref: string;
  readonly attemptNo?: number;
  /** The provider's id of the created object, when the call answered OK. */
  readonly providerRef?: string | null;
}

@Injectable()
export class ProviderCalls {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly metrics: Metrics,
  ) {}

  /** Records one call and its metrics; returns the result unchanged. */
  async record<T>(input: ProviderCallInput, result: ProviderResult<T>): Promise<ProviderResult<T>> {
    const outcome: ProviderOutcome = result.outcome;
    await this.db.detached(() =>
      this.db.execute(
        insertProviderCall,
        uuidv7(),
        this.clock.now(),
        input.kind,
        input.target.type,
        input.target.id,
        input.ref,
        input.attemptNo ?? 1,
        outcome,
        outcome === 'OK' ? (input.providerRef ?? null) : null,
        result.httpStatus,
        Math.max(0, Math.round(result.durationMs)),
      ),
    );
    this.metrics.emit('money.provider.call_total', 1, 'Count', { op: input.kind, outcome });
    this.metrics.emit('money.provider.latency_ms', result.durationMs, 'Milliseconds', {
      op: input.kind,
    });
    return result;
  }
}
