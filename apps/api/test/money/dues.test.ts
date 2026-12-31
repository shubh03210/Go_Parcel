// Dues (Plan P5-07; money spec §10, §22; PAY-009, PAY-010, PD-10, PD-35, PD-58, BR-38): T-DUE-01, T-DUE-04 …
// T-DUE-13 (T-DUE-02 and T-DUE-03 run in the shipments, bookings, accept and matching suites, which own the publish,
// request, accept and match routes). `/me/dues` runs over HTTP (api_rw, signed-in users); links, link payments,
// write-offs and the daily jobs run in the worker's modules (worker_rw) on a test clock; the `fake` adapter talks to the
// payment fake of apps/fake-providers. A link is "paid" on the fake's link page, then provider truth is applied as the
// webhook handler does (`ProviderTruth.applyLinkStatus`). Users and dues are created per test.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { type Actor, LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { MoneyDues, MoneyLedger } from '../../src/modules/money/contracts/index.js';
import {
  DuesAgeJob,
  WriteOffCandidates,
} from '../../src/modules/money/dues/application/dues-jobs.js';
import { DuesLinks } from '../../src/modules/money/dues/application/dues-links.js';
import { DuesLinkPayments } from '../../src/modules/money/dues/application/link-payments.js';
import { BalanceProof } from '../../src/modules/money/ledger/application/balance-proof.js';
import { PollPendingSweeper } from '../../src/modules/money/payments/application/poll-pending.js';
import { ProviderTruth } from '../../src/modules/money/payments/application/provider-truth.js';
import { Approvals } from '../../src/platform/approvals/index.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Db } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { Sweep } from '../../src/platform/sweep/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { metricsNamed, startMessagingApp } from '../support/messaging-app';
import { seedSenderDues, seedTravelerDues } from '../support/money';
import { fakePaymentAdapter, type PaymentsFake, startPaymentsFake } from '../support/payments';
import { insertRow, rows } from '../support/rows';
import { startTestWorker, type TestWorker } from '../support/worker-app';

const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface Party {
  token: string;
  userId: string;
}

interface LinkBody {
  linkId: string;
  amountPaise: number;
  expiresAt: string;
  url: string;
}

