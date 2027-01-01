// Notification core (Plan P2-09; comms spec §2–§7, §14: T-NTF-01, T-NTF-03 … T-NTF-17, T-NTF-19, T-NTF-21 … T-NTF-24,
// T-NTF-29, and the integration parts of T-NTF-06, T-NTF-07 and T-NTF-08; OP-3, OP-4, OP-15). Accounts are created
// through the HTTP app (api_rw); the worker's modules run as worker_rw on the same migrated database with a fake
// messaging adapter, a test clock and `drain()` in place of the relay. The sweeper runs by calling its `listDue` and
// `work` with advanced time (comms spec §13).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import {
  type Actor,
  type EventName,
  type EventPayload,
  LEGAL_DOCUMENTS,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_RECIPIENT_TYPES,
  NOTIFICATION_STATUSES,
  NOTIFICATION_TEMPLATE_CODES,
  NOTIFICATION_TEMPLATES,
  type NotificationTemplateSpec,
  SYSTEM_ACTOR_ID,
} from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { AccessAccounts } from '../../src/modules/access/contracts/index.js';
import { RecordDeliveryReport } from '../../src/modules/comms/application/delivery-report.js';
import { NotificationConsumer } from '../../src/modules/comms/application/notification-consumer.js';
import { RetrySweeper } from '../../src/modules/comms/application/retry-sweeper.js';
import { WhatsAppSender } from '../../src/modules/comms/application/whatsapp-sender.js';
import { CommsRetention } from '../../src/modules/comms/contracts/index.js';
import { CATALOGUE } from '../../src/modules/comms/notifications/catalogue.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Config } from '../../src/platform/config/index.js';
import { Db } from '../../src/platform/db/index.js';
import { OrphanChecks } from '../../src/platform/maintenance/index.js';
import { DeliveryReports, Messaging } from '../../src/platform/messaging/index.js';
import { Outbox } from '../../src/platform/outbox/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';
import { startTestWorker, type TestWorker } from '../support/worker-app';

// T-NTF-10: every Sentry alert raised through the kernel helper is captured here.
const sentry = vi.hoisted(() => ({
  alerts: [] as { key: string; message: string; extra: Record<string, unknown> }[],
}));
vi.mock('../../src/platform/logging/sentry.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    reportAlert: (key: string, message: string, extra: Record<string, unknown>) => {
      sentry.alerts.push({ key, message, extra: { ...extra } });
    },
  };
});

const COOLDOWN_S = 30; // CFG-OTP-RESEND-COOLDOWN
const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };
const SYSTEM: Actor = { type: 'SYSTEM', id: SYSTEM_ACTOR_ID };
const ALLOW_LISTED = '+919999999999';
const CHECK = '23514';
const UNIQUE = '23505';
const MINUTE = 60_000;

interface SignedIn {
  phone: string;
  userId: string;
  token: string;
}

interface NtfRow {
  id: string;
  channel: string;
  status: string;
  attempts: number;
  template_code: string;
  params: Record<string, unknown>;
  deep_link_path: string | null;
  provider_message_id: string | null;
  read_at: Date | null;
  sent_at: Date | null;
  created_at: Date;
  event_id: string;
}

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

async function sqlState(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    return (error as { code?: string }).code ?? 'no-code';
  }
  return 'ok';
}

