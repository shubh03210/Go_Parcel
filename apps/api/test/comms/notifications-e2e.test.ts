// Plan P2 exit, end to end in the API (comms spec §14, T-NTF-25): a tester completes stub KYC through the HTTP app;
// the real worker (WorkerModule: outbox relay, pg-boss handler queues) creates the in-app row and sends KYC_VERIFIED
// through the whatsapp-cloud adapter to the WhatsApp fake of apps/fake-providers, with the tester's number on the
// alpha allow-list. The browser-driven run of the same journey is the P2 web E2E (P2-10 / P2-12); on staging the
// demo uses the Meta test number.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { TestClock } from '../../src/platform/clock/index.js';
import { UnconfiguredStorage } from '../../src/platform/files/index.js';
import { WorkerModule } from '../../src/worker.module.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { TEST_CRYPTO_KEYS } from '../support/fake-crypto';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { fakeWhatsApp, startMessagingApp } from '../support/messaging-app';
import { type FakeProviders, startFakeProviders } from '../support/whatsapp';
import { TEST_BUCKETS } from '../support/in-memory-storage';

const TESTER = '+919812345678';
const CONSENT = { terms: LEGAL_DOCUMENTS.TERMS.current, privacy: LEGAL_DOCUMENTS.PRIVACY.current };

async function until<T>(read: () => Promise<T | undefined>, timeoutMs = 45_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(250);
  }
}

describe('T-NTF-25: stub KYC → the KYC notification (P2 exit)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let api: INestApplication;
  let worker: INestApplicationContext;
  let fake: FakeProviders;
  const otpAdapter = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-12T06:00:00.000Z');

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    fake = await startFakeProviders();
    api = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter: otpAdapter, allowList: [] },
      clock,
      logs: captureLogs(),
      metricLines: [],
    });
    worker = await NestFactory.createApplicationContext(
      WorkerModule.forRoot({
        databaseUrl: database.urls.worker,
        dbPoolMax: 5,
        pgBossPoolMax: 4,
        appStage: 'alpha',
        cryptoKeys: TEST_CRYPTO_KEYS,
        env: {},
        files: {
          storage: new UnconfiguredStorage(),
          buckets: TEST_BUCKETS,
        },
        messaging: { adapter: fakeWhatsApp(fake.whatsappUrl, 5_000), allowList: [TESTER] },
      }),
      { logger: false },
    );
  }, 240_000);

  afterAll(async () => {
    await worker.close();
    await api.close();
    await fake.stop();
    await owner.end();
    await database.stop();
  });

  it('the in-app row exists and the WhatsApp fake receives KYC_VERIFIED for the tester', async () => {
    const server = api.getHttpServer() as Parameters<typeof request>[0];
    const otp = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone: TESTER, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const res = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({
        challengeId: (otp.body as { challengeId: string }).challengeId,
        code: otpAdapter.last()?.code,
        phone: TESTER,
        consent: CONSENT,
      })
      .expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const userId = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { sub: string };
    await owner.query(
      `UPDATE app.usr_profile SET whatsapp_opt_in = true, whatsapp_opt_in_at = $2, whatsapp_opt_in_version = $3
        WHERE user_id = $1`,
      [userId.sub, clock.now(), LEGAL_DOCUMENTS.WHATSAPP.current],
    );

    const started = await request(server)
      .post('/api/v1/kyc/sessions')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ method: 'DIGILOCKER', kycPurposeVersion: LEGAL_DOCUMENTS.KYC_PURPOSE.current })
      .expect(201);
    await request(server)
      .post(`/api/v1/kyc/sessions/${(started.body as { attemptId: string }).attemptId}/stub-result`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ outcome: 'PASS' })
      .expect(200);

    const send = await until(async () =>
      (await fake.calls('whatsapp')).find(
        (c) =>
          (c.body as { template?: { name?: string } } | null)?.template?.name ===
          'goparcel_kyc_verified_v1',
      ),
    );
    expect(send.body).toMatchObject({
      to: TESTER.slice(1),
      type: 'template',
      template: { name: 'goparcel_kyc_verified_v1', language: { code: 'en' } },
    });
    const rows = await until(async () => {
      const { rows: found } = await owner.query<{ channel: string; status: string }>(
        `SELECT channel, status FROM app.ntf_notification WHERE user_id = $1 ORDER BY channel`,
        [userId.sub],
      );
      return found.some((r) => r.channel === 'WHATSAPP' && r.status === 'SENT') ? found : undefined;
    });
    expect(rows).toEqual([
      { channel: 'IN_APP', status: 'DELIVERED' },
      { channel: 'WHATSAPP', status: 'SENT' },
    ]);
  }, 90_000);
});
