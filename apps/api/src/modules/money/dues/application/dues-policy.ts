// Dues policy (money spec §11; PD-58, arch §8.6, AD-32; Plan P5-07a). Handler `money.dues-policy` on
// `money.dues.changed { personId }`, which every posting that changes a person's outstanding dues emits (a new item
// through `postDuesCharge`, an allocation of a link payment, later reversals and E7) and `money.dues-age` emits on
// drift. It runs in the handler's own transaction after the posting committed (never inside a posting transaction:
// `idn_user` ranks before every money row, arch §7.2):
// 1. a transaction advisory lock per person serialises the runs of one person (two dues changes at once);
// 2. the person's `ldg_v_party_dues` row: both roles, written-off unpaid items included (a write-off is not a
//    payment), items whose reversal is decided excluded;
// 3. rule met = total ≥ `CFG-DUES-BLOCK` or oldest unpaid ≤ now − `CFG-DUES-MAX-AGE-DAYS` →
//    `access.restrict(personId, 'DUES', SYSTEM)` (no-op when open), otherwise
//    `access.liftRestriction(personId, 'DUES', SYSTEM)` (no-op without an open row). Locks: user → idn_restriction.
// Access then emits `access.user.restricted` / `access.user.reinstated`, on which the P4 cascade and resume run.
// Idempotent on redelivery (plt_processed_event and the two no-ops). Metric
// `money.dues_policy.action_total{action=RESTRICT|LIFT|NOOP}`. Ids only in logs.
import { type Actor, type EventPayload, SYSTEM_ACTOR_ID } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../../../platform/clock/index.js';
import { Config } from '../../../../platform/config/index.js';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import { OnEvent } from '../../../../platform/outbox/index.js';
import { AccessAccounts } from '../../../access/contracts/index.js';
import { lockDuesPolicyPerson, partyDues } from '../infrastructure/dues.sql.js';

const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const DAY_MS = 24 * 60 * 60_000;
export const DUES_POLICY_METRIC = 'money.dues_policy.action_total';

export type DuesPolicyAction = 'RESTRICT' | 'LIFT' | 'NOOP';

export interface DuesPolicyResult {
  /** The §11 rule result. */
  readonly ruleMet: boolean;
  /** What changed: a restriction opened, one lifted, or nothing. */
  readonly action: DuesPolicyAction;
}

/** §11 rule (pure): total ≥ block, or the oldest unpaid item is at least `maxAgeDays` old. */
export function duesRuleMet(
  dues: { readonly totalPaise: number; readonly oldestUnpaidAt: Date | null } | null,
  config: { readonly blockPaise: number; readonly maxAgeDays: number },
  now: Date,
): boolean {
  if (dues === null) return false;
  if (dues.totalPaise >= config.blockPaise) return true;
  return (
    dues.oldestUnpaidAt !== null &&
    dues.oldestUnpaidAt.getTime() <= now.getTime() - config.maxAgeDays * DAY_MS
  );
}

/** §11 steps 1–3 on the caller's transaction (`db.tx` joins). */
@Injectable()
export class DuesPolicy {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly accounts: AccessAccounts,
  ) {}

  async apply(personId: string): Promise<DuesPolicyResult> {
    const result = await this.db.tx(async () => {
      await this.db.query(lockDuesPolicyPerson, personId);
      const [[row], blockPaise, maxAgeDays] = await Promise.all([
        this.db.query(partyDues, personId),
        this.config.get('CFG-DUES-BLOCK'),
        this.config.get('CFG-DUES-MAX-AGE-DAYS'),
      ]);
      const ruleMet = duesRuleMet(
        row === undefined
          ? null
          : {
              totalPaise: Number(row.total_outstanding_paise),
              oldestUnpaidAt: row.oldest_unpaid_at,
            },
        { blockPaise, maxAgeDays },
        this.clock.now(),
      );
      if (ruleMet) {
        const { opened } = await this.accounts.restrict(personId, 'DUES', SYSTEM);
        return { ruleMet, action: opened ? 'RESTRICT' : 'NOOP' } as const;
      }
      const lifted = await this.accounts.liftRestriction(personId, 'DUES', SYSTEM);
      return { ruleMet, action: lifted ? 'LIFT' : 'NOOP' } as const;
    });
    this.metrics.emit(DUES_POLICY_METRIC, 1, 'Count', { action: result.action });
    return result;
  }
}

/** `money.dues-policy` (§11, §17.2): the policy after each dues change commits. Worker only. */
@Injectable()
export class DuesPolicyHandler {
  constructor(private readonly policy: DuesPolicy) {}

  @OnEvent('money.dues.changed', { handler: 'money.dues-policy' })
  async onDuesChanged(payload: EventPayload<'money.dues.changed'>): Promise<void> {
    await this.policy.apply(payload.personId);
  }
}
