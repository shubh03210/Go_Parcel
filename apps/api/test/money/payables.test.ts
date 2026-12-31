// Payable items, holds and platform-share release instructions on a migrated database (money spec §8; PAY-006,
// BR-17; architecture §8.7; Plan P5-06): T-PBL-01 items (create in each start state, under a hold, makeEligible, void
// from the three states, IN_PAYOUT → STATE_CONFLICT), T-HLD-01 holds on booking, person and item targets with release
// by `eligible_at`, overlapping holds and idempotent owner references, T-HLD-02 staff `PAYOUT_HOLD_PLACE` /
// `PAYOUT_HOLD_RELEASE` (role check, audit), and the plan step of T-RIN-01 (PLANNED, same row on a second plan,
// `money.release.planned`). Submitting the instruction and E4 on DONE (P5-06a) are in release-instructions.test.ts.
// The commands are offered as money contracts; their first real callers arrive in P6–P8, so the tests call them.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Actor, HoldType, PayableItemStatus, StaffRole } from '@goparcel/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MoneyHolds,
  MoneyPayables,
  MoneyReleases,
  type PayableItemInput,
} from '../../src/modules/money/contracts/index.js';
import { Ledger } from '../../src/modules/money/ledger/application/ledger.js';
import { e1Capture } from '../../src/modules/money/ledger/domain/rules.js';
import { MoneyModule } from '../../src/modules/money/money.module.js';
import { UnconfiguredPaymentProvider } from '../../src/modules/money/payments/infrastructure/provider/unconfigured-adapter.js';
import { PaymentsModule } from '../../src/modules/money/payments/payments.module.js';
import { AuditModule } from '../../src/platform/audit/index.js';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { ConfigModule } from '../../src/platform/config/index.js';
import { Db, DbModule } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { MaintenanceModule } from '../../src/platform/maintenance/index.js';
import { METRICS_SINK, MetricsModule } from '../../src/platform/metrics/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import { SweepModule } from '../../src/platform/sweep/index.js';
import { applyConfig } from '../../scripts/config-apply.mts';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { rows } from '../support/rows';

const NOW = '2026-12-31T06:00:00.000Z';
const SYSTEM: Actor = { type: 'SYSTEM', id: '00000000-0000-0000-0000-000000000000' };

@Global()
@Module({
  providers: [{ provide: METRICS_SINK, useValue: () => undefined }],
  exports: [METRICS_SINK],
})
class TestMetricsModule {}

