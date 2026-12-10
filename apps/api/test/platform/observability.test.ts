// Request ids end to end, request logs, HTTP metrics and the health endpoints (Plan P1-16; platform spec
// §9; tests T-LOG-02, T-ERR-01 (logs half), T-HLT-01). Runs as api_rw on a migrated database.
import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  Body,
  Controller,
  Global,
  type INestApplication,
  Logger,
  Module,
  Post,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createZodDto } from 'nestjs-zod';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Actor } from '@goparcel/contracts';
import { Audit, AuditModule } from '../../src/platform/audit/index.js';
import { AuthzModule, User } from '../../src/platform/authz/index.js';
import { ClockModule } from '../../src/platform/clock/index.js';
import { ConfigModule } from '../../src/platform/config/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db, DbModule } from '../../src/platform/db/index.js';
import { PlatformHttpModule } from '../../src/platform/http/index.js';
import { createLogger, LoggingModule, PinoNestLogger } from '../../src/platform/logging/index.js';
import { METRICS_SINK } from '../../src/platform/metrics/index.js';
import { Outbox, OutboxModule } from '../../src/platform/outbox/index.js';
import { RateLimitModule } from '../../src/platform/rate-limit/index.js';
import { SwitchesModule } from '../../src/platform/switches/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeCrypto } from '../support/fake-crypto';
import { actorHeader, TEST_ACTOR_HEADER, TestActorResolver } from '../support/test-actor-resolver';

const USER: Actor = { type: 'USER', id: '0193b0a0-0000-7000-8000-000000000001' };
const AGGREGATE = '0193b0a0-0000-7000-8000-0000000000f1';
const OBJECT_KEY = `evidence/${AGGREGATE}/0193b0a0-0000-7000-8000-0000000000f2.jpg`;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

class Thing extends createZodDto(z.object({ seats: z.number().int().positive() }).strict()) {}

@Controller('t')
class TestController {
  private readonly logger = new Logger('Test');

  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly outbox: Outbox,
  ) {}

  /** Writes an audit row and an outbox event, and logs, all under the request's id. */
  @Post('act')
  @User()
  async act(): Promise<{ ok: true }> {
    this.logger.log('acting');
    await this.db.tx(async () => {
      await this.audit.record({ action: 'TEST_ACT', entityType: 'test', entityId: AGGREGATE });
      await this.outbox.emit({
        name: 'platform.file.verified',
        aggregateType: 'test',
        aggregateId: AGGREGATE,
        payload: { purpose: 'evidence', objectKey: OBJECT_KEY, sha256: 'a'.repeat(64) },
      });
    });
    return { ok: true };
  }

  @Post('things')
  @User()
  things(@Body() body: Thing): { seats: number } {
    return { seats: body.seats };
  }
}

const metricLines: string[] = [];

@Global()
@Module({
  providers: [
    { provide: METRICS_SINK, useValue: (line: string) => metricLines.push(line) },
    { provide: Crypto, useClass: FakeCrypto },
  ],
  exports: [METRICS_SINK, Crypto],
})
class TestInfraModule {}

const metrics = (name: string): Record<string, unknown>[] =>
  metricLines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((m) => name in m);

