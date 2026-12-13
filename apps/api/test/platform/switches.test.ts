// Kernel switches and messaging incidents (Plan P1-12; architecture §7.7; platform spec §6.4–§6.5,
// tests T-SW-01 … T-SW-04). Runs as api_rw on a migrated database (the seed migration included).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { SWITCH_KEYS } from '@goparcel/contracts';
import { Test, type TestingModule } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditModule } from '../../src/platform/audit/index.js';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { Db, DbModule } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import { RequestContext } from '../../src/platform/request/index.js';
import { MessagingIncidents, Switches, SwitchesModule } from '../../src/platform/switches/index.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

const ADMIN_A = '0193b0a0-0000-7000-8000-00000000000a';
const ADMIN_B = '0193b0a0-0000-7000-8000-00000000000b';

describe('kernel switches (P1-12)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: TestingModule;
  let switches: Switches;
  let incidents: MessagingIncidents;
  let db: Db;
  const clock = new TestClock('2026-12-10T06:00:00.000Z');

  /** A second process (its own cache), e.g. another API instance. */
  const otherProcess = async (): Promise<{ module: TestingModule; switches: Switches }> => {
    const module = await Test.createTestingModule({
      imports: [
        ClockModule,
        DbModule.forRoot({ url: database.urls.api, poolMax: 2 }),
        OutboxModule,
        AuditModule,
        SwitchesModule.forRoot(),
      ],
    })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    module.useLogger(false);
    await module.init();
    return { module, switches: module.get(Switches) };
  };

  const paused = (promise: Promise<unknown>) =>
    expect(promise).rejects.toSatisfy(
      (e) => e instanceof DomainError && e.code === 'SERVICE_PAUSED',
    );

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    ({ module: app, switches } = await otherProcess());
    incidents = app.get(MessagingIncidents);
    db = app.get(Db);
  });

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await owner.query(`
      UPDATE app.plt_switch SET state = 'ON', reason = NULL, changed_by_staff_id = NULL, approval_id = NULL;
      DELETE FROM app.plt_switch WHERE key = 'SWITCH-CITY-PAIR';
      TRUNCATE app.plt_switch_change, app.plt_outbox, app.plt_messaging_incident;
    `);
    await switches.reload();
  });

  it('T-SW-04: every switch except the city pair is seeded ON', async () => {
    const rows = await owner.query<{ key: string; state: string; scope_id: string | null }>(
      'SELECT key, state, scope_id FROM app.plt_switch ORDER BY key',
    );
    const expected = SWITCH_KEYS.filter((k) => k !== 'SWITCH-CITY-PAIR');
    expect(rows.rows.map((r) => r.key).sort()).toEqual([...expected].sort());
    expect(rows.rows.every((r) => r.state === 'ON' && r.scope_id === null)).toBe(true);
    for (const key of expected) expect(await switches.isOn(key), key).toBe(true);
    expect(await switches.isOn('SWITCH-CITY-PAIR', randomUUID())).toBe(true);
  });

  it('T-SW-01: pause → SERVICE_PAUSED from requireOnTx at once and from requireOn within 5 s', async () => {
    const other = await otherProcess();
    try {
      await other.switches.requireOn(['SWITCH-PAYOUTS']); // cache loaded while ON
      expect(await switches.pause('SWITCH-PAYOUTS', null, 'provider outage', ADMIN_A)).toBe(true);

      const otherDb = other.module.get(Db);
      await paused(otherDb.tx(() => other.switches.requireOnTx(['SWITCH-PAYOUTS'])));
      await other.switches.requireOn(['SWITCH-PAYOUTS']); // still cached
      clock.advance(4_999);
      await other.switches.requireOn(['SWITCH-PAYOUTS']);
      clock.advance(1);
      await paused(other.switches.requireOn(['SWITCH-PAYOUTS']));
      expect(await other.switches.isOn('SWITCH-PAYOUTS')).toBe(false);

      // Other switches are unaffected, and the error names the paused switch only.
      await other.switches.requireOn(['SWITCH-NEW-BOOKINGS']);
      await expect(
        other.switches.requireOn(['SWITCH-NEW-BOOKINGS', 'SWITCH-PAYOUTS']),
      ).rejects.toMatchObject({
        extra: { switches: ['SWITCH-PAYOUTS'] },
      });
    } finally {
      await other.module.close();
    }
  });

  it('the worker reloads at once on platform.switch.changed', async () => {
    const other = await otherProcess();
    try {
      await switches.pause('SWITCH-MODE-BUS', null, 'test', ADMIN_A);
      expect(await other.switches.isOn('SWITCH-MODE-BUS')).toBe(true);
      await other.switches.onSwitchChanged();
      expect(await other.switches.isOn('SWITCH-MODE-BUS')).toBe(false);
    } finally {
      await other.module.close();
    }
  });

  it('city-pair switches: missing row is ON; pause creates the row; scope is required', async () => {
    const pair = randomUUID();
    const otherPair = randomUUID();
    await switches.pause('SWITCH-CITY-PAIR', pair, 'flooding', ADMIN_A);
    await paused(db.tx(() => switches.requireOnTx([{ key: 'SWITCH-CITY-PAIR', scopeId: pair }])));
    await db.tx(() => switches.requireOnTx([{ key: 'SWITCH-CITY-PAIR', scopeId: otherPair }]));
    clock.advance(5_000);
    expect(await switches.isOn('SWITCH-CITY-PAIR', pair)).toBe(false);
    expect(await switches.isOn('SWITCH-CITY-PAIR', otherPair)).toBe(true);

    await expect(switches.pause('SWITCH-CITY-PAIR', null, 'x', ADMIN_A)).rejects.toThrow(/scope/);
    await expect(switches.pause('SWITCH-PAYOUTS', pair, 'x', ADMIN_A)).rejects.toThrow(/no scope/);
  });

  it('T-SW-02: resume without an approval is impossible (CHECK and API); one admin cannot approve their own', async () => {
    await switches.pause('SWITCH-PAY-COD', null, 'fraud spike', ADMIN_A);
    await expect(
      switches.resume('SWITCH-PAY-COD', null, 'resolved', {
        approvalId: randomUUID(),
        proposedBy: ADMIN_A,
        approvedBy: ADMIN_A,
      }),
    ).rejects.toSatisfy((e) => e instanceof DomainError && e.code === 'FORBIDDEN');

    await expect(
      owner.query(
        `INSERT INTO app.plt_switch_change (id, created_at, key, from_state, to_state, changed_by_staff_id, reason)
         VALUES (gen_random_uuid(), $1, 'SWITCH-PAY-COD', 'PAUSED', 'ON', $2, 'no approval')`,
        [clock.now(), ADMIN_A],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    const approvalId = randomUUID();
    expect(
      await switches.resume('SWITCH-PAY-COD', null, 'resolved', {
        approvalId,
        proposedBy: ADMIN_A,
        approvedBy: ADMIN_B,
      }),
    ).toBe(true);
    const row = await owner.query(
      'SELECT state, approval_id, changed_by_staff_id FROM app.plt_switch WHERE key = $1',
      ['SWITCH-PAY-COD'],
    );
    expect(row.rows).toEqual([
      { state: 'ON', approval_id: approvalId, changed_by_staff_id: ADMIN_B },
    ]);
  });

  it('T-SW-03: every change writes plt_switch_change, audit and the event, in one transaction', async () => {
    await RequestContext.run({ requestId: 'req-sw-03' }, () =>
      switches.pause('SWITCH-NEW-BOOKINGS', null, 'incident', ADMIN_A),
    );
    const approvalId = randomUUID();
    await switches.resume('SWITCH-NEW-BOOKINGS', null, 'incident over', {
      approvalId,
      proposedBy: ADMIN_A,
      approvedBy: ADMIN_B,
    });

    const changes = await owner.query(
      `SELECT from_state, to_state, changed_by_staff_id, approval_id, reason FROM app.plt_switch_change
        WHERE key = 'SWITCH-NEW-BOOKINGS' ORDER BY created_at, to_state DESC`,
    );
    expect(changes.rows).toEqual([
      {
        from_state: 'ON',
        to_state: 'PAUSED',
        changed_by_staff_id: ADMIN_A,
        approval_id: null,
        reason: 'incident',
      },
      {
        from_state: 'PAUSED',
        to_state: 'ON',
        changed_by_staff_id: ADMIN_B,
        approval_id: approvalId,
        reason: 'incident over',
      },
    ]);
    const audit = await owner.query(
      `SELECT actor_type, actor_id, action, entity_type, note, request_id, after->>'state' AS state
         FROM app.plt_audit_log WHERE entity_type = 'plt_switch' AND after->>'key' = 'SWITCH-NEW-BOOKINGS'
        ORDER BY action`,
    );
    expect(audit.rows).toEqual([
      {
        actor_type: 'STAFF',
        actor_id: ADMIN_A,
        action: 'SWITCH_PAUSE',
        entity_type: 'plt_switch',
        note: 'incident',
        request_id: 'req-sw-03',
        state: 'PAUSED',
      },
      {
        actor_type: 'STAFF',
        actor_id: ADMIN_B,
        action: 'SWITCH_RESUME',
        entity_type: 'plt_switch',
        note: 'incident over',
        request_id: null,
        state: 'ON',
      },
    ]);
    const events = await owner.query(
      `SELECT payload FROM app.plt_outbox WHERE event_name = 'platform.switch.changed' ORDER BY id`,
    );
    expect(events.rows.map((r: { payload: unknown }) => r.payload)).toEqual([
      { key: 'SWITCH-NEW-BOOKINGS', scopeId: null, state: 'PAUSED' },
      { key: 'SWITCH-NEW-BOOKINGS', scopeId: null, state: 'ON' },
    ]);

    // A failure after the writes rolls all of them back.
    const before = await owner.query('SELECT count(*)::int AS n FROM app.plt_switch_change');
    await expect(
      db.tx(async () => {
        await switches.pause('SWITCH-MODE-CAR', null, 'rolled back', ADMIN_A);
        throw new Error('caller fails');
      }),
    ).rejects.toThrow('caller fails');
    expect(
      (await owner.query('SELECT count(*)::int AS n FROM app.plt_switch_change')).rows,
    ).toEqual(before.rows);
    expect(
      (await owner.query(`SELECT state FROM app.plt_switch WHERE key = 'SWITCH-MODE-CAR'`)).rows,
    ).toEqual([{ state: 'ON' }]);
  });

  it('pausing a paused switch (or resuming an ON one) changes nothing', async () => {
    expect(await switches.pause('SWITCH-MODE-TRAIN', null, 'a', ADMIN_A)).toBe(true);
    expect(await switches.pause('SWITCH-MODE-TRAIN', null, 'b', ADMIN_B)).toBe(false);
    expect(
      await switches.resume('SWITCH-PAYOUTS', null, 'c', {
        approvalId: randomUUID(),
        proposedBy: ADMIN_A,
        approvedBy: ADMIN_B,
      }),
    ).toBe(false);
    const n = await owner.query('SELECT count(*)::int AS n FROM app.plt_switch_change');
    expect(n.rows).toEqual([{ n: 1 }]);
  });

  it('messaging incidents: one open at a time, close, direct reads', async () => {
    expect(await incidents.isOpen()).toBe(false);
    const id = await incidents.open('WHATSAPP_FAILING', 'SYSTEM');
    expect(id).not.toBeNull();
    expect(await incidents.open('WHATSAPP_FAILING', ADMIN_A)).toBeNull();
    expect(await incidents.current()).toBe(id);
    expect(await incidents.isOpen()).toBe(true);
    expect(await incidents.close(ADMIN_A)).toBe(true);
    expect(await incidents.close(ADMIN_A)).toBe(false);
    expect(await incidents.isOpen()).toBe(false);
    expect(await incidents.current()).toBeNull();
    expect(await incidents.open('WHATSAPP_FAILING', 'SYSTEM')).not.toBeNull();
    const rows = await owner.query('SELECT count(*)::int AS n FROM app.plt_messaging_incident');
    expect(rows.rows).toEqual([{ n: 2 }]);
  });
});