describe('payable items, holds and release instructions (P5-06)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: TestingModule;
  let db: Db;
  const clock = new TestClock(NOW);

  const payables = () => app.get(MoneyPayables);
  const holds = () => app.get(MoneyHolds);
  const releases = () => app.get(MoneyReleases);

  const status = async (
    itemId: string,
  ): Promise<{ status: PayableItemStatus; eligible_at: Date | null }> => {
    const { rows: found } = await owner.query<{
      status: PayableItemStatus;
      eligible_at: Date | null;
    }>(`SELECT status, eligible_at FROM app.pay_payable_item WHERE id = $1`, [itemId]);
    const row = found[0];
    if (row === undefined) throw new Error(`no item ${itemId}`);
    return row;
  };
  const statusOf = async (itemId: string) => (await status(itemId)).status;
  const stateEvents = async (itemId: string) =>
    (
      await owner.query<{ from_status: string | null; to_status: string; cause: string }>(
        `SELECT from_status, to_status, cause FROM app.pay_state_event
          WHERE aggregate_type = 'pay_payable_item' AND aggregate_id = $1 ORDER BY created_at, id`,
        [itemId],
      )
    ).rows;
  const audits = async (action: string, entityId: string) =>
    (
      await owner.query<{
        actor_type: string;
        actor_id: string;
        reason_code: string;
        after: unknown;
      }>(
        `SELECT actor_type, actor_id::text, reason_code, after FROM app.plt_audit_log
          WHERE action = $1 AND entity_id = $2`,
        [action, entityId],
      )
    ).rows;
  const code = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      if (error instanceof DomainError) return error.code;
      throw error;
    }
    throw new Error('expected a DomainError');
  };

  /** A journal to point items at (E1 on a fresh booking). */
  const journal = (bookingId: string): Promise<string> =>
    db.tx(() =>
      app.get(Ledger).post({
        ...e1Capture({ bookingId, pricePaise: 10_000 }),
        cause: { type: 'test', id: null },
        actor: SYSTEM,
        occurredAt: clock.now(),
      }),
    );

  interface Party {
    personId: string;
    bookingId: string;
    journalEntryId: string;
  }
  const party = async (): Promise<Party> => {
    const bookingId = randomUUID();
    return {
      personId: await rows.user(owner),
      bookingId,
      journalEntryId: await journal(bookingId),
    };
  };
  const item = async (
    p: Party,
    start: PayableItemInput['start'],
    over: Partial<PayableItemInput> = {},
  ) =>
    db.tx(() =>
      payables().create({
        personId: p.personId,
        personRole: 'TRAVELER',
        source: 'EARNING',
        funding: 'ESCROW',
        bookingId: p.bookingId,
        amountPaise: 8_000,
        journalEntryId: p.journalEntryId,
        start,
        ...over,
      }),
    );
  const place = (
    type: HoldType,
    targetType: 'BOOKING' | 'PERSON' | 'PAYABLE_ITEM',
    targetId: string,
    over: { sourceRef?: string; actor?: Actor; reason?: string } = {},
  ) =>
    db.tx(() =>
      holds().place({
        type,
        targetType,
        targetId,
        reason: over.reason ?? `${type}_TEST`,
        ...(over.sourceRef === undefined ? {} : { sourceRef: over.sourceRef }),
        actor: over.actor ?? SYSTEM,
      }),
    );
  const release = (holdId: string, actor: Actor = SYSTEM, note = 'RESOLVED') =>
    db.tx(() => holds().release(holdId, actor, note));
  const staff = async (roles: StaffRole[]): Promise<Actor> => ({
    type: 'STAFF',
    id: await rows.staff(owner),
    roles,
  });

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    app = await Test.createTestingModule({
      imports: [
        ClockModule,
        TestMetricsModule,
        MetricsModule,
        DbModule.forRoot({ url: database.urls.worker, poolMax: 4 }),
        OutboxModule,
        MaintenanceModule,
        SweepModule,
        AuditModule,
        ConfigModule.forRoot({ stage: 'alpha' }),
        MoneyModule,
        PaymentsModule.forRoot({ provider: new UnconfiguredPaymentProvider() }),
      ],
    })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    await app.init();
    db = app.get(Db);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  describe('payable items (§8.1)', () => {
    it('T-PBL-01: create PENDING_WINDOW (no eligible_at) and ELIGIBLE (eligible_at = now), one [*] state event each', async () => {
      const p = await party();
      const pending = await item(p, 'PENDING_WINDOW');
      const eligible = await item(p, 'ELIGIBLE');
      expect(pending.status).toBe('PENDING_WINDOW');
      expect(eligible.status).toBe('ELIGIBLE');
      expect(await status(pending.itemId)).toEqual({ status: 'PENDING_WINDOW', eligible_at: null });
      expect(await status(eligible.itemId)).toEqual({
        status: 'ELIGIBLE',
        eligible_at: new Date(NOW),
      });
      expect(await stateEvents(eligible.itemId)).toEqual([
        { from_status: null, to_status: 'ELIGIBLE', cause: 'CREATE:EARNING' },
      ]);
      const listed = await payables().listForPerson(p.personId);
      expect(listed.map((i) => i.id).sort()).toEqual([pending.itemId, eligible.itemId].sort());
      // Bad input: no amount, a DUES_FUNDED item without its credit.
      expect(await code(item(p, 'ELIGIBLE', { amountPaise: 0 }))).toBe('VALIDATION_FAILED');
      expect(await code(item(p, 'ELIGIBLE', { source: 'DUES_FUNDED' }))).toBe('VALIDATION_FAILED');
    });

    it('T-PBL-01: under an active booking or person hold → created ON_HOLD, keeping eligible_at; the release returns it by eligible_at', async () => {
      const p = await party();
      const onBooking = await place('DISPUTE', 'BOOKING', p.bookingId);
      const eligible = await item(p, 'ELIGIBLE');
      const pending = await item(p, 'PENDING_WINDOW');
      expect(eligible.status).toBe('ON_HOLD');
      expect(await status(eligible.itemId)).toEqual({
        status: 'ON_HOLD',
        eligible_at: new Date(NOW),
      });
      expect(await status(pending.itemId)).toEqual({ status: 'ON_HOLD', eligible_at: null });
      await release(onBooking.holdId);
      expect(await statusOf(eligible.itemId)).toBe('ELIGIBLE');
      expect(await statusOf(pending.itemId)).toBe('PENDING_WINDOW');

      const q = await party();
      await place('RISK', 'PERSON', q.personId);
      // Another booking of the same person is held too.
      expect((await item({ ...q, bookingId: randomUUID() }, 'ELIGIBLE')).status).toBe('ON_HOLD');
      // A hold on someone else's booking does not apply.
      await place('DISPUTE', 'BOOKING', randomUUID());
      const r = await party();
      expect((await item(r, 'ELIGIBLE')).status).toBe('ELIGIBLE');
    });

    it('T-PBL-01: makeEligible — PENDING_WINDOW → ELIGIBLE; ON_HOLD stays ON_HOLD with eligible_at = now; repeat changes nothing', async () => {
      const p = await party();
      const pending = await item(p, 'PENDING_WINDOW');
      const held = await item(p, 'PENDING_WINDOW', { bookingId: randomUUID() });
      const hold = await place('MANUAL', 'PAYABLE_ITEM', held.itemId);
      expect(await statusOf(held.itemId)).toBe('ON_HOLD');
      clock.advance(60_000);
      const at = clock.now();
      const changed = await db.tx(() => payables().makeEligible([pending.itemId, held.itemId]));
      expect(changed.sort()).toEqual([pending.itemId, held.itemId].sort());
      expect(await status(pending.itemId)).toEqual({ status: 'ELIGIBLE', eligible_at: at });
      expect(await status(held.itemId)).toEqual({ status: 'ON_HOLD', eligible_at: at });
      expect(await db.tx(() => payables().makeEligible([pending.itemId, held.itemId]))).toEqual([]);
      expect((await stateEvents(pending.itemId)).map((e) => e.to_status)).toEqual([
        'PENDING_WINDOW',
        'ELIGIBLE',
      ]);
      // Released, the item goes to ELIGIBLE because eligible_at is now set.
      await release(hold.holdId);
      expect(await statusOf(held.itemId)).toBe('ELIGIBLE');
      expect(await code(db.tx(() => payables().makeEligible([randomUUID()])))).toBe('NOT_FOUND');
    });

    it('T-PBL-01: void from PENDING_WINDOW, ON_HOLD and ELIGIBLE → VOID; IN_PAYOUT → STATE_CONFLICT and nothing changes', async () => {
      const p = await party();
      const pending = await item(p, 'PENDING_WINDOW');
      const eligible = await item(p, 'ELIGIBLE');
      const onHold = await item(p, 'ELIGIBLE', { bookingId: randomUUID() });
      await place('MANUAL', 'PAYABLE_ITEM', onHold.itemId);
      expect(await statusOf(onHold.itemId)).toBe('ON_HOLD');
      const voided = await db.tx(() =>
        payables().void([pending.itemId, eligible.itemId, onHold.itemId], 'E28'),
      );
      expect(voided.sort()).toEqual([pending.itemId, eligible.itemId, onHold.itemId].sort());
      for (const id of voided) expect(await statusOf(id)).toBe('VOID');
      expect((await stateEvents(onHold.itemId)).at(-1)).toEqual({
        from_status: 'ON_HOLD',
        to_status: 'VOID',
        cause: 'VOID:E28',
      });
      // Again: already VOID, nothing changes.
      expect(await db.tx(() => payables().void([pending.itemId], 'E28'))).toEqual([]);

      // IN_PAYOUT (written by the P8 payout run; set directly here).
      const paying = await item(p, 'ELIGIBLE');
      const other = await item(p, 'ELIGIBLE');
      await owner.query(`UPDATE app.pay_payable_item SET status = 'IN_PAYOUT' WHERE id = $1`, [
        paying.itemId,
      ]);
      expect(await code(db.tx(() => payables().void([other.itemId, paying.itemId], 'E7')))).toBe(
        'STATE_CONFLICT',
      );
      expect(await statusOf(paying.itemId)).toBe('IN_PAYOUT');
      expect(await statusOf(other.itemId)).toBe('ELIGIBLE');
    });
  });

  describe('holds (§8.2)', () => {
    it('T-HLD-01: booking target — every hold type holds the booking items in PENDING_WINDOW / ELIGIBLE, leaves IN_PAYOUT and VOID; release → ELIGIBLE or PENDING_WINDOW by eligible_at', async () => {
      for (const type of [
        'DISPUTE',
        'RISK',
        'RECONCILIATION',
        'MANUAL',
        'EARLY_DELIVERY',
      ] as const) {
        const p = await party();
        const pending = await item(p, 'PENDING_WINDOW');
        const eligible = await item(p, 'ELIGIBLE');
        const paying = await item(p, 'ELIGIBLE');
        const voided = await item(p, 'ELIGIBLE');
        await owner.query(`UPDATE app.pay_payable_item SET status = 'IN_PAYOUT' WHERE id = $1`, [
          paying.itemId,
        ]);
        await db.tx(() => payables().void([voided.itemId], 'TEST'));
        const hold = await place(type, 'BOOKING', p.bookingId);
        expect(hold.created, type).toBe(true);
        expect(await statusOf(pending.itemId), type).toBe('ON_HOLD');
        expect(await statusOf(eligible.itemId), type).toBe('ON_HOLD');
        expect(await statusOf(paying.itemId), type).toBe('IN_PAYOUT');
        expect(await statusOf(voided.itemId), type).toBe('VOID');
        expect((await stateEvents(eligible.itemId)).at(-1)?.cause, type).toBe(`HOLD:${type}`);
        expect(
          (await holds().activeFor({ targetType: 'BOOKING', targetId: p.bookingId })).map(
            (h) => h.type,
          ),
        ).toEqual([type]);
        expect(await release(hold.holdId)).toEqual({ released: true });
        expect(await statusOf(pending.itemId), type).toBe('PENDING_WINDOW');
        expect(await statusOf(eligible.itemId), type).toBe('ELIGIBLE');
        expect(await holds().activeFor({ targetType: 'BOOKING', targetId: p.bookingId })).toEqual(
          [],
        );
        // Released twice: nothing more.
        expect(await release(hold.holdId)).toEqual({ released: false });
      }
      expect(await code(release(randomUUID()))).toBe('NOT_FOUND');
    });

    it('T-HLD-01: person target holds every item of the person across bookings; item target holds only that item', async () => {
      const p = await party();
      const a = await item(p, 'ELIGIBLE');
      const b = await item(p, 'PENDING_WINDOW', { bookingId: randomUUID() });
      const stranger = await item(await party(), 'ELIGIBLE');
      const onPerson = await place('RISK', 'PERSON', p.personId);
      expect(await statusOf(a.itemId)).toBe('ON_HOLD');
      expect(await statusOf(b.itemId)).toBe('ON_HOLD');
      expect(await statusOf(stranger.itemId)).toBe('ELIGIBLE');
      await release(onPerson.holdId);
      expect(await statusOf(a.itemId)).toBe('ELIGIBLE');
      expect(await statusOf(b.itemId)).toBe('PENDING_WINDOW');

      const onItem = await place('RECONCILIATION', 'PAYABLE_ITEM', a.itemId);
      expect(await statusOf(a.itemId)).toBe('ON_HOLD');
      expect(await statusOf(b.itemId)).toBe('PENDING_WINDOW');
      await release(onItem.holdId);
      expect(await statusOf(a.itemId)).toBe('ELIGIBLE');
    });

    it('T-HLD-01: two holds → ON_HOLD until both are released (booking + person, booking + item, two on one booking)', async () => {
      const p = await party();
      const x = await item(p, 'ELIGIBLE');
      const dispute = await place('DISPUTE', 'BOOKING', p.bookingId);
      const risk = await place('RISK', 'PERSON', p.personId);
      await release(dispute.holdId);
      expect(await statusOf(x.itemId)).toBe('ON_HOLD');
      await release(risk.holdId);
      expect(await statusOf(x.itemId)).toBe('ELIGIBLE');

      const manual = await place('MANUAL', 'PAYABLE_ITEM', x.itemId);
      const early = await place('EARLY_DELIVERY', 'BOOKING', p.bookingId);
      const recon = await place('RECONCILIATION', 'BOOKING', p.bookingId, { sourceRef: 'recon:1' });
      await release(early.holdId);
      await release(manual.holdId);
      expect(await statusOf(x.itemId)).toBe('ON_HOLD');
      await release(recon.holdId);
      expect(await statusOf(x.itemId)).toBe('ELIGIBLE');
    });

    it('T-HLD-01: same sourceRef twice → one hold (also when placed at once); after release the reference may be held again', async () => {
      const p = await party();
      await item(p, 'ELIGIBLE');
      const first = await place('DISPUTE', 'BOOKING', p.bookingId, { sourceRef: 'dispute:42' });
      const second = await place('DISPUTE', 'BOOKING', p.bookingId, { sourceRef: 'dispute:42' });
      expect(first.created).toBe(true);
      expect(second).toEqual({ holdId: first.holdId, created: false });
      const parallel = await Promise.all([
        place('RECONCILIATION', 'BOOKING', p.bookingId, { sourceRef: 'recon:7' }),
        place('RECONCILIATION', 'BOOKING', p.bookingId, { sourceRef: 'recon:7' }),
      ]);
      expect(new Set(parallel.map((h) => h.holdId)).size).toBe(1);
      expect(parallel.filter((h) => h.created)).toHaveLength(1);
      expect(
        await holds().activeFor({ targetType: 'BOOKING', targetId: p.bookingId }),
      ).toHaveLength(2);
      await release(first.holdId);
      const again = await place('DISPUTE', 'BOOKING', p.bookingId, { sourceRef: 'dispute:42' });
      expect(again.created).toBe(true);
      expect(again.holdId).not.toBe(first.holdId);
    });

    it('T-HLD-01: a hold placed while another releases the same item — the item ends ON_HOLD (items locked first)', async () => {
      const p = await party();
      const x = await item(p, 'ELIGIBLE');
      for (let round = 0; round < 5; round++) {
        const old = await place('DISPUTE', 'BOOKING', p.bookingId);
        const [, placed] = await Promise.all([
          release(old.holdId),
          place('RISK', 'PERSON', p.personId),
        ]);
        expect(await statusOf(x.itemId), `round ${String(round)}`).toBe('ON_HOLD');
        await release(placed.holdId);
        expect(await statusOf(x.itemId)).toBe('ELIGIBLE');
      }
    });

    it('T-HLD-02: staff PAYOUT_HOLD_PLACE refused for SUPPORT (FORBIDDEN), audited for OPS; release by FINANCE audited with a reason code; staff only MANUAL', async () => {
      const p = await party();
      const x = await item(p, 'ELIGIBLE');
      const support = await staff(['SUPPORT']);
      expect(
        await code(
          place('MANUAL', 'BOOKING', p.bookingId, { actor: support, reason: 'KYC_CONCERN' }),
        ),
      ).toBe('FORBIDDEN');
      expect(await statusOf(x.itemId)).toBe('ELIGIBLE');

      const ops = await staff(['OPS']);
      expect(
        await code(place('DISPUTE', 'BOOKING', p.bookingId, { actor: ops, reason: 'KYC_CONCERN' })),
      ).toBe('FORBIDDEN');
      expect(
        await code(place('MANUAL', 'BOOKING', p.bookingId, { actor: ops, reason: 'free text' })),
      ).toBe('VALIDATION_FAILED');
      const hold = await place('MANUAL', 'BOOKING', p.bookingId, {
        actor: ops,
        reason: 'KYC_CONCERN',
      });
      expect(await statusOf(x.itemId)).toBe('ON_HOLD');
      expect(await audits('PAYOUT_HOLD_PLACE', hold.holdId)).toEqual([
        {
          actor_type: 'STAFF',
          actor_id: ops.id,
          reason_code: 'KYC_CONCERN',
          after: {
            type: 'MANUAL',
            targetType: 'BOOKING',
            targetId: p.bookingId,
            heldItemIds: [x.itemId],
          },
        },
      ]);
      const { rows: placed } = await owner.query<{
        placed_by_actor_type: string;
        placed_by_actor_id: string;
      }>(`SELECT placed_by_actor_type, placed_by_actor_id::text FROM app.pay_hold WHERE id = $1`, [
        hold.holdId,
      ]);
      expect(placed[0]).toEqual({ placed_by_actor_type: 'STAFF', placed_by_actor_id: ops.id });

      expect(await code(release(hold.holdId, support, 'CLEARED'))).toBe('FORBIDDEN');
      const finance = await staff(['FINANCE']);
      expect(await code(release(hold.holdId, finance, ''))).toBe('VALIDATION_FAILED');
      // Staff may release a hold of another type with a reason (arch §8.7).
      const dispute = await place('DISPUTE', 'BOOKING', p.bookingId);
      expect(await release(dispute.holdId, finance, 'DISPUTE_SETTLED_OFFLINE')).toEqual({
        released: true,
      });
      expect(await release(hold.holdId, finance, 'CLEARED')).toEqual({ released: true });
      expect(await statusOf(x.itemId)).toBe('ELIGIBLE');
      expect(await audits('PAYOUT_HOLD_RELEASE', hold.holdId)).toEqual([
        {
          actor_type: 'STAFF',
          actor_id: finance.id,
          reason_code: 'CLEARED',
          after: { released: true, freedItemIds: [x.itemId] },
        },
      ]);
      // A user is never a hold actor.
      expect(
        await code(
          place('MANUAL', 'BOOKING', p.bookingId, { actor: { type: 'USER', id: p.personId } }),
        ),
      ).toBe('FORBIDDEN');
    });
  });

  describe('platform-share and retained-fee release instructions (§8.3)', () => {
    it('T-RIN-01 (plan step; submit and E4 in release-instructions.test.ts): plan → PLANNED, ref release:<bookingId>:<kind>, attempt 1, money.release.planned; second plan → same row', async () => {
      const bookingId = randomUUID();
      const first = await db.tx(() =>
        releases().plan({
          kind: 'PLATFORM_SHARE',
          bookingId,
          amountPaise: 1_770,
          cause: 'COMPLETED',
        }),
      );
      expect(first.created).toBe(true);
      expect(first.ref).toBe(`release:${bookingId}:PLATFORM_SHARE`);
      const again = await db.tx(() =>
        releases().plan({
          kind: 'PLATFORM_SHARE',
          bookingId,
          amountPaise: 1_770,
          cause: 'COMPLETED',
        }),
      );
      expect(again).toEqual({ ...first, created: false });
      const retained = await db.tx(() =>
        releases().plan({ kind: 'RETAINED', bookingId, amountPaise: 500, cause: 'SENDER_CANCEL' }),
      );
      expect(retained.instructionId).not.toBe(first.instructionId);
      expect(retained.ref).toBe(`release:${bookingId}:RETAINED`);

      const { rows: found } = await owner.query(
        `SELECT kind, status, attempt_no, amount_paise, ref FROM app.pay_release_instruction
          WHERE booking_id = $1 ORDER BY kind`,
        [bookingId],
      );
      expect(found).toEqual([
        {
          kind: 'PLATFORM_SHARE',
          status: 'PLANNED',
          attempt_no: 1,
          amount_paise: 1_770,
          ref: first.ref,
        },
        {
          kind: 'RETAINED',
          status: 'PLANNED',
          attempt_no: 1,
          amount_paise: 500,
          ref: retained.ref,
        },
      ]);
      const { rows: events } = await owner.query(
        `SELECT payload FROM app.plt_outbox WHERE event_name = 'money.release.planned' AND aggregate_id = $1`,
        [first.instructionId],
      );
      expect(events).toEqual([{ payload: { instructionId: first.instructionId } }]);
      const { rows: history } = await owner.query(
        `SELECT from_status, to_status, cause FROM app.pay_state_event WHERE aggregate_id = $1`,
        [first.instructionId],
      );
      expect(history).toEqual([
        { from_status: null, to_status: 'PLANNED', cause: 'PLAN:COMPLETED' },
      ]);
      expect(
        await code(
          db.tx(() => releases().plan({ kind: 'RETAINED', bookingId, amountPaise: 0, cause: 'X' })),
        ),
      ).toBe('VALIDATION_FAILED');
    });
  });
});