describe('observability (P1-16)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Server;
  const logs = captureLogs();
  const as = (actor: Actor): [string, string] => [TEST_ACTOR_HEADER, actorHeader(actor)];

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    const mod = await Test.createTestingModule({
      imports: [
        TestInfraModule,
        ClockModule,
        PlatformHttpModule,
        DbModule.forRoot({ url: database.urls.api, poolMax: 4 }),
        OutboxModule,
        AuditModule,
        RateLimitModule,
        LoggingModule,
        ConfigModule.forRoot({ stage: 'alpha' }),
        SwitchesModule.forRoot(),
        AuthzModule.forRoot({ resolver: new TestActorResolver() }),
      ],
      controllers: [TestController],
    }).compile();
    app = mod.createNestApplication({
      logger: new PinoNestLogger(createLogger({ service: 'api', destination: logs.stream })),
    });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(() => {
    logs.clear();
    metricLines.length = 0;
  });

  /** Lines are written when the response finishes; give the 'finish' listener a moment. */
  const settled = () => sleep(50);

  it('T-LOG-02: a caller request id is echoed and appears in logs, audit and the event (job data)', async () => {
    const requestId = '0193b0a0-0000-7000-8000-00000000abcd';
    const res = await request(server)
      .post('/t/act')
      .set('X-Request-Id', requestId)
      .set(...as(USER))
      .expect(201);
    expect(res.headers['x-request-id']).toBe(requestId);
    await settled();

    const lines = logs.lines().filter((l) => l['requestId'] === requestId);
    expect(lines.map((l) => l['msg'])).toEqual(expect.arrayContaining(['acting', 'request']));
    const acting = lines.find((l) => l['msg'] === 'acting');
    expect(acting).toMatchObject({ actorType: 'USER', context: 'Test' });
    expect(acting?.['actor']).toMatch(/^[0-9a-f]{16}$/);
    expect(logs.text()).not.toContain(USER.id);

    const audit = await owner.query<{ request_id: string }>(
      `SELECT request_id FROM app.plt_audit_log WHERE action = 'TEST_ACT' AND request_id = $1`,
      [requestId],
    );
    expect(audit.rows).toHaveLength(1);
    // The relay copies request_id into every handler job (P1-09); handlers run under it again.
    const event = await owner.query<{ request_id: string }>(
      `SELECT request_id FROM app.plt_outbox WHERE aggregate_id = $1::uuid AND request_id = $2`,
      [AGGREGATE, requestId],
    );
    expect(event.rows).toHaveLength(1);
  });

  it('T-LOG-02: without a valid caller id a UUIDv7 is generated and used the same way', async () => {
    const res = await request(server)
      .post('/t/act')
      .set('X-Request-Id', 'not-a-uuid')
      .set(...as(USER))
      .expect(201);
    const requestId = res.headers['x-request-id'] as string;
    expect(requestId).toMatch(UUID_V7);
    await settled();
    expect(logs.lines().some((l) => l['msg'] === 'acting' && l['requestId'] === requestId)).toBe(
      true,
    );
  });

  it('logs one line and two metrics per request: route pattern, status, duration; no body or query', async () => {
    await request(server)
      .post('/t/act?secret=Q-SECRET')
      .set(...as(USER))
      .expect(201);
    await request(server).get('/nowhere/S-PATH').expect(404);
    await settled();
    const requests = logs.lines().filter((l) => l['msg'] === 'request');
    expect(requests).toEqual([
      expect.objectContaining({
        method: 'POST',
        route: '/t/act',
        status: 201,
      }),
      expect.objectContaining({ method: 'GET', route: 'unmatched', status: 404 }),
    ]);
    expect(typeof requests[0]?.['ms']).toBe('number');
    expect(logs.text()).not.toContain('Q-SECRET');
    expect(logs.text()).not.toContain('S-PATH');
    expect(metrics('http.latency_ms')).toEqual([
      expect.objectContaining({ route: '/t/act', statusClass: '2xx' }),
      expect.objectContaining({ route: 'unmatched', statusClass: '4xx' }),
    ]);
    expect(metrics('http.errors')).toEqual([
      expect.objectContaining({ route: 'unmatched', statusClass: '4xx', 'http.errors': 1 }),
    ]);
  });

  it('T-ERR-01: a validation failure logs no input values', async () => {
    await request(server)
      .post('/t/things')
      .set(...as(USER))
      .send({ seats: -1, phone: 'E-9876543210' })
      .expect(400);
    await settled();
    expect(logs.text()).not.toContain('E-9876543210');
    expect(logs.lines().find((l) => l['msg'] === 'request')).toMatchObject({ status: 400 });
  });

  it('T-HLT-01: /healthz and /readyz answer 200, uncached, public, unlogged, without versions', async () => {
    const health = await request(server).get('/healthz').expect(200);
    expect(health.body).toEqual({ status: 'ok' });
    expect(health.headers['cache-control']).toBe('no-store');
    const ready = await request(server).get('/readyz').expect(200);
    expect(ready.body).toEqual({ status: 'ready' });
    expect(ready.headers['cache-control']).toBe('no-store');
    await settled();
    expect(logs.lines().filter((l) => l['msg'] === 'request')).toEqual([]);
    expect(metrics('http.latency_ms')).toEqual([]);
    expect(JSON.stringify(health.headers)).not.toMatch(/version|express|nest/i);
  });

  it('T-HLT-01: with the database stopped /healthz stays 200 and /readyz is 503 in about 2 s; 200 once it is back', async () => {
    const id = database.postgres.container.getId();
    execFileSync('docker', ['pause', id]);
    try {
      await request(server).get('/healthz').expect(200);
      const started = performance.now();
      const down = await request(server).get('/readyz').expect(503);
      expect(performance.now() - started).toBeLessThan(4_000);
      expect(down.headers['content-type']).toMatch(/application\/problem\+json/);
      const body = JSON.parse(down.text) as Record<string, unknown>;
      expect(body).toMatchObject({ code: 'SERVICE_UNAVAILABLE', status: 503 });
      expect(body).not.toHaveProperty('detail');
    } finally {
      execFileSync('docker', ['unpause', id]);
    }
    // The stalled connections were destroyed; new ones are opened on demand.
    let status = 0;
    for (let i = 0; i < 20 && status !== 200; i++) {
      status = (await request(server).get('/readyz')).status;
      if (status !== 200) await sleep(500);
    }
    expect(status).toBe(200);
  }, 60_000);
});
