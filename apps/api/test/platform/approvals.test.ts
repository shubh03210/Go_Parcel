// Kernel two-person approvals (Plan P1-14; PRD §3.5 ✋; platform spec §7.2; test T-APR-01), with the
// switch-resume command wired through them (§6.4). The kernel's in-memory approval store (backoffice's
// `adm_pending_approval` store is tested in test/access/staff.test.ts); the audit rows and the switch change are
// real, as api_rw.
import 'reflect-metadata';
import { Test, type TestingModule } from '@nestjs/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '@goparcel/contracts';
import {
  ApprovalsModule,
  Approvals,
  InMemoryApprovalStore,
} from '../../src/platform/approvals/index.js';
import { AuditModule } from '../../src/platform/audit/index.js';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { DbModule } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { OutboxModule } from '../../src/platform/outbox/index.js';
import { Switches, SwitchesModule } from '../../src/platform/switches/index.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';

const ADMIN_A: Actor = {
  type: 'STAFF',
  id: '0193b0a0-0000-7000-8000-00000000000a',
  roles: ['SENIOR_ADMIN'],
};
const ADMIN_B: Actor = {
  type: 'STAFF',
  id: '0193b0a0-0000-7000-8000-00000000000b',
  roles: ['SENIOR_ADMIN'],
};
const OPS: Actor = { type: 'STAFF', id: '0193b0a0-0000-7000-8000-00000000000c', roles: ['OPS'] };
const USER: Actor = { type: 'USER', id: '0193b0a0-0000-7000-8000-00000000000d' };

const code = (expected: string) => (e: unknown) => e instanceof DomainError && e.code === expected;

describe('kernel approvals (P1-14)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: TestingModule;
  let approvals: Approvals;
  let switches: Switches;
  const store = new InMemoryApprovalStore();
  const clock = new TestClock('2026-12-10T06:00:00.000Z');
  const inOneHour = (): Date => new Date(clock.now().getTime() + 3_600_000);

  const proposeResume = (proposer: Actor = ADMIN_A, expiresAt: Date = inOneHour()) =>
    approvals.propose({
      action: 'SWITCH_RESUME',
      targetType: 'switch',
      targetId: null,
      payload: { key: 'SWITCH-PAYOUTS', scopeId: null, reason: 'bank fixed' },
      reasonCode: 'INCIDENT_RESOLVED',
      proposer,
      expiresAt,
    });

  const auditActions = async (): Promise<string[]> =>
    (
      await owner.query<{ action: string }>(
        `SELECT action FROM app.plt_audit_log ORDER BY created_at, action`,
      )
    ).rows.map((r) => r.action);

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    app = await Test.createTestingModule({
      imports: [
        ClockModule,
        DbModule.forRoot({ url: database.urls.api, poolMax: 2 }),
        OutboxModule,
        AuditModule,
        ApprovalsModule.forRoot({ store }),
        SwitchesModule.forRoot(),
      ],
    })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    app.useLogger(false);
    await app.init();
    approvals = app.get(Approvals);
    switches = app.get(Switches);
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    store.rows.clear();
    await owner.query(
      `UPDATE app.plt_switch SET state = 'ON', reason = NULL, changed_by_staff_id = NULL, approval_id = NULL`,
    );
    await switches.pause('SWITCH-PAYOUTS', null, 'bank outage', ADMIN_A.id);
    await switches.reload();
  });

  it('T-APR-01: a different permitted approver executes the action once, in one transaction', async () => {
    const { approvalId } = await proposeResume();
    expect(await switches.isOn('SWITCH-PAYOUTS')).toBe(false);

    await approvals.approve(approvalId, ADMIN_B);
    await switches.reload();
    expect(await switches.isOn('SWITCH-PAYOUTS')).toBe(true);
    const { rows } = await owner.query<{ approval_id: string; state: string }>(
      `SELECT approval_id, state FROM app.plt_switch WHERE key = 'SWITCH-PAYOUTS'`,
    );
    expect(rows[0]).toEqual({ approval_id: approvalId, state: 'ON' });
    expect(store.rows.get(approvalId)?.status).toBe('EXECUTED');
    const actions = await auditActions();
    expect(actions).toContain('APPROVAL_PROPOSED:SWITCH_RESUME');
    expect(actions).toContain('APPROVAL_EXECUTED:SWITCH_RESUME');

    // Executes at most once.
    await expect(approvals.approve(approvalId, ADMIN_B)).rejects.toSatisfy(code('NOT_FOUND'));
  });

  it('T-APR-01: the proposer cannot approve their own proposal', async () => {
    const { approvalId } = await proposeResume();
    await expect(approvals.approve(approvalId, ADMIN_A)).rejects.toSatisfy(code('FORBIDDEN'));
    expect(store.rows.get(approvalId)?.status).toBe('PENDING');
    expect(await switches.isOn('SWITCH-PAYOUTS')).toBe(false);
  });

  it('T-APR-01: an expired approval is rejected', async () => {
    const { approvalId } = await proposeResume(ADMIN_A, new Date(clock.now().getTime() + 60_000));
    clock.advance(60_000);
    await expect(approvals.approve(approvalId, ADMIN_B)).rejects.toSatisfy(code('NOT_FOUND'));
    expect(await switches.isOn('SWITCH-PAYOUTS')).toBe(false);
    // The store marks it EXPIRED when it is read (access spec §6.5).
    expect(store.rows.get(approvalId)?.status).toBe('EXPIRED');
  });

  it('a pending approval can be rejected by a different permitted staff member; nothing runs', async () => {
    const { approvalId } = await proposeResume();
    await expect(approvals.reject(approvalId, ADMIN_A)).rejects.toSatisfy(code('FORBIDDEN'));
    await expect(approvals.reject(approvalId, OPS)).rejects.toSatisfy(code('FORBIDDEN'));
    await approvals.reject(approvalId, ADMIN_B);
    expect(store.rows.get(approvalId)).toMatchObject({ status: 'REJECTED', decidedBy: ADMIN_B.id });
    expect(await auditActions()).toContain('APPROVAL_REJECTED:SWITCH_RESUME');
    await expect(approvals.approve(approvalId, ADMIN_B)).rejects.toSatisfy(code('NOT_FOUND'));
    await expect(approvals.reject(approvalId, ADMIN_B)).rejects.toSatisfy(code('NOT_FOUND'));
    await switches.reload();
    expect(await switches.isOn('SWITCH-PAYOUTS')).toBe(false);
  });

  it('T-APR-01: proposer and approver must both hold a permitted role', async () => {
    await expect(proposeResume(OPS)).rejects.toSatisfy(code('FORBIDDEN'));
    await expect(proposeResume(USER)).rejects.toSatisfy(code('FORBIDDEN'));
    const { approvalId } = await proposeResume();
    await expect(approvals.approve(approvalId, OPS)).rejects.toSatisfy(code('FORBIDDEN'));
    await expect(approvals.approve(approvalId, USER)).rejects.toSatisfy(code('FORBIDDEN'));
  });

  it('an unknown approval is NOT_FOUND', async () => {
    await expect(
      approvals.approve('0193b0a0-0000-7000-8000-0000000000ff', ADMIN_B),
    ).rejects.toSatisfy(code('NOT_FOUND'));
  });

  it('only two-person commands can be registered, each once', () => {
    expect(() => {
      approvals.register('SWITCH_RESUME', () => Promise.resolve());
    }).toThrow(/registered twice/);
    expect(() => {
      approvals.register('SWITCH_PAUSE' as never, () => Promise.resolve());
    }).toThrow(/not a two-person command/);
  });
});