describe('comms notification core (P2-09)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let api: INestApplication;
  let server: Parameters<typeof request>[0];
  let worker: TestWorker;
  let db: Db;
  let outbox: Outbox;
  let config: Config;
  let consumer: NotificationConsumer;
  let sender: WhatsAppSender;
  let retry: RetrySweeper;
  let reports: DeliveryReports;
  let messaging: Messaging;
  const otpAdapter = new FakeMessagingAdapter();
  const adapter = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-12T06:00:00.000Z');
  const logs = captureLogs();
  const metricLines: string[] = [];

  let seq = 0;
  const newPhone = (): string => `+9197${String(++seq).padStart(8, '0')}`;

  const signIn = async (): Promise<SignedIn> => {
    const phone = newPhone();
    clock.advance((COOLDOWN_S + 1) * 1000);
    const otp = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const code = otpAdapter.last()?.code;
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
    return { phone, userId: claimsOf(token)['sub'] as string, token };
  };

  /** A signed-in user with the WhatsApp opt-in set as given (USER-002). */
  const newUser = async (whatsappOptIn = true, language: 'en' | 'hi' = 'en') => {
    const user = await signIn();
    await owner.query(
      `UPDATE app.usr_profile SET whatsapp_opt_in = $2, whatsapp_opt_in_at = $3, whatsapp_opt_in_version = $4,
              language = $5
        WHERE user_id = $1`,
      [
        user.userId,
        whatsappOptIn,
        whatsappOptIn ? clock.now() : null,
        whatsappOptIn ? LEGAL_DOCUMENTS.WHATSAPP.current : null,
        language,
      ],
    );
    return user;
  };

  const emit = <N extends EventName>(name: N, payload: EventPayload<N>): Promise<string> =>
    db.tx(() =>
      outbox.emit({ name, aggregateType: 'idn_user', aggregateId: randomUUID(), payload }),
    );
  const kycVerified = (userId: string) =>
    emit('access.kyc.verified', { userId, kycRecordId: randomUUID(), reverification: false });

  const rowsOf = async (userId: string): Promise<NtfRow[]> =>
    (
      await owner.query<NtfRow>(
        `SELECT id::text, channel, status, attempts, template_code, params, deep_link_path, provider_message_id,
                read_at, sent_at, created_at, event_id::text
           FROM app.ntf_notification WHERE user_id = $1 ORDER BY created_at, template_code, channel`,
        [userId],
      )
    ).rows;
  const whatsappOf = async (userId: string, code = 'KYC_VERIFIED'): Promise<NtfRow> => {
    const row = (await rowsOf(userId)).find(
      (r) => r.channel === 'WHATSAPP' && r.template_code === code,
    );
    if (row === undefined) throw new Error(`no WhatsApp row ${code}`);
    return row;
  };
  const rowById = async (id: string): Promise<NtfRow> => {
    const { rows } = await owner.query<NtfRow>(
      `SELECT id::text, channel, status, attempts, template_code, params, deep_link_path, provider_message_id,
              read_at, sent_at, created_at, event_id::text
         FROM app.ntf_notification WHERE id = $1`,
      [id],
    );
    if (rows[0] === undefined) throw new Error('row missing');
    return rows[0];
  };
  const queuedEvents = async (notificationId: string) =>
    (
      await owner.query<{ payload: { attempt: number } }>(
        `SELECT payload FROM app.plt_outbox
          WHERE event_name = 'comms.notification.queued' AND payload->>'notificationId' = $1
          ORDER BY created_at, id`,
        [notificationId],
      )
    ).rows.map((r) => r.payload.attempt);

  /** One sweeper run at the current test time; returns the ids it queued. */
  const sweep = async (): Promise<readonly string[]> => {
    const ids = await retry.listDue(clock.now(), 100);
    for (const id of ids) await retry.work(id);
    return ids;
  };
  const setRetries = async (n: number) => {
    await owner.query(
      `UPDATE app.plt_config_value SET value = $1::jsonb WHERE key = 'CFG-NOTIF-RETRIES'`,
      [JSON.stringify(n)],
    );
    await config.reload();
  };
  const commsAlerts = () => sentry.alerts.filter((a) => a.key.startsWith('comms.'));
  const deadLogs = () => logs.lines().filter((l) => l['alert'] === 'comms.notification-dead');

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    api = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: otpAdapter, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
    });
    server = api.getHttpServer() as Parameters<typeof request>[0];
    worker = await startTestWorker({
      databaseUrl: database.urls.worker,
      ownerUrl: database.urls.owner,
      messaging: { adapter, allowList: [ALLOW_LISTED] },
      clock,
      logs,
      metricLines,
    });
    db = worker.app.get(Db);
    outbox = worker.app.get(Outbox);
    config = worker.app.get(Config);
    consumer = worker.app.get(NotificationConsumer);
    sender = worker.app.get(WhatsAppSender);
    retry = worker.app.get(RetrySweeper);
    reports = worker.app.get(DeliveryReports);
    messaging = worker.app.get(Messaging);
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await api.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await worker.drain(['comms']);
    await setRetries(3);
    // Close the messaging circuit breaker left by an earlier test's failures with one accepted send.
    clock.advance(MINUTE);
    adapter.clear();
    await messaging.sendTemplate({
      to: '+919800000000',
      template: 'goparcel_breaker_reset',
      language: 'en',
      bodyParams: [],
      subject: { type: 'ntf_notification', id: randomUUID() },
    });
    adapter.clear();
    logs.clear();
    metricLines.length = 0;
    sentry.alerts.length = 0;
  });

  describe('tables and templates (§2, §3)', () => {
    it('T-NTF-08: every registry code has active WHATSAPP and IN_APP rows in English (recipient templates WHATSAPP only); Hindi warns until P10', async () => {
      const { rows } = await owner.query<{
        code: string;
        channel: string;
        language: string;
        provider_template_id: string | null;
      }>(`SELECT code, channel, language, provider_template_id FROM app.ntf_template WHERE active`);
      const missingHindi: string[] = [];
      for (const code of NOTIFICATION_TEMPLATE_CODES) {
        // A delivery's recipient has no account, so no in-app list (custody spec §4.5, §17; P6-02).
        const channels = code === 'RECIPIENT_LINK' ? ['WHATSAPP'] : ['WHATSAPP', 'IN_APP'];
        for (const channel of channels) {
          const en = rows.find(
            (r) => r.code === code && r.channel === channel && r.language === 'en',
          );
          expect(en, `${code} ${channel} en`).toBeDefined();
          if (channel === 'WHATSAPP') expect(en?.provider_template_id).toMatch(/^[a-z0-9_]+$/);
          if (!rows.some((r) => r.code === code && r.channel === channel && r.language === 'hi')) {
            missingHindi.push(`${code}/${channel}`);
          }
        }
      }
      // Hindi copy comes from DD-6 (complete before Stage A, Plan §3): a warning, not a failure, until P10.
      if (missingHindi.length > 0) {
        // eslint-disable-next-line no-console -- T-NTF-08 is a warning, not a failure, until P10
        console.warn(`T-NTF-08: no active Hindi template for ${missingHindi.join(', ')}`);
      }
      const all = await owner.query<{ code: string }>('SELECT DISTINCT code FROM app.ntf_template');
      for (const r of all.rows) expect(NOTIFICATION_TEMPLATE_CODES as string[]).toContain(r.code);
    });

    it('T-NTF-06: every seeded body uses only its own parameters', async () => {
      const { rows } = await owner.query<{ code: string; channel: string; body: string }>(
        'SELECT code, channel, body FROM app.ntf_template',
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        const spec = NOTIFICATION_TEMPLATES[
          row.code as keyof typeof NOTIFICATION_TEMPLATES
        ] as NotificationTemplateSpec;
        if (row.channel === 'WHATSAPP') {
          const used = [...row.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
          for (const n of used) expect(n, row.code).toBeLessThanOrEqual(spec.whatsappParams.length);
          expect(row.body).not.toMatch(/\{[a-zA-Z]+\}/);
        } else {
          const names = [...row.body.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]);
          for (const name of names)
            expect(Object.keys(spec.params.shape), row.code).toContain(name);
          expect(row.body).not.toMatch(/\{\{/);
        }
        expect(row.body).not.toMatch(/SMS|OTP|code/i);
      }
    });

    it('at most one active row per code, channel and language; WhatsApp rows name their Meta template', async () => {
      const insert = (active: boolean, provider: string | null, version: number) =>
        owner.query(
          `INSERT INTO app.ntf_template (id, updated_at, code, channel, language, provider_template_id, body,
                                         template_version, active)
           VALUES ($1, $2, 'KYC_VERIFIED', 'WHATSAPP', 'en', $3, 'x', $4, $5)`,
          [randomUUID(), clock.now(), provider, version, active],
        );
      expect(await sqlState(insert(true, 'goparcel_kyc_verified_v9', 9))).toBe(UNIQUE);
      expect(await sqlState(insert(false, null, 9))).toBe(CHECK);
      expect(await sqlState(insert(false, 'goparcel_kyc_verified_v1', 1))).toBe(UNIQUE);
    });

    it('CHECKs hold exactly the contracts values; T-NTF-07: a deep link never carries a token', async () => {
      const user = randomUUID();
      const insert = (over: Record<string, unknown>) => {
        const row = {
          recipient_type: 'USER',
          user_id: user,
          delivery_id: null,
          channel: 'IN_APP',
          status: 'DELIVERED',
          deep_link_path: '/kyc/status',
          read_at: null,
          ...over,
        };
        return owner.query(
          `INSERT INTO app.ntf_notification (id, updated_at, recipient_type, recipient_key, user_id, delivery_id,
                                             event_id, template_code, channel, status, deep_link_path, read_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'KYC_VERIFIED', $8, $9, $10, $11)`,
          [
            randomUUID(),
            clock.now(),
            row.recipient_type,
            `x:${randomUUID()}`,
            row.user_id,
            row.delivery_id,
            randomUUID(),
            row.channel,
            row.status,
            row.deep_link_path,
            row.read_at,
          ],
        );
      };
      for (const status of NOTIFICATION_STATUSES)
        expect(await sqlState(insert({ status }))).toBe('ok');
      for (const channel of NOTIFICATION_CHANNELS) {
        expect(await sqlState(insert({ channel, read_at: null }))).toBe('ok');
      }
      for (const type of NOTIFICATION_RECIPIENT_TYPES) {
        const isUser = type === 'USER';
        expect(
          await sqlState(
            insert({
              recipient_type: type,
              user_id: isUser ? user : null,
              delivery_id: type === 'RECIPIENT' ? randomUUID() : null,
              channel: isUser ? 'IN_APP' : 'WHATSAPP',
              status: 'QUEUED',
            }),
          ),
          type,
        ).toBe('ok');
      }
      expect(await sqlState(insert({ status: 'READ' }))).toBe(CHECK);
      expect(await sqlState(insert({ channel: 'SMS' }))).toBe(CHECK);
      expect(await sqlState(insert({ user_id: null }))).toBe(CHECK);
      expect(
        await sqlState(insert({ recipient_type: 'RECIPIENT', user_id: null, channel: 'WHATSAPP' })),
      ).toBe(CHECK);
      expect(
        await sqlState(
          insert({ recipient_type: 'STAFF', user_id: null, channel: 'IN_APP', status: 'QUEUED' }),
        ),
      ).toBe(CHECK);
      expect(await sqlState(insert({ channel: 'WHATSAPP', read_at: clock.now() }))).toBe(CHECK);
      expect(await sqlState(insert({ deep_link_path: `recipient:${randomUUID()}` }))).toBe('ok');
      for (const link of [
        '/r/abcdefTOKEN123',
        'r/abcdefTOKEN123',
        'recipient:abcdefTOKEN',
        'https://x/kyc',
      ]) {
        expect(await sqlState(insert({ deep_link_path: link })), link).toBe(CHECK);
      }
      await owner.query('DELETE FROM app.ntf_notification WHERE user_id = $1', [user]);
    });
  });

  describe('consumer (§5.1–§5.3)', () => {
    it('T-NTF-01: an opted-in user gets one IN_APP row (DELIVERED) and one WHATSAPP row (QUEUED → SENT), one send', async () => {
      const user = await newUser(true);
      const eventId = await kycVerified(user.userId);
      await worker.drain();
      const rows = await rowsOf(user.userId);
      expect(rows.map((r) => [r.channel, r.status])).toEqual([
        ['IN_APP', 'DELIVERED'],
        ['WHATSAPP', 'SENT'],
      ]);
      const [inApp, whatsapp] = rows;
      expect(inApp).toMatchObject({
        template_code: 'KYC_VERIFIED',
        params: {},
        deep_link_path: '/kyc/status',
        attempts: 0,
        event_id: eventId,
      });
      // OP-8: sent_at = created_at for in-app rows.
      expect(inApp?.sent_at?.getTime()).toBe(inApp?.created_at.getTime());
      expect(whatsapp).toMatchObject({ attempts: 1, deep_link_path: '/kyc/status' });
      expect(whatsapp?.provider_message_id).toBe(adapter.templates[0]?.providerMessageId);
      expect(adapter.templateCalls).toBe(1);
      expect(adapter.templates[0]).toMatchObject({
        to: user.phone,
        language: 'en',
        message: {
          template: 'goparcel_kyc_verified_v1',
          bodyParams: [],
          urlButtonParam: 'kyc/status',
        },
      });
      const created = metricLines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .filter((m) => 'comms.notifications_created' in m);
      expect(created.map((m) => m['channel']).sort()).toEqual(['IN_APP', 'WHATSAPP']);
    });

    it('T-NTF-17 / T-NTF-19: an opted-out user gets the in-app row of every template and no WhatsApp row', async () => {
      const user = await newUser(false);
      await emit('access.kyc.verified', {
        userId: user.userId,
        kycRecordId: randomUUID(),
        reverification: false,
      });
      await emit('access.kyc.rejected', {
        userId: user.userId,
        kycRecordId: randomUUID(),
        outcomeReason: 'FACE_MISMATCH',
        retriesLeft: 2,
      });
      await emit('access.kyc.reverify_required', {
        userId: user.userId,
        kycRecordId: randomUUID(),
        cause: 'OPS_REQUEST',
      });
      await emit('access.user.restricted', {
        userId: user.userId,
        reason: 'STAFF',
        restrictionId: randomUUID(),
      });
      await emit('access.user.suspended', { userId: user.userId, stateEventId: randomUUID() });
      await emit('access.user.reinstated', { userId: user.userId, status: 'ACTIVE' });
      // P3-10a: the ticket-review templates.
      const tripId = randomUUID();
      await emit('network.trip.verified', { tripId, travelerId: user.userId, by: 'STAFF' });
      await emit('network.trip.ticket_rejected', {
        tripId,
        travelerId: user.userId,
        proofId: randomUUID(),
        reason: 'UNREADABLE',
        reuploadAllowed: true,
      });
      // P4-06: the marketplace templates (marketplace spec §16), with the user on both sides of each booking.
      const ids = { shipmentId: randomUUID(), tripId };
      for (const direction of ['TO_SENDER', 'TO_TRAVELER'] as const) {
        await emit('marketplace.match_alert.created', {
          alertId: randomUUID(),
          userId: user.userId,
          ...ids,
          direction,
        });
      }
      const facts = {
        bookingId: randomUUID(),
        ...ids,
        senderId: user.userId,
        travelerId: user.userId,
        initiator: 'SENDER' as const,
      };
      await emit('marketplace.booking.requested', { ...facts, status: 'REQUESTED' });
      await emit('marketplace.booking.offered', { ...facts, status: 'OFFERED' });
      await emit('marketplace.booking.accepted', {
        ...facts,
        status: 'CONFIRMED',
        paymentMethod: 'CASH_PICKUP',
      });
      await emit('marketplace.booking.rejected', { ...facts, status: 'REJECTED' });
      await emit('marketplace.booking.expired', { ...facts, status: 'EXPIRED' });
      await emit('marketplace.booking.confirmed', {
        ...facts,
        status: 'CONFIRMED',
        paymentMethod: 'CASH_PICKUP',
      });
      await emit('marketplace.booking.cancelled', {
        ...facts,
        status: 'CANCELLED_BY_SENDER',
        fromStatus: 'REQUESTED',
        cancelReason: 'SENDER_WITHDREW',
      });
      await emit('marketplace.shipment.expired', {
        shipmentId: ids.shipmentId,
        senderId: user.userId,
      });
      // P4-07: the restriction cascade's ops-attention message (marketplace spec §12.2, §16).
      await emit('marketplace.booking.custody_resolution_required', {
        ...facts,
        status: 'CONFIRMED',
        userId: user.userId,
        trigger: 'SUSPENDED',
      });
      // P5-04: the payment-deadline release and the automatic refund (money spec §6.4, §18).
      await emit('marketplace.booking.expired', {
        ...facts,
        status: 'PAYMENT_EXPIRED',
        fromStatus: 'ACCEPTED_AWAITING_PAYMENT',
      });
      await emit('money.refund.requested', {
        refundId: randomUUID(),
        bookingId: facts.bookingId,
        personId: user.userId,
        kind: 'AUTOMATIC',
        reason: 'CAPTURE_AFTER_EXPIRY',
        amountPaise: 12_000,
      });
      // P5-05: the refund results (money spec §7.3, §7.4, §18).
      for (const name of ['money.refund.succeeded', 'money.refund.failed'] as const) {
        await emit(name, {
          refundId: randomUUID(),
          bookingId: facts.bookingId,
          personId: user.userId,
          kind: 'AUTOMATIC',
          amountPaise: 12_000,
        });
      }
      // P5-07: dues added, dues paid, a lapsed contingent credit (money spec §10, §18).
      await emit('money.dues.item_created', {
        personId: user.userId,
        duesItemId: randomUUID(),
        role: 'SENDER',
        source: 'MISSED_HANDOVER_FEE',
        amountPaise: 5_000,
      });
      await emit('money.dues.paid', {
        personId: user.userId,
        linkId: randomUUID(),
        amountPaise: 5_000,
        outstandingAfterPaise: 0,
      });
      await emit('money.credit.lapsed', {
        travelerId: user.userId,
        contingentCreditId: randomUUID(),
        amountPaise: 1_000,
      });
      // P5-08: only a replacement sends the notice (a first account sends nothing).
      await emit('money.beneficiary.verified', {
        personId: user.userId,
        beneficiaryId: randomUUID(),
        replaced: false,
      });
      await emit('money.beneficiary.verified', {
        personId: user.userId,
        beneficiaryId: randomUUID(),
        replaced: true,
      });
      // P5-10: an online accept asks the sender to pay (money spec §18).
      await emit('marketplace.booking.accepted', {
        ...facts,
        status: 'ACCEPTED_AWAITING_PAYMENT',
        paymentMethod: 'ONLINE',
      });
      // P6-04: a pending-sync report held, then superseded (custody spec §7.1, §7.3, §17).
      const report = {
        pendingReportId: randomUUID(),
        bookingId: facts.bookingId,
        type: 'SENDER_CANCEL' as const,
        applyAt: '2027-01-01T00:30:00.000Z',
        senderId: user.userId,
        travelerId: user.userId,
      };
      await emit('marketplace.pending_report.held', report);
      await emit('marketplace.pending_report.superseded', report);
      await worker.drain();
      const rows = await rowsOf(user.userId);
      expect(rows.every((r) => r.channel === 'IN_APP' && r.status === 'DELIVERED')).toBe(true);
      // Every template some catalogue event sends, and every template has its event.
      expect([...new Set(rows.map((r) => r.template_code))].sort()).toEqual(
        [...new Set(Object.values(CATALOGUE).map((e) => e.template))].sort(),
      );
      // RECIPIENT_LINK goes to a delivery's recipient, who has no account (WhatsApp only; custody spec §4.5, P6-02).
      // The P6-05 delivery messages look up a real delivery through custody (custody spec §17); they are
      // covered end to end by T-CSW-01/02/04/07 in test/custody/reveal-alerts.test.ts.
      const deliveryDriven = new Set<string>([
        'RECIPIENT_LINK',
        'SEAT_REVEALED',
        'TRAVELER_APPROACHING',
        'TRAVELER_ARRIVED',
        'DELIVERY_OVERDUE',
        'CASH_CONFIRMED',
        'PICKED_UP',
        'DELIVERED',
      ]);
      expect(
        NOTIFICATION_TEMPLATE_CODES.filter(
          (c) => !deliveryDriven.has(c) && !rows.some((r) => r.template_code === c),
        ),
      ).toEqual([]);
      expect(adapter.templateCalls).toBe(0);
    });

    it('T-NTF-23: P2 templates open /kyc/status, /account/status and /kyc; P3 ticket templates open the trip (App Flow §10, OP-12)', async () => {
      const user = await newUser(false);
      const userId = user.userId;
      const kycRecordId = randomUUID();
      await emit('access.kyc.verified', { userId, kycRecordId, reverification: false });
      await emit('access.kyc.rejected', {
        userId,
        kycRecordId,
        outcomeReason: 'FACE_MISMATCH',
        retriesLeft: 1,
      });
      await emit('access.kyc.reverify_required', { userId, kycRecordId, cause: 'OPS_REQUEST' });
      await emit('access.user.restricted', { userId, reason: 'DUES', restrictionId: randomUUID() });
      await emit('access.user.suspended', { userId, stateEventId: randomUUID() });
      await emit('access.user.reinstated', { userId, status: 'ACTIVE' });
      const tripId = randomUUID();
      await emit('network.trip.verified', { tripId, travelerId: userId, by: 'STAFF' });
      await emit('network.trip.ticket_rejected', {
        tripId,
        travelerId: userId,
        proofId: randomUUID(),
        reason: 'NAME_MISMATCH',
        reuploadAllowed: false,
      });
      await worker.drain();
      // P2 (6), P3-10a (2), P4-06 (10), P4-07 (1), P5-04 (2), P5-05 (2), P5-07 (3), P5-08 (1), P5-10 (1), P6-04 (2)
      expect(Object.keys(CATALOGUE)).toHaveLength(30);
      const links = Object.fromEntries(
        (await rowsOf(user.userId)).map((r) => [r.template_code, r.deep_link_path]),
      );
      expect(links).toEqual({
        KYC_VERIFIED: '/kyc/status',
        KYC_REJECTED: '/kyc/status',
        KYC_REVERIFY_REQUIRED: '/kyc',
        ACCOUNT_RESTRICTED: '/account/status',
        ACCOUNT_SUSPENDED: '/account/status',
        ACCOUNT_REINSTATED: '/account/status',
        TRIP_VERIFIED: `/trips/${tripId}`,
        TICKET_REJECTED: `/trips/${tripId}/ticket`,
      });
      const rejected = (await rowsOf(user.userId)).find(
        (r) => r.template_code === 'TICKET_REJECTED',
      );
      expect(rejected?.params).toEqual({ tripId, reason: 'NAME_MISMATCH', reuploadAllowed: false });
      const restricted = (await rowsOf(user.userId)).find(
        (r) => r.template_code === 'ACCOUNT_RESTRICTED',
      );
      expect(restricted?.params).toEqual({ reason: 'DUES' });
    });

    it('T-NTF-03: a rolled-back access transaction creates no notification; the committed one does', async () => {
      const user = await newUser(true);
      const accounts = worker.app.get(AccessAccounts);
      await expect(
        db.tx(async () => {
          await accounts.restrict(user.userId, 'RISK', SYSTEM);
          throw new Error('business failure');
        }),
      ).rejects.toThrow('business failure');
      await worker.drain();
      expect(await rowsOf(user.userId)).toEqual([]);

      await db.tx(() => accounts.restrict(user.userId, 'RISK', SYSTEM));
      await worker.drain();
      const rows = await rowsOf(user.userId);
      expect(rows.map((r) => [r.template_code, r.channel, r.status, r.params])).toEqual([
        ['ACCOUNT_RESTRICTED', 'IN_APP', 'DELIVERED', { reason: 'RISK' }],
        ['ACCOUNT_RESTRICTED', 'WHATSAPP', 'SENT', { reason: 'RISK' }],
      ]);
    });

    it('T-NTF-12: the same event twice → one row per channel and one queued event', async () => {
      const user = await newUser(true);
      const eventId = await kycVerified(user.userId);
      await worker.drain();
      // Delivered again past the kernel's plt_processed_event dedupe: the unique key still holds.
      await db.tx(() =>
        consumer.notify(
          CATALOGUE['comms.notify-kyc-verified'],
          { userId: user.userId, kycRecordId: randomUUID(), reverification: false },
          { eventId, aggregateType: 'idn_user', aggregateId: user.userId, requestId: null },
        ),
      );
      await worker.drain();
      const rows = await rowsOf(user.userId);
      expect(rows).toHaveLength(2);
      const whatsapp = rows.find((r) => r.channel === 'WHATSAPP');
      expect(await queuedEvents(whatsapp?.id ?? '')).toEqual([1]);
      expect(adapter.templateCalls).toBe(1);
    });

    it('an unknown account gets nothing', async () => {
      const userId = randomUUID();
      await kycVerified(userId);
      await worker.drain();
      expect(await rowsOf(userId)).toEqual([]);
    });
  });

  describe('sending (§5.4)', () => {
    it('T-NTF-05: the active template in the user language; inactive rows unused; missing hi → en + warning; none → FAILED', async () => {
      const hiRow = randomUUID();
      const inactiveHi = randomUUID();
      await owner.query(
        `INSERT INTO app.ntf_template (id, updated_at, code, channel, language, provider_template_id, body,
                                       template_version, active)
         VALUES ($1, $3, 'KYC_VERIFIED', 'WHATSAPP', 'hi', 'goparcel_kyc_verified_test_hi', 'test', 1, true),
                ($2, $3, 'KYC_REJECTED', 'WHATSAPP', 'hi', 'goparcel_kyc_rejected_test_hi', 'test', 1, false)`,
        [hiRow, inactiveHi, clock.now()],
      );
      try {
        const user = await newUser(true, 'hi');
        await kycVerified(user.userId);
        await emit('access.kyc.rejected', {
          userId: user.userId,
          kycRecordId: randomUUID(),
          outcomeReason: 'FACE_MISMATCH',
          retriesLeft: 2,
        });
        await worker.drain();
        expect(adapter.templates.map((t) => [t.message.template, t.language])).toEqual([
          ['goparcel_kyc_verified_test_hi', 'hi'],
          ['goparcel_kyc_rejected_v1', 'en'],
        ]);
        expect(
          logs
            .lines()
            .filter((l) => l['msg'] === 'no active template in the user language; English used'),
        ).toEqual([expect.objectContaining({ templateCode: 'KYC_REJECTED', language: 'hi' })]);

        await owner.query(
          `UPDATE app.ntf_template SET active = false WHERE code = 'ACCOUNT_SUSPENDED' AND channel = 'WHATSAPP'`,
        );
        await emit('access.user.suspended', { userId: user.userId, stateEventId: randomUUID() });
        await worker.drain();
        const row = await whatsappOf(user.userId, 'ACCOUNT_SUSPENDED');
        expect(row).toMatchObject({ status: 'FAILED', attempts: 1, provider_message_id: null });
        expect(adapter.templateCalls).toBe(2);
        expect(logs.lines().find((l) => l['msg'] === 'notification attempt failed')).toMatchObject({
          reason: 'TEMPLATE_UNAVAILABLE',
          notificationId: row.id,
        });
      } finally {
        await owner.query(
          `UPDATE app.ntf_template SET active = true WHERE code = 'ACCOUNT_SUSPENDED' AND channel = 'WHATSAPP'
              AND language = 'en' AND template_version = 1`,
        );
        await owner.query('DELETE FROM app.ntf_template WHERE id = ANY($1::uuid[])', [
          [hiRow, inactiveHi],
        ]);
      }
    });

    it('T-NTF-21: one decryption log row per attempt with the notification id; no phone or text stored or logged', async () => {
      adapter.failNextTemplate('PROVIDER');
      const user = await newUser(true);
      await kycVerified(user.userId);
      await worker.drain();
      clock.advance(MINUTE);
      await sweep();
      await worker.drain();
      const row = await whatsappOf(user.userId);
      expect(row).toMatchObject({ status: 'SENT', attempts: 2 });
      const { rows: access } = await owner.query<{ kind: string; field: string; purpose: string }>(
        `SELECT kind, field, purpose FROM app.idn_sensitive_access
          WHERE user_id = $1 AND purpose LIKE 'notification:%'`,
        [user.userId],
      );
      expect(access).toEqual([
        { kind: 'CONTACT_DECRYPT', field: 'phone', purpose: `notification:${row.id}` },
        { kind: 'CONTACT_DECRYPT', field: 'phone', purpose: `notification:${row.id}` },
      ]);
      const digits = user.phone.slice(1);
      const stored = await owner.query(
        'SELECT row_to_json(n)::text AS j FROM app.ntf_notification n WHERE user_id = $1',
        [user.userId],
      );
      for (const r of stored.rows as { j: string }[]) {
        expect(r.j).not.toContain(digits);
        expect(r.j).not.toMatch(/GoParcel:/);
      }
      expect(logs.text()).not.toContain(digits);
      expect(logs.text()).not.toContain(user.phone.slice(-10));
    });

    it('T-NTF-22: alpha + a number not on the allow-list → SUPPRESSED_ALPHA, row DEAD, no alert; in-app unaffected', async () => {
      const user = await newUser(true);
      adapter.reaches = true;
      try {
        await kycVerified(user.userId);
        await worker.drain();
      } finally {
        adapter.reaches = false;
      }
      const rows = await rowsOf(user.userId);
      expect(rows.map((r) => [r.channel, r.status])).toEqual([
        ['IN_APP', 'DELIVERED'],
        ['WHATSAPP', 'DEAD'],
      ]);
      expect(adapter.templateCalls).toBe(0);
      expect(commsAlerts()).toEqual([]);
      expect(deadLogs()).toEqual([]);
      expect(logs.lines().find((l) => l['msg'] === 'notification dead')).toMatchObject({
        reason: 'SUPPRESSED_ALPHA',
      });
      // A dead row is final: the sweeper leaves it alone.
      clock.advance(30 * MINUTE);
      expect(await sweep()).not.toContain(rows[1]?.id);
    });

    it('T-NTF-13: a duplicate job for a SENT row, or one with a stale attempt, makes no provider call', async () => {
      const user = await newUser(true);
      await kycVerified(user.userId);
      await worker.drain();
      const row = await whatsappOf(user.userId);
      expect(row.status).toBe('SENT');
      for (const attempt of [1, 2, 5]) {
        await db.tx(() => sender.send({ notificationId: row.id, attempt }));
      }
      expect(adapter.templateCalls).toBe(1);
      expect(await rowById(row.id)).toMatchObject({ status: 'SENT', attempts: 1 });
    });

    it('OP-3: a RECIPIENT failure is DEAD at once, with the alert', async () => {
      adapter.failNextTemplate('RECIPIENT');
      const user = await newUser(true);
      await kycVerified(user.userId);
      await worker.drain();
      const row = await whatsappOf(user.userId);
      expect(row).toMatchObject({ status: 'DEAD', attempts: 1 });
      expect(deadLogs()).toEqual([
        expect.objectContaining({ notificationId: row.id, errorClass: 'RECIPIENT', attempts: 1 }),
      ]);
      expect(commsAlerts()).toHaveLength(1);
    });

    it('§5.4 step 3: no number (unknown or deleted account) → DEAD without an alert', async () => {
      const id = randomUUID();
      await owner.query(
        `INSERT INTO app.ntf_notification (id, updated_at, recipient_type, recipient_key, user_id, event_id,
                                           template_code, channel, status, deep_link_path)
         VALUES ($1, $2, 'USER', $3, $4, $5, 'KYC_VERIFIED', 'WHATSAPP', 'QUEUED', '/kyc/status')`,
        [id, clock.now(), `user:${id}`, randomUUID(), randomUUID()],
      );
      await db.tx(() => sender.send({ notificationId: id, attempt: 1 }));
      expect(await rowById(id)).toMatchObject({ status: 'DEAD', attempts: 1 });
      expect(adapter.templateCalls).toBe(0);
      expect(commsAlerts()).toEqual([]);
      await owner.query('DELETE FROM app.ntf_notification WHERE id = $1', [id]);
    });
  });

  describe('retries and dead letters (§5.5, §5.6)', () => {
    it('T-NTF-09 / T-NTF-10: attempts at +0, +1, +2, +4 min, then DEAD with one error log, one Sentry event, the metric', async () => {
      adapter.failNextTemplate('PROVIDER', 10);
      const user = await newUser(true);
      await kycVerified(user.userId);
      await worker.drain();
      const id = (await whatsappOf(user.userId)).id;
      expect(await rowById(id)).toMatchObject({ status: 'FAILED', attempts: 1 });

      for (const [waitMinutes, attempts] of [
        [1, 2],
        [2, 3],
        [4, 4],
      ] as const) {
        clock.advance(waitMinutes * MINUTE - 1000);
        expect(await sweep()).not.toContain(id); // not yet due
        clock.advance(1000);
        expect(await sweep()).toContain(id);
        await worker.drain();
        expect((await rowById(id)).attempts).toBe(attempts);
      }
      expect(await rowById(id)).toMatchObject({ status: 'DEAD', attempts: 4 });
      expect(adapter.templateCalls).toBe(4);
      expect(await queuedEvents(id)).toEqual([1, 2, 3, 4]);

      const dead = deadLogs();
      expect(dead).toHaveLength(1);
      expect(dead[0]).toMatchObject({
        notificationId: id,
        templateCode: 'KYC_VERIFIED',
        event: 'access.kyc.verified',
        attempts: 4,
        errorClass: 'PROVIDER',
      });
      expect(commsAlerts()).toEqual([
        {
          key: 'comms.notification-dead:KYC_VERIFIED',
          message: 'notification KYC_VERIFIED dead-lettered',
          extra: {
            notificationId: id,
            templateCode: 'KYC_VERIFIED',
            event: 'access.kyc.verified',
            attempts: 4,
            errorClass: 'PROVIDER',
          },
        },
      ]);
      const text = JSON.stringify([dead, commsAlerts()]);
      expect(text).not.toContain(user.phone.slice(1));
      expect(text).not.toMatch(/kyc\/status|http/);
      const deadMetric = metricLines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .filter((m) => 'comms.notifications_dead' in m);
      expect(deadMetric).toEqual([expect.objectContaining({ templateCode: 'KYC_VERIFIED' })]);
      // Never re-routed and never retried after DEAD.
      clock.advance(60 * MINUTE);
      expect(await sweep()).not.toContain(id);
    });

    it('T-NTF-11: one failure then success → SENT with attempts = 2', async () => {
      adapter.failNextTemplate('CONFIGURATION');
      const user = await newUser(true);
      await kycVerified(user.userId);
      await worker.drain();
      clock.advance(MINUTE);
      await sweep();
      await worker.drain();
      expect(await whatsappOf(user.userId)).toMatchObject({ status: 'SENT', attempts: 2 });
      expect(deadLogs()).toEqual([]);
    });

    it('T-NTF-24: CFG-NOTIF-RETRIES = 0 → DEAD after the first failure', async () => {
      await setRetries(0);
      adapter.failNextTemplate('PROVIDER');
      const user = await newUser(true);
      await kycVerified(user.userId);
      await worker.drain();
      expect(await whatsappOf(user.userId)).toMatchObject({ status: 'DEAD', attempts: 1 });
      expect(deadLogs()).toHaveLength(1);
    });

    it('a lowered CFG-NOTIF-RETRIES dead-letters a FAILED row whose budget is spent', async () => {
      adapter.failNextTemplate('PROVIDER', 2);
      const user = await newUser(true);
      await kycVerified(user.userId);
      await worker.drain();
      clock.advance(MINUTE);
      await sweep();
      await worker.drain();
      const id = (await whatsappOf(user.userId)).id;
      expect(await rowById(id)).toMatchObject({ status: 'FAILED', attempts: 2 });
      await setRetries(1);
      clock.advance(2 * MINUTE);
      await sweep();
      expect(await rowById(id)).toMatchObject({ status: 'DEAD', attempts: 2 });
      expect(deadLogs()).toEqual([expect.objectContaining({ errorClass: 'RETRIES_EXHAUSTED' })]);
      expect(adapter.templateCalls).toBe(2);
    });

    it('a QUEUED row whose send job never ran is queued again after 10 minutes', async () => {
      const user = await newUser(true);
      // A row stuck in QUEUED (its send job was lost): only the sweeper brings it back.
      const stuck = randomUUID();
      await owner.query(
        `INSERT INTO app.ntf_notification (id, updated_at, recipient_type, recipient_key, user_id, event_id,
                                           template_code, channel, status, deep_link_path)
         VALUES ($1, $2, 'USER', $3, $4, $5, 'KYC_VERIFIED', 'WHATSAPP', 'QUEUED', '/kyc/status')`,
        [stuck, clock.now(), `user:${user.userId}`, user.userId, randomUUID()],
      );
      clock.advance(10 * MINUTE - 1000);
      expect(await sweep()).not.toContain(stuck);
      clock.advance(1000);
      expect(await sweep()).toContain(stuck);
      await worker.drain();
      expect(await rowById(stuck)).toMatchObject({ status: 'SENT', attempts: 1 });
    });

    it('T-NTF-04: messaging fails every attempt → the KYC record stays VERIFIED and the in-app row exists', async () => {
      adapter.failNextTemplate('PROVIDER', 10);
      const user = await newUser(true);
      const started = await request(server)
        .post('/api/v1/kyc/sessions')
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ method: 'DIGILOCKER', kycPurposeVersion: LEGAL_DOCUMENTS.KYC_PURPOSE.current })
        .expect(201);
      await request(server)
        .post(
          `/api/v1/kyc/sessions/${(started.body as { attemptId: string }).attemptId}/stub-result`,
        )
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ outcome: 'PASS' })
        .expect(200);
      await worker.drain();
      for (const minutes of [1, 2, 4]) {
        clock.advance(minutes * MINUTE);
        await sweep();
        await worker.drain();
      }
      const kyc = await owner.query<{ status: string }>(
        'SELECT status FROM app.kyc_record WHERE user_id = $1',
        [user.userId],
      );
      expect(kyc.rows[0]?.status).toBe('VERIFIED');
      const rows = await rowsOf(user.userId);
      expect(rows.map((r) => [r.channel, r.status])).toEqual([
        ['IN_APP', 'DELIVERED'],
        ['WHATSAPP', 'DEAD'],
      ]);
    });
  });

  describe('delivery reports (§5.7; P2-12)', () => {
    const sentRow = async () => {
      const user = await newUser(true);
      await kycVerified(user.userId);
      await worker.drain();
      const row = await whatsappOf(user.userId);
      expect(row.status).toBe('SENT');
      return { user, row };
    };
    const report = async (
      providerMessageId: string,
      status: 'delivered' | 'read' | 'failed',
      failureClass?: 'RECIPIENT' | 'PROVIDER',
    ) => {
      await reports.apply({
        providerMessageId,
        status,
        at: clock.now(),
        ...(failureClass === undefined ? {} : { failureClass }),
      });
      await worker.drain();
    };

    it('T-NTF-14: DELIVERED (and read, reported as delivered) → DELIVERED', async () => {
      const { row } = await sentRow();
      await report(row.provider_message_id ?? '', 'read');
      expect(await rowById(row.id)).toMatchObject({ status: 'DELIVERED' });
      const reportsMetric = metricLines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .filter((m) => 'comms.delivery_reports' in m);
      expect(reportsMetric).toEqual([expect.objectContaining({ status: 'DELIVERED' })]);
    });

    it('T-NTF-15: FAILED → FAILED; the next attempt is again WhatsApp only; DEAD after the budget', async () => {
      await setRetries(1);
      const { user, row } = await sentRow();
      await report(row.provider_message_id ?? '', 'failed', 'PROVIDER');
      expect(await rowById(row.id)).toMatchObject({ status: 'FAILED', attempts: 1 });
      clock.advance(MINUTE);
      await sweep();
      await worker.drain();
      const second = await rowById(row.id);
      expect(second).toMatchObject({ status: 'SENT', attempts: 2 });
      expect(second.provider_message_id).not.toBe(row.provider_message_id);
      expect(adapter.templateCalls).toBe(2);
      // No other channel and no new row: still one WhatsApp row and one in-app row.
      expect((await rowsOf(user.userId)).map((r) => r.channel)).toEqual(['IN_APP', 'WHATSAPP']);
      await report(second.provider_message_id ?? '', 'failed', 'PROVIDER');
      expect(await rowById(row.id)).toMatchObject({ status: 'DEAD', attempts: 2 });
      expect(deadLogs()).toHaveLength(1);
    });

    it('OP-3: a RECIPIENT report is DEAD at once', async () => {
      const { row } = await sentRow();
      await report(row.provider_message_id ?? '', 'failed', 'RECIPIENT');
      expect(await rowById(row.id)).toMatchObject({ status: 'DEAD', attempts: 1 });
      expect(deadLogs()).toEqual([expect.objectContaining({ errorClass: 'RECIPIENT' })]);
    });

    it('T-NTF-16: never backwards; an older attempt or another subject is ignored', async () => {
      const { row } = await sentRow();
      await report(row.provider_message_id ?? '', 'delivered');
      expect((await rowById(row.id)).status).toBe('DELIVERED');
      // A failure after delivery changes nothing (the kernel does not even emit it; the handler refuses it too).
      const handler = worker.app.get(RecordDeliveryReport);
      const base = {
        messageId: randomUUID(),
        providerMessageId: row.provider_message_id ?? '',
        subjectType: 'ntf_notification' as const,
        subjectId: row.id,
      };
      await db.tx(() => handler.handle({ ...base, status: 'FAILED', failureClass: 'PROVIDER' }));
      expect((await rowById(row.id)).status).toBe('DELIVERED');

      // Another row, SENT: a report for an older attempt's id or for another subject type is ignored.
      const other = (await sentRow()).row;
      await db.tx(() =>
        handler.handle({
          ...base,
          providerMessageId: 'wamid.older-attempt',
          subjectId: other.id,
          status: 'FAILED',
          failureClass: 'PROVIDER',
        }),
      );
      await db.tx(() =>
        handler.handle({
          ...base,
          providerMessageId: other.provider_message_id ?? '',
          subjectType: 'idn_otp_challenge',
          subjectId: other.id,
          status: 'DELIVERED',
          failureClass: null,
        }),
      );
      expect(await rowById(other.id)).toMatchObject({ status: 'SENT', attempts: 1 });
    });
  });

  describe('maintenance (§2.3, OP-15)', () => {
    it('T-NTF-29: a row with an unknown user_id fails the comms.ntf-notification-user orphan check', async () => {
      const orphanId = randomUUID();
      await owner.query(
        `INSERT INTO app.ntf_notification (id, updated_at, recipient_type, recipient_key, user_id, event_id,
                                           template_code, channel, status)
         VALUES ($1, $2, 'USER', $3, $4, $5, 'KYC_VERIFIED', 'IN_APP', 'DELIVERED')`,
        [orphanId, clock.now(), `user:${orphanId}`, randomUUID(), randomUUID()],
      );
      const checks = worker.app.get(OrphanChecks);
      expect(checks.names()).toContain('comms.ntf-notification-user');
      const findings = await checks.run();
      const finding = findings.find((f) => f.name === 'comms.ntf-notification-user');
      expect(finding?.sample).toContain(orphanId);
      await owner.query('DELETE FROM app.ntf_notification WHERE id = $1', [orphanId]);
      const after = await checks.run();
      expect(after.find((f) => f.name === 'comms.ntf-notification-user')).toBeUndefined();
    });

    it('purgeExpired deletes rows older than 12 months, as worker_rw, in batches', async () => {
      const user = await newUser(false);
      const old = [randomUUID(), randomUUID(), randomUUID()];
      const aged = new Date(clock.now().getTime() - 366 * 24 * 60 * MINUTE);
      for (const id of old) {
        await owner.query(
          `INSERT INTO app.ntf_notification (id, created_at, updated_at, recipient_type, recipient_key, user_id,
                                             event_id, template_code, channel, status)
           VALUES ($1, $2, $2, 'USER', $3, $4, $5, 'KYC_VERIFIED', 'IN_APP', 'DELIVERED')`,
          [id, aged, `user:${user.userId}`, user.userId, randomUUID()],
        );
      }
      await kycVerified(user.userId);
      await worker.drain();
      expect(await worker.app.get(CommsRetention).purgeExpired(clock.now(), 2)).toBe(3);
      const left = await rowsOf(user.userId);
      expect(left.map((r) => r.id)).not.toEqual(expect.arrayContaining([old[0]]));
      expect(left).toHaveLength(1);
    });
  });
});