describe('dues: items, links, allocation, overpayment, ageing, write-off, revival (P5-07)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let fake: PaymentsFake;
  let app: INestApplication;
  let server: Server;
  let worker: TestWorker;
  const clock = new TestClock('2026-12-31T06:00:00.000Z');
  const messaging = new FakeMessagingAdapter();
  const logs = captureLogs();
  const workerLogs = captureLogs();
  const workerMetrics: string[] = [];

  const db = () => worker.app.get(Db);
  const ledger = () => worker.app.get(MoneyLedger);
  const links = () => worker.app.get(DuesLinks);
  const linkPayments = () => worker.app.get(DuesLinkPayments);
  const truth = () => worker.app.get(ProviderTruth);
  const drain = (modules = ['money', 'comms']) => worker.drain(modules);

  // --- HTTP ------------------------------------------------------------------------------------------------
  const getDues = (p: Party) =>
    request(server).get('/api/v1/me/dues').set('Authorization', `Bearer ${p.token}`);
  const postLink = (p: Party, key: string = randomUUID()) =>
    request(server)
      .post('/api/v1/me/dues/payment-link')
      .set('Authorization', `Bearer ${p.token}`)
      .set('Idempotency-Key', key)
      .send();

  let phoneSeq = 0;
  /** A signed-in user (OTP over the fake messaging adapter). */
  const party = async (): Promise<Party> => {
    clock.advance(31_000); // OTP resend cool-down
    const phone = `+9197${String(++phoneSeq).padStart(8, '0')}`;
    const otp = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const code = messaging.last()?.code;
    if (code === undefined) throw new Error('no code sent');
    const res = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({
        challengeId: (otp.body as { challengeId: string }).challengeId,
        code,
        phone,
        consent: CONSENT,
      })
      .expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const userId = (
      JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        sub: string;
      }
    ).sub;
    return { token, userId };
  };
  const person = () => rows.user(owner);
  /** A person with a profile (signed in once), for the notification assertions. */
  const signedPerson = async () => (await party()).userId;

  // --- seeding and reads -------------------------------------------------------------------------------------
  const senderDues = async (
    senderId: string,
    feePaise: number,
    traveler?: { id: string; sharePaise: number },
  ) => {
    clock.advance(1_000); // created_at orders the items (oldest first)
    return seedSenderDues(db(), ledger(), {
      senderId,
      feePaise,
      ...(traveler === undefined ? {} : { traveler }),
      bookingId: randomUUID(),
    });
  };
  const travelerDues = async (
    travelerId: string,
    amountPaise: number,
    source: 'CASH_COMMISSION' | 'COMPENSATION_RECOVERY' = 'CASH_COMMISSION',
  ) => {
    clock.advance(1_000);
    return seedTravelerDues(db(), ledger(), { travelerId, amountPaise, source });
  };

  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const { rows: found } = await owner.query(sql, params);
    return found[0] as T;
  };
  const item = (id: string) =>
    one<{ paid_amount_paise: number; written_off_at: Date | null }>(
      `SELECT paid_amount_paise, written_off_at FROM app.ldg_dues_item WHERE id = $1`,
      [id],
    );
  const credit = (id: string) =>
    one<{ status: string; funded_amount_paise: number; lapsed_at: Date | null }>(
      `SELECT status, funded_amount_paise, lapsed_at FROM app.ldg_contingent_credit WHERE id = $1`,
      [id],
    );
  const link = (id: string) =>
    one<{
      status: string;
      amount_paise: number;
      paid_amount_paise: number | null;
      provider_payment_id: string | null;
      provider_link_id: string | null;
    }>(
      `SELECT status, amount_paise, paid_amount_paise, provider_payment_id, provider_link_id
         FROM app.pay_dues_payment_link WHERE id = $1`,
      [id],
    );
  /** The signed lines of the link's journals of one rule: `account[:party]` → amount. */
  const lines = async (rule: string, causeId: string) => {
    const { rows: found } = await owner.query<{
      code: string;
      party: string | null;
      amount: string;
    }>(
      `SELECT a.code, a.party_id::text AS party, p.amount_paise::text AS amount
         FROM app.ldg_journal_entry j JOIN app.ldg_posting p ON p.journal_entry_id = j.id
         JOIN app.ldg_account a ON a.id = p.account_id
        WHERE j.rule = $1 AND j.cause_id = $2 ORDER BY a.code, a.party_id`,
      [rule, causeId],
    );
    return Object.fromEntries(
      found.map((r) => [r.party === null ? r.code : `${r.code}:${r.party}`, Number(r.amount)]),
    );
  };
  const journalCount = async (rule: string, causeId: string) =>
    Number(
      (
        await one<{ n: string }>(
          `SELECT count(*)::text AS n FROM app.ldg_journal_entry WHERE rule = $1 AND cause_id = $2`,
          [rule, causeId],
        )
      ).n,
    );
  const outbox = async (name: string, aggregateId?: string) =>
    (
      await owner.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM app.plt_outbox WHERE event_name = $1
            AND ($2::uuid IS NULL OR aggregate_id = $2::uuid) ORDER BY id`,
        [name, aggregateId ?? null],
      )
    ).rows.map((r) => r.payload);
  const notifications = async (userId: string) =>
    (
      await owner.query<{ template_code: string; deep_link_path: string | null }>(
        `SELECT template_code, deep_link_path FROM app.ntf_notification WHERE user_id = $1 ORDER BY id`,
        [userId],
      )
    ).rows;
  const fundedItems = async (creditId: string) =>
    (
      await owner.query<{
        person_id: string;
        source: string;
        funding: string;
        status: string;
        amount_paise: number;
      }>(
        `SELECT person_id::text, source, funding, status, amount_paise FROM app.pay_payable_item
          WHERE contingent_credit_id = $1 ORDER BY id`,
        [creditId],
      )
    ).rows;

  /** A link for everything the person owes (the use case behind `POST /me/dues/payment-link`). */
  const openLink = async (personId: string) => (await links().request(personId)).view;
  /** Pays the link on the fake's link page (also a cancelled or expired one) and applies provider truth. */
  const payLink = async (view: { linkId: string; url: string }) => {
    const res = await fetch(view.url, { method: 'POST' });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    return truth().applyLinkStatus(view.linkId);
  };

  // --- staff --------------------------------------------------------------------------------------------------
  const staff = async (roles: Actor['roles']): Promise<Actor> => ({
    type: 'STAFF',
    id: await rows.staff(owner),
    roles: roles ?? [],
  });
  /** Ages items into write-off candidates (sender: created 181 days ago; traveler: DUES restriction 91 days ago). */
  const makeCandidate = async (itemId: string) => {
    const row = await one<{ person_id: string; role: string }>(
      `SELECT person_id::text, role FROM app.ldg_dues_item WHERE id = $1`,
      [itemId],
    );
    if (row.role === 'SENDER') {
      await owner.query(`UPDATE app.ldg_dues_item SET created_at = $2 WHERE id = $1`, [
        itemId,
        new Date(clock.now().getTime() - 181 * DAY),
      ]);
    } else {
      await restrictForDues(row.person_id, 91);
    }
  };
  const restrictForDues = async (userId: string, daysAgo: number) => {
    await owner.query(
      `UPDATE app.idn_restriction SET lifted_at = $2, lifted_by_actor_type = 'SYSTEM'
        WHERE user_id = $1 AND reason = 'DUES' AND lifted_at IS NULL`,
      [userId, clock.now()],
    );
    await insertRow(owner, 'idn_restriction', {
      id: randomUUID(),
      updated_at: clock.now(),
      user_id: userId,
      reason: 'DUES',
      opened_at: new Date(clock.now().getTime() - daysAgo * DAY),
      opened_by_actor_type: 'SYSTEM',
    });
  };
  const writeOff = async (itemIds: string[]) => {
    const [proposer, approver] = [await staff(['FINANCE']), await staff(['FINANCE'])];
    const { approvalId } = await worker.app
      .get(MoneyDues)
      .proposeWriteOff({ duesItemIds: itemIds, reason: 'UNRECOVERABLE', staff: proposer });
    await worker.app.get(Approvals).approve(approvalId, approver);
    return { proposer, approver, approvalId };
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    fake = await startPaymentsFake();
    const port = fakePaymentAdapter(fake.baseUrl, { timeoutMs: 2_000 });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: messaging, allowList: [] },
      clock,
      logs,
      metricLines: [],
      payments: port,
    });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter: new FakeMessagingAdapter(), allowList: [] },
      clock,
      logs: workerLogs,
      metricLines: workerMetrics,
      payments: port,
    });
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await fake.reset();
    await fake.configure({ now: clock.now().toISOString(), webhookUrl: null });
    await drain(); // nothing of an earlier test is left for this one
  });

  it('T-DUE-01: postDuesCharge → dues item, OPEN contingent credit, E23 journal, money.dues.changed and money.dues.item_created; DUES_ADDED to the person', async () => {
    const sender = await signedPerson();
    const traveler = await person();
    const charge = await senderDues(sender, 1_000, { id: traveler, sharePaise: 300 });
    expect(await item(charge.duesItemId)).toMatchObject({
      paid_amount_paise: 0,
      written_off_at: null,
    });
    expect(charge.contingentCreditId).not.toBeNull();
    expect(await credit(charge.contingentCreditId ?? '')).toMatchObject({
      status: 'OPEN',
      funded_amount_paise: 0,
    });
    const journal = await one<{ rule: string }>(
      `SELECT rule FROM app.ldg_journal_entry WHERE id = $1`,
      [charge.journalEntryId],
    );
    expect(journal.rule).toBe('E23');
    expect(await outbox('money.dues.changed', charge.duesItemId)).toEqual([{ personId: sender }]);
    expect(await outbox('money.dues.item_created', charge.duesItemId)).toEqual([
      {
        personId: sender,
        duesItemId: charge.duesItemId,
        role: 'SENDER',
        source: 'MISSED_HANDOVER_FEE',
        amountPaise: 1_000,
      },
    ]);
    await drain();
    expect(await notifications(sender)).toContainEqual({
      template_code: 'DUES_ADDED',
      deep_link_path: '/money/dues',
    });
  });

  it('T-DUE-04: link amount = outstanding (201); a second call reuses it (200, one provider link); outstanding changed → old link cancelled at the provider, new one; NO_DUES_OWED; provider down → PAYMENT_UNAVAILABLE, reused next time; OPEN past expiry → EXPIRED by poll-pending', async () => {
    const p = await party();
    await senderDues(p.userId, 3_000);
    await travelerDues(p.userId, 2_000);
    const first = await postLink(p).expect(201);
    const l1 = first.body as LinkBody;
    expect(l1).toMatchObject({ amountPaise: 5_000 });
    expect(l1.url).toContain('/payments/links/');
    expect(Date.parse(l1.expiresAt) - clock.now().getTime()).toBe(24 * HOUR); // CFG-DUES-LINK-TTL (OP-7)
    const again = await postLink(p).expect(200);
    expect((again.body as LinkBody).linkId).toBe(l1.linkId);
    expect(
      (await fake.calls()).filter((c) => c.method === 'POST' && c.path === '/links'),
    ).toHaveLength(1);
    expect(await link(l1.linkId)).toMatchObject({ status: 'OPEN', amount_paise: 5_000 });

    // Dues added: the open link no longer matches → CANCELLED (cancelled at the provider after commit), new link.
    await senderDues(p.userId, 500);
    const l2 = (await postLink(p).expect(201)).body as LinkBody;
    expect(l2.linkId).not.toBe(l1.linkId);
    expect(l2.amountPaise).toBe(5_500);
    expect((await link(l1.linkId)).status).toBe('CANCELLED');
    expect(await outbox('money.link.cancel_due', l1.linkId)).toEqual([{ linkId: l1.linkId }]);
    await drain(['money']);
    const calls = await fake.calls();
    expect(
      calls.some(
        (c) =>
          c.method === 'POST' && decodeURIComponent(c.path) === `/links/link:${l1.linkId}/cancel`,
      ),
    ).toBe(true);
    expect((await fakePort().fetchPaymentLink(`link:${l1.linkId}`)).data?.status).toBe('CANCELLED');
    // Privacy (T-PRV-MON-01 part): the call log holds kind, ref and outcome only.
    const logged = await owner.query<{ kind: string; ref: string; outcome: string }>(
      `SELECT kind, ref, outcome FROM app.pay_provider_call WHERE target_type = 'DUES_PAYMENT_LINK'
          AND target_id = $1 ORDER BY id`,
      [l1.linkId],
    );
    expect(logged.rows).toEqual([
      { kind: 'PAYMENT_LINK', ref: `link:${l1.linkId}`, outcome: 'OK' },
      { kind: 'LINK_CANCEL', ref: `link:${l1.linkId}`, outcome: 'OK' },
    ]);

    // Nothing owed → NO_DUES_OWED.
    const clear = await party();
    expect((await postLink(clear).expect(409)).body).toMatchObject({ code: 'NO_DUES_OWED' });

    // Provider unreachable → 503; the OPEN link is reused (and created at the provider) on the next call.
    const q = await party();
    await senderDues(q.userId, 700);
    await fake.queue([
      { op: 'createLink', outcome: '5XX', applyEffect: false },
      { op: 'fetchLink', outcome: '5XX' },
    ]);
    expect((await postLink(q).expect(503)).body).toMatchObject({ code: 'PAYMENT_UNAVAILABLE' });
    const pending = await one<{ id: string; provider_link_id: string | null }>(
      `SELECT id::text, provider_link_id FROM app.pay_dues_payment_link WHERE person_id = $1 AND status = 'OPEN'`,
      [q.userId],
    );
    expect(pending.provider_link_id).toBeNull();
    const retried = (await postLink(q).expect(200)).body as LinkBody;
    expect(retried.linkId).toBe(pending.id);
    expect((await link(pending.id)).provider_link_id).not.toBeNull();

    // Expiry: provider truth via money.poll-pending moves an OPEN link past its expiry to EXPIRED.
    clock.advance(25 * HOUR);
    await fake.configure({ now: clock.now().toISOString() });
    await worker.app.get(Sweep).run(worker.app.get(PollPendingSweeper));
    expect((await link(retried.linkId)).status).toBe('EXPIRED');
    expect((await link(l2.linkId)).status).toBe('EXPIRED');
  });

  it('T-DUE-05: a payment is applied oldest first across both roles; partial payment leaves the newest; allocations, E14 per role, money.dues.paid; applied once', async () => {
    const p = await signedPerson();
    const s1 = await senderDues(p, 3_000);
    const t1 = await travelerDues(p, 2_000);
    const s2 = await senderDues(p, 1_000);
    const view = await openLink(p);
    expect(view.amountPaise).toBe(6_000);
    // A payment of less than the link (the provider's amount is what counts): 4 000.
    const payment = { id: `pay_${randomUUID()}`, amountPaise: 4_000, capturedAt: clock.now() };
    expect(await linkPayments().applyPayment(view.linkId, payment)).toBe('PAID');
    expect((await item(s1.duesItemId)).paid_amount_paise).toBe(3_000);
    expect((await item(t1.duesItemId)).paid_amount_paise).toBe(1_000);
    expect((await item(s2.duesItemId)).paid_amount_paise).toBe(0);
    const allocations = await owner.query<{
      dues_item_id: string;
      amount_paise: number;
      source_type: string;
    }>(
      `SELECT dues_item_id::text, amount_paise, source_type FROM app.ldg_dues_allocation WHERE source_id = $1
        ORDER BY amount_paise DESC`,
      [view.linkId],
    );
    expect(allocations.rows).toEqual([
      { dues_item_id: s1.duesItemId, amount_paise: 3_000, source_type: 'LINK' },
      { dues_item_id: t1.duesItemId, amount_paise: 1_000, source_type: 'LINK' },
    ]);
    expect(await lines('E14', view.linkId)).toEqual({
      provider_merchant_balance: 4_000,
      [`sender_dues_receivable:${p}`]: -3_000,
      [`traveler_dues_receivable:${p}`]: -1_000,
    });
    expect(await link(view.linkId)).toMatchObject({
      status: 'PAID',
      paid_amount_paise: 4_000,
      provider_payment_id: payment.id,
    });
    expect(await outbox('money.dues.paid', view.linkId)).toEqual([
      { personId: p, linkId: view.linkId, amountPaise: 4_000, outstandingAfterPaise: 2_000 },
    ]);
    expect(await outbox('money.dues.changed', view.linkId)).toEqual([{ personId: p }]);
    // Redelivered (webhook again, poll): nothing more.
    expect(await linkPayments().applyPayment(view.linkId, payment)).toBe('UNCHANGED');
    expect(await journalCount('E14', view.linkId)).toBe(1);
    await drain();
    expect(await notifications(p)).toContainEqual({
      template_code: 'DUES_PAID',
      deep_link_path: '/money/dues',
    });
    expect(await worker.app.get(BalanceProof).prove()).toEqual([]);
  });

  it('T-DUE-06: a contingent credit is funded in proportion (rounded down), the remainder at full payment; E15 per increment; DUES_FUNDED MERCHANT items ELIGIBLE at once', async () => {
    const sender = await person();
    const traveler = await person();
    const charge = await senderDues(sender, 1_000, { id: traveler, sharePaise: 333 });
    const creditId = charge.contingentCreditId ?? '';
    const first = await openLink(sender);
    await linkPayments().applyPayment(first.linkId, {
      id: `pay_${randomUUID()}`,
      amountPaise: 500,
      capturedAt: clock.now(),
    });
    expect(await credit(creditId)).toMatchObject({
      status: 'PARTIALLY_FUNDED',
      funded_amount_paise: 166,
    });
    expect(await lines('E15', first.linkId)).toEqual({
      [`traveler_earnings_contingent:${traveler}`]: 166,
      [`traveler_earnings_payable:${traveler}`]: -166,
    });
    // The rest by a new link for what is still owed, paid on the provider page.
    const second = await openLink(sender);
    expect(second.amountPaise).toBe(500);
    expect(await payLink(second)).toMatchObject({ kind: 'LINK_APPLIED', result: 'PAID' });
    expect(await credit(creditId)).toMatchObject({ status: 'FUNDED', funded_amount_paise: 333 });
    expect((await lines('E15', second.linkId))[`traveler_earnings_payable:${traveler}`]).toBe(-167);
    expect(await fundedItems(creditId)).toEqual([
      {
        person_id: traveler,
        source: 'DUES_FUNDED',
        funding: 'MERCHANT',
        status: 'ELIGIBLE',
        amount_paise: 166,
      },
      {
        person_id: traveler,
        source: 'DUES_FUNDED',
        funding: 'MERCHANT',
        status: 'ELIGIBLE',
        amount_paise: 167,
      },
    ]);
    expect((await item(charge.duesItemId)).paid_amount_paise).toBe(1_000);
    expect(await worker.app.get(BalanceProof).prove()).toEqual([]);
  });

  it('T-DUE-07: a cancelled link paid after the dues were cleared → E14 excess to refunds in transit, DUES_OVERPAYMENT refund submitted against the link payment → E11 on the merchant balance; no balance kept; REFUND_SUCCEEDED opens /money/dues', async () => {
    const p = await signedPerson();
    await senderDues(p, 2_000);
    const stale = await openLink(p);
    await senderDues(p, 500);
    const current = await openLink(p);
    expect((await link(stale.linkId)).status).toBe('CANCELLED');
    await drain(['money']); // cancelled at the provider
    expect(await payLink(current)).toMatchObject({ result: 'PAID' });
    // The cancelled link is paid anyway (the provider page still takes it).
    expect(await payLink(stale)).toMatchObject({ kind: 'LINK_APPLIED', result: 'PAID' });
    expect(await link(stale.linkId)).toMatchObject({ status: 'PAID', paid_amount_paise: 2_000 });
    expect(await lines('E14', stale.linkId)).toEqual({
      provider_merchant_balance: 2_000,
      refunds_in_transit: -2_000,
    });
    expect(await outbox('money.dues.paid', stale.linkId)).toEqual([]);
    const refund = await one<{
      id: string;
      kind: string;
      amount_paise: number;
      status: string;
      payer_person_id: string;
    }>(
      `SELECT id::text, kind, amount_paise, status, payer_person_id::text FROM app.pay_refund
        WHERE dues_payment_link_id = $1`,
      [stale.linkId],
    );
    expect(refund).toMatchObject({
      kind: 'DUES_OVERPAYMENT',
      amount_paise: 2_000,
      status: 'REQUESTED',
      payer_person_id: p,
    });
    await drain(); // money.submit-refund → the refund of the link payment is submitted (pending at the fake)
    await fake.settleMovement({
      kind: 'refund',
      ref: `refund:${refund.id}:1`,
      outcome: 'PROCESSED',
    });
    await truth().applyRefundStatus(refund.id);
    await drain();
    expect(
      (
        await one<{ status: string }>(`SELECT status FROM app.pay_refund WHERE id = $1`, [
          refund.id,
        ])
      ).status,
    ).toBe('SUCCEEDED');
    const refundPost = (await fake.calls()).find(
      (c) => c.method === 'POST' && c.path === '/refunds',
    );
    expect(refundPost).toBeDefined();
    expect(await lines('E11', refund.id)).toEqual({
      refunds_in_transit: 2_000,
      provider_merchant_balance: -2_000,
    });
    // The person owes nothing and holds no credit balance.
    expect(await worker.app.get(MoneyDues).getSummary(p)).toMatchObject({
      totalPaise: 0,
      items: [],
    });
    expect(await notifications(p)).toContainEqual({
      template_code: 'REFUND_SUCCEEDED',
      deep_link_path: '/money/dues',
    });
    await drain();
    expect(await worker.app.get(BalanceProof).prove()).toEqual([]);
  });

  it('T-DUE-08: a link payment racing a new dues charge → the plan is re-verified under the locks and retried; the allocation covers the new item instead of refunding', async () => {
    const p = await person();
    const old = await senderDues(p, 2_000);
    const view = await openLink(p);
    const payments = linkPayments();
    const original = payments.snapshot.bind(payments);
    let raced: string | null = null;
    let calls = 0;
    const spy = vi.spyOn(payments, 'snapshot').mockImplementation(async (personId) => {
      calls += 1;
      const result = await original(personId);
      if (raced === null) {
        raced = (await senderDues(p, 1_500)).duesItemId; // commits between the plan and the locks
      }
      return result;
    });
    try {
      // 3 000 paid against 2 000 owed at plan time: without the re-check 1 000 would be refunded.
      expect(
        await payments.applyPayment(view.linkId, {
          id: `pay_${randomUUID()}`,
          amountPaise: 3_000,
          capturedAt: clock.now(),
        }),
      ).toBe('PAID');
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBeGreaterThanOrEqual(3); // plan, re-check (changed), plan again, re-check
    expect((await item(old.duesItemId)).paid_amount_paise).toBe(2_000);
    expect((await item(String(raced as string | null))).paid_amount_paise).toBe(1_000);
    expect(
      (
        await owner.query(`SELECT 1 FROM app.pay_refund WHERE dues_payment_link_id = $1`, [
          view.linkId,
        ])
      ).rowCount,
    ).toBe(0);
    expect(
      metricsNamed(workerMetrics, 'money.dues.link_apply_retry_total').length,
    ).toBeGreaterThanOrEqual(1);
    expect(await outbox('money.dues.paid', view.linkId)).toEqual([
      { personId: p, linkId: view.linkId, amountPaise: 3_000, outstandingAfterPaise: 500 },
    ]);
    expect(await worker.app.get(BalanceProof).prove()).toEqual([]);
  });

  it('T-DUE-09: money.dues-age emits money.dues.changed for an item past CFG-DUES-MAX-AGE-DAYS and for a DUES-restricted person whose rule is no longer met; nothing where rule and restriction agree', async () => {
    const aged = await person();
    const agedItem = await senderDues(aged, 1_000);
    await owner.query(`UPDATE app.ldg_dues_item SET created_at = $2 WHERE id = $1`, [
      agedItem.duesItemId,
      new Date(clock.now().getTime() - 31 * DAY),
    ]);
    const fresh = await person();
    await senderDues(fresh, 1_000);
    const liftable = await person();
    await restrictForDues(liftable, 1);
    const agreed = await person();
    const agreedItem = await senderDues(agreed, 1_000);
    await owner.query(`UPDATE app.ldg_dues_item SET created_at = $2 WHERE id = $1`, [
      agreedItem.duesItemId,
      new Date(clock.now().getTime() - 40 * DAY),
    ]);
    await restrictForDues(agreed, 5);
    const big = await person();
    await senderDues(big, 100_000); // CFG-DUES-BLOCK (₹1,000) reached
    const emitted = await worker.app.get(DuesAgeJob).emitDrift();
    expect(emitted).toEqual(expect.arrayContaining([aged, liftable, big]));
    expect(emitted).not.toContain(fresh);
    expect(emitted).not.toContain(agreed);
    expect(await outbox('money.dues.changed', liftable)).toEqual([{ personId: liftable }]);
    // Idempotent on its own: running again emits the same drift (the policy handler is the no-op, P5-07a).
    await worker.app.get(DuesAgeJob).run();
    expect(await outbox('money.dues.changed', liftable)).toHaveLength(2);
  });

  it('T-DUE-10: write-off candidates per rule — sender items unpaid CFG-SENDER-DUES-WRITEOFF-DAYS; traveler COMPENSATION_RECOVERY items CFG-WRITEOFF-AFTER-DAYS after the DUES restriction began; report line and gauge', async () => {
    const sender = await person();
    const oldSender = await senderDues(sender, 1_000);
    const youngSender = await senderDues(sender, 1_000);
    await owner.query(`UPDATE app.ldg_dues_item SET created_at = $2 WHERE id = $1`, [
      oldSender.duesItemId,
      new Date(clock.now().getTime() - 181 * DAY),
    ]);
    await owner.query(`UPDATE app.ldg_dues_item SET created_at = $2 WHERE id = $1`, [
      youngSender.duesItemId,
      new Date(clock.now().getTime() - 179 * DAY),
    ]);
    const longBlocked = await person();
    const recovery = await travelerDues(longBlocked, 2_000, 'COMPENSATION_RECOVERY');
    const commission = await travelerDues(longBlocked, 2_000, 'CASH_COMMISSION');
    await restrictForDues(longBlocked, 91);
    const recentlyBlocked = await person();
    const recentRecovery = await travelerDues(recentlyBlocked, 2_000, 'COMPENSATION_RECOVERY');
    await restrictForDues(recentlyBlocked, 89);
    const job = worker.app.get(WriteOffCandidates);
    const ids = (await job.list()).map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([oldSender.duesItemId, recovery.duesItemId]));
    for (const id of [youngSender.duesItemId, commission.duesItemId, recentRecovery.duesItemId]) {
      expect(ids).not.toContain(id);
    }
    workerMetrics.length = 0;
    await job.run();
    const gauges = metricsNamed(workerMetrics, 'money.writeoff.candidates');
    expect(gauges.map((g) => g['role']).sort()).toEqual(['SENDER', 'TRAVELER']);
    const line = workerLogs.lines().find((e) => e['msg'] === 'dues write-off candidates');
    expect(line?.['senderItemIds']).toEqual(expect.arrayContaining([oldSender.duesItemId]));
    expect(line?.['travelerItemIds']).toEqual(expect.arrayContaining([recovery.duesItemId]));
  });

  it('T-DUE-11: write-off is two-person (same approver → FORBIDDEN); E26 lapses the open credits and tells the traveler; E21 for traveler dues; a non-candidate → STATE_CONFLICT; written-off dues keep blocking and restricting', async () => {
    const sender = await person();
    const traveler = await signedPerson();
    const senderItem = await senderDues(sender, 1_000, { id: traveler, sharePaise: 300 });
    const travelerItem = await travelerDues(traveler, 2_000, 'COMPENSATION_RECOVERY');
    await makeCandidate(senderItem.duesItemId);
    await makeCandidate(travelerItem.duesItemId);
    // Aged past CFG-DUES-MAX-AGE-DAYS: the traveler's DUES restriction agrees with the policy rule.
    await owner.query(`UPDATE app.ldg_dues_item SET created_at = $2 WHERE id = $1`, [
      travelerItem.duesItemId,
      new Date(clock.now().getTime() - 40 * DAY),
    ]);
    const dues = worker.app.get(MoneyDues);
    const approvals = worker.app.get(Approvals);
    const financeA = await staff(['FINANCE']);
    // Only FINANCE proposes (OP-21).
    for (const roles of [['OPS'], ['SENIOR_ADMIN']] as const) {
      await expect(
        dues.proposeWriteOff({
          duesItemIds: [senderItem.duesItemId],
          reason: 'UNRECOVERABLE',
          staff: await staff([...roles]),
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    const { approvalId } = await dues.proposeWriteOff({
      duesItemIds: [senderItem.duesItemId, travelerItem.duesItemId],
      reason: 'UNRECOVERABLE',
      staff: financeA,
    });
    await expect(approvals.approve(approvalId, financeA)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect((await item(senderItem.duesItemId)).written_off_at).toBeNull();
    await approvals.approve(approvalId, await staff(['SENIOR_ADMIN']));

    expect(await lines('E26', senderItem.duesItemId)).toEqual({
      bad_debt_expense: 700,
      [`traveler_earnings_contingent:${traveler}`]: 300,
      [`sender_dues_receivable:${sender}`]: -1_000,
    });
    expect(await lines('E21', travelerItem.duesItemId)).toEqual({
      bad_debt_expense: 2_000,
      [`traveler_dues_receivable:${traveler}`]: -2_000,
    });
    expect((await item(senderItem.duesItemId)).written_off_at).not.toBeNull();
    expect(await credit(senderItem.contingentCreditId ?? '')).toMatchObject({ status: 'LAPSED' });
    expect(await outbox('money.credit.lapsed', senderItem.contingentCreditId ?? undefined)).toEqual(
      [
        {
          travelerId: traveler,
          contingentCreditId: senderItem.contingentCreditId,
          bookingId: expect.any(String) as string,
          amountPaise: 300,
        },
      ],
    );
    // Outstanding is unchanged: no money.dues.changed from the write-off; still blocking (PD-58).
    expect(await outbox('money.dues.changed', senderItem.duesItemId)).toHaveLength(1); // the charge's
    expect(await dues.hasUnpaidSenderDues(sender)).toBe(true);
    expect(await dues.getSummary(sender)).toMatchObject({
      totalPaise: 1_000,
      writtenOffPaise: 1_000,
    });
    // Still restricting: the traveler's DUES restriction agrees with the rule, so dues-age reports no drift.
    expect(await worker.app.get(DuesAgeJob).emitDrift()).not.toContain(traveler);
    await drain();
    expect(await notifications(traveler)).toContainEqual({
      template_code: 'CREDIT_LAPSED',
      deep_link_path: '/money',
    });

    // Not (or no longer) a candidate → STATE_CONFLICT on approval; nothing changes.
    const fresh = await senderDues(sender, 400);
    const again = await dues.proposeWriteOff({
      duesItemIds: [fresh.duesItemId],
      reason: 'UNRECOVERABLE',
      staff: financeA,
    });
    const err = await approvals
      .approve(again.approvalId, await staff(['FINANCE']))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect(err).toMatchObject({ code: 'STATE_CONFLICT', extra: { reason: 'NOT_A_CANDIDATE' } });
    expect((await item(fresh.duesItemId)).written_off_at).toBeNull();
    expect(await worker.app.get(BalanceProof).prove()).toEqual([]);
  });

  it('T-DUE-12: written-off sender dues paid by link → E27 (no E14), lapsed credits revived oldest first as ELIGIBLE DUES_FUNDED items; written-off traveler dues paid by link → E27 with s = 0, no E14', async () => {
    const sender = await person();
    const [t1, t2] = [await person(), await person()];
    const a = await senderDues(sender, 1_000, { id: t1, sharePaise: 200 });
    const b = await senderDues(sender, 600, { id: t2, sharePaise: 100 });
    await makeCandidate(a.duesItemId);
    await makeCandidate(b.duesItemId);
    await writeOff([a.duesItemId, b.duesItemId]);
    expect(await credit(a.contingentCreditId ?? '')).toMatchObject({ status: 'LAPSED' });
    const view = await openLink(sender);
    expect(view.amountPaise).toBe(1_600);
    expect(await payLink(view)).toMatchObject({ result: 'PAID' });
    expect(await journalCount('E14', view.linkId)).toBe(0);
    expect(await lines('E27', view.linkId)).toEqual({
      provider_merchant_balance: 1_600,
      bad_debt_recovery: -1_300,
      [`traveler_earnings_payable:${t1}`]: -200,
      [`traveler_earnings_payable:${t2}`]: -100,
    });
    expect(await credit(a.contingentCreditId ?? '')).toMatchObject({
      status: 'FUNDED',
      funded_amount_paise: 200,
    });
    expect(await credit(b.contingentCreditId ?? '')).toMatchObject({
      status: 'FUNDED',
      funded_amount_paise: 100,
    });
    expect(await fundedItems(a.contingentCreditId ?? '')).toEqual([
      {
        person_id: t1,
        source: 'DUES_FUNDED',
        funding: 'MERCHANT',
        status: 'ELIGIBLE',
        amount_paise: 200,
      },
    ]);
    expect(await fundedItems(b.contingentCreditId ?? '')).toHaveLength(1);
    expect(await worker.app.get(MoneyDues).hasUnpaidSenderDues(sender)).toBe(false);

    const traveler = await person();
    const owed = await travelerDues(traveler, 2_500, 'COMPENSATION_RECOVERY');
    await makeCandidate(owed.duesItemId);
    await writeOff([owed.duesItemId]);
    const tView = await openLink(traveler);
    expect(await payLink(tView)).toMatchObject({ result: 'PAID' });
    expect(await journalCount('E14', tView.linkId)).toBe(0);
    expect(await lines('E27', tView.linkId)).toEqual({
      provider_merchant_balance: 2_500,
      bad_debt_recovery: -2_500,
    });
    expect((await item(owed.duesItemId)).paid_amount_paise).toBe(2_500);
    expect(await worker.app.get(BalanceProof).prove()).toEqual([]);
  });

  it('T-DUE-13: GET /me/dues — totals by role, written-off shown, items oldest first, the open link; other users’ items never shown; SUSPENDED is served (and may get a link)', async () => {
    const p = await party();
    const other = await party();
    const s = await senderDues(p.userId, 1_200);
    const t = await travelerDues(p.userId, 800);
    await senderDues(other.userId, 9_900);
    await owner.query(`UPDATE app.ldg_dues_item SET written_off_at = $2 WHERE id = $1`, [
      s.duesItemId,
      clock.now(),
    ]);
    const body = (await getDues(p).expect(200)).body as Record<string, unknown>;
    expect(body).toEqual({
      totalPaise: 2_000,
      senderPaise: 1_200,
      travelerPaise: 800,
      writtenOffPaise: 1_200,
      oldestUnpaidAt: expect.any(String) as string,
      items: [
        {
          id: s.duesItemId,
          role: 'SENDER',
          source: 'MISSED_HANDOVER_FEE',
          bookingId: expect.any(String) as string,
          amountPaise: 1_200,
          outstandingPaise: 1_200,
          createdAt: expect.any(String) as string,
          writtenOff: true,
        },
        {
          id: t.duesItemId,
          role: 'TRAVELER',
          source: 'CASH_COMMISSION',
          bookingId: null,
          amountPaise: 800,
          outstandingPaise: 800,
          createdAt: expect.any(String) as string,
          writtenOff: false,
        },
      ],
      openLink: null,
    });
    await owner.query(
      `UPDATE app.idn_user SET status = 'SUSPENDED', status_reason = 'RISK' WHERE id = $1`,
      [p.userId],
    );
    clock.advance(31_000); // the route guard's session cache sees SUSPENDED now
    const created = (await postLink(p).expect(201)).body as LinkBody;
    const withLink = (await getDues(p).expect(200)).body as { openLink: unknown };
    expect(withLink.openLink).toEqual({
      id: created.linkId,
      amountPaise: 2_000,
      expiresAt: created.expiresAt,
      url: created.url,
    });
    const others = (await getDues(other).expect(200)).body as {
      items: { id: string }[];
      totalPaise: number;
    };
    expect(others.totalPaise).toBe(9_900);
    expect(others.items.map((i) => i.id)).not.toContain(s.duesItemId);
    await request(server).get('/api/v1/me/dues').expect(401);
  });

  /** The fake adapter, for reading the provider's view in assertions. */
  const fakePort = () => fakePaymentAdapter(fake.baseUrl, { timeoutMs: 2_000 });
});
