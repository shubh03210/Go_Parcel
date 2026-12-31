// Kernel `idempotency` (Plan P1-08; architecture §7.4; platform spec §4, tests T-IDEM-01 … T-IDEM-06).
// Runs the real HTTP pipeline as api_rw on a migrated Testcontainers database.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Global,
  HttpCode,
  type INestApplication,
  Injectable,
  Module,
  Param,
  Post,
  Body,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { createZodDto } from 'nestjs-zod';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppModule } from '../../src/app.module.js';
import { Clock, TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { Db, DbModule, defineSql, type LockOrder } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { PlatformHttpModule } from '../../src/platform/http/index.js';
import {
  Idempotency,
  IdempotencyExempt,
  IdempotencyModule,
  idempotencyExemptions,
} from '../../src/platform/idempotency/index.js';
import { RequestContext } from '../../src/platform/request/index.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeCrypto } from '../support/fake-crypto';

const TEST_LOCK_ORDER: LockOrder = {
  t_counter: { rank: 1, key: 'id', orderBy: 'id' },
  t_attempts: { rank: 2, key: 'id', orderBy: 'id' },
};

const bump = defineSql<[string, number], { n: number }>(
  'UPDATE app.t_counter SET n = n + $2 WHERE id = $1::uuid RETURNING n',
);
const readCounter = defineSql<[string], { n: number }>(
  'SELECT n FROM app.t_counter WHERE id = $1::uuid',
);
const countAttempt = defineSql<[string]>(
  'UPDATE app.t_attempts SET attempts = attempts + 1 WHERE id = $1::uuid',
);

class BumpBody extends createZodDto(
  z.object({ by: z.number().int(), note: z.string().optional() }),
) {}

const crashedOnce = new Set<string>();

@Controller('t')
class TestController {
  constructor(private readonly db: Db) {}

  @Post('bump/:id')
  async bump(
    @Param('id') id: string,
    @Body() body: BumpBody,
  ): Promise<{ n: number; marker: string }> {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const [row] = await this.db.query(bump, id, body.by);
    return { n: row?.n ?? -1, marker: 'PLAINTEXT-MARKER' };
  }

  @Post('refuse/:id')
  async refuse(@Param('id') id: string): Promise<never> {
    await this.db.query(bump, id, 1);
    throw new DomainError('FORBIDDEN');
  }

  @Post('crash-once/:id')
  async crashOnce(@Param('id') id: string): Promise<{ n: number }> {
    const [row] = await this.db.query(bump, id, 1);
    if (!crashedOnce.has(id)) {
      crashedOnce.add(id);
      throw new Error('infrastructure failure');
    }
    return { n: row?.n ?? -1 };
  }

  /** A wrong guess: the business write is undone, the attempt counter survives (schema §1.3a). */
  @Post('guess/:id')
  async guess(@Param('id') id: string): Promise<never> {
    await this.db.lockSet([
      { table: 't_counter', keys: [id] },
      { table: 't_attempts', keys: [id] },
    ]);
    await this.db.query(bump, id, 100);
    Idempotency.afterRollback(async () => {
      await this.db.lockSet([{ table: 't_attempts', keys: [id] }]);
      await this.db.execute(countAttempt, id);
    });
    throw new DomainError('FORBIDDEN');
  }

  @Post('empty/:id')
  @HttpCode(204)
  async empty(@Param('id') id: string): Promise<void> {
    await this.db.query(bump, id, 1);
  }

  @Post('webhook')
  @IdempotencyExempt('test: provider webhook, deduplicated by provider event id')
  webhook(): { ok: true } {
    return { ok: true };
  }

  @Get('counter/:id')
  async counter(@Param('id') id: string): Promise<{ n: number }> {
    const [row] = await this.db.query(readCounter, id);
    return { n: row?.n ?? -1 };
  }
}

/** Stands in for `authz` (P1-14): the actor comes from a test header. */
@Injectable()
class TestActorGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>();
    const user = req.headers['x-test-user'];
    if (typeof user === 'string') RequestContext.setActor({ type: 'USER', id: user });
    return true;
  }
}

const clock = new TestClock('2026-12-10T08:00:00.000Z');

@Global()
@Module({
  providers: [
    { provide: Clock, useValue: clock },
    { provide: Crypto, useClass: FakeCrypto },
  ],
  exports: [Clock, Crypto],
})
class TestKernelModule {}

describe('kernel idempotency (P1-08)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Server;
  const user = randomUUID();

  const newCounter = async (): Promise<string> => {
    const id = randomUUID();
    await owner.query('INSERT INTO app.t_counter (id, n) VALUES ($1, 0)', [id]);
    await owner.query('INSERT INTO app.t_attempts (id, attempts) VALUES ($1, 0)', [id]);
    return id;
  };
  const counterOf = async (id: string): Promise<number> =>
    (await owner.query<{ n: number }>('SELECT n FROM app.t_counter WHERE id = $1', [id])).rows[0]
      ?.n ?? -1;
  const records = async (key: string) =>
    (
      await owner.query<{ status: string; response_status: number; response_body_enc: Buffer }>(
        'SELECT status, response_status, response_body_enc FROM app.plt_idempotency_record WHERE key = $1',
        [key],
      )
    ).rows;
  const post = (path: string, key?: string, as: string = user) => {
    const req = request(server).post(path).set('X-Test-User', as);
    return key === undefined ? req : req.set('Idempotency-Key', key);
  };

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await owner.query(`
      CREATE TABLE app.t_counter (id uuid PRIMARY KEY, n int NOT NULL);
      CREATE TABLE app.t_attempts (id uuid PRIMARY KEY, attempts int NOT NULL);
      GRANT SELECT, INSERT, UPDATE ON app.t_counter, app.t_attempts TO api_rw;
    `);

    @Module({
      imports: [
        TestKernelModule,
        DbModule.forRoot({ url: database.urls.api, poolMax: 25, lockOrder: TEST_LOCK_ORDER }),
        PlatformHttpModule,
        IdempotencyModule,
      ],
      controllers: [TestController],
      providers: [{ provide: APP_GUARD, useClass: TestActorGuard }],
    })
    class TestAppModule {}

    const mod = await Test.createTestingModule({ imports: [TestAppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  it('T-IDEM-01: 20 parallel requests with one key run once; 19 identical replays', async () => {
    const id = await newCounter();
    const key = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => post(`/t/bump/${id}`, key).send({ by: 5 })),
    );
    expect(responses.map((r) => r.status)).toEqual(Array.from({ length: 20 }, () => 201));
    expect(new Set(responses.map((r) => r.text)).size).toBe(1);
    expect(responses.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(19);
    expect(await counterOf(id)).toBe(5);
  });

  it('T-IDEM-02: the same key with a different request → 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const id = await newCounter();
    const key = randomUUID();
    await post(`/t/bump/${id}`, key).send({ by: 1 }).expect(201);
    const res = await post(`/t/bump/${id}`, key).send({ by: 2 }).expect(409);
    expect((JSON.parse(res.text) as { code: string }).code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await counterOf(id)).toBe(1);
  });

  it('hashes canonical JSON: the same body with keys in another order replays', async () => {
    const id = await newCounter();
    const key = randomUUID();
    const first = await post(`/t/bump/${id}`, key)
      .set('Content-Type', 'application/json')
      .send('{"by":3,"note":"x"}')
      .expect(201);
    const again = await post(`/t/bump/${id}`, key)
      .set('Content-Type', 'application/json')
      .send('{ "note": "x", "by": 3 }')
      .expect(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.text).toBe(first.text);
    expect(await counterOf(id)).toBe(3);
  });

  it('T-IDEM-03: a 4xx is stored and replayed; its business writes are rolled back', async () => {
    const id = await newCounter();
    const key = randomUUID();
    const first = await post(`/t/refuse/${id}`, key).expect(403);
    expect(first.headers['content-type']).toMatch(/^application\/problem\+json/);
    const again = await post(`/t/refuse/${id}`, key).expect(403);
    expect(again.text).toBe(first.text);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await counterOf(id)).toBe(0);
    expect((await records(key)).map((r) => [r.status, r.response_status])).toEqual([
      ['COMPLETED', 403],
    ]);
  });

  it('T-IDEM-04: a 5xx stores nothing, and a retry with the same key runs again', async () => {
    const id = await newCounter();
    const key = randomUUID();
    const crash = await post(`/t/crash-once/${id}`, key).expect(500);
    expect((JSON.parse(crash.text) as { code: string }).code).toBe('INTERNAL_ERROR');
    expect(await records(key)).toEqual([]);
    expect(await counterOf(id)).toBe(0);

    const retry = await post(`/t/crash-once/${id}`, key).expect(201);
    expect(retry.headers['idempotent-replayed']).toBeUndefined();
    expect(await counterOf(id)).toBe(1);
  });

  it('T-IDEM-05: an after-rollback hook write survives the 4xx; the replay does not repeat it', async () => {
    const id = await newCounter();
    const attempts = async () =>
      (
        await owner.query<{ a: number }>('SELECT attempts AS a FROM app.t_attempts WHERE id = $1', [
          id,
        ])
      ).rows[0]?.a;
    const key = randomUUID();
    await post(`/t/guess/${id}`, key).expect(403);
    expect(await counterOf(id)).toBe(0);
    expect(await attempts()).toBe(1);

    await post(`/t/guess/${id}`, key).expect(403);
    expect(await attempts()).toBe(1);

    await post(`/t/guess/${id}`, randomUUID()).expect(403);
    expect(await attempts()).toBe(2);
  });

  it('T-IDEM-06: the stored response is ciphertext bound to the actor and key', async () => {
    const id = await newCounter();
    const key = randomUUID();
    const res = await post(`/t/bump/${id}`, key).send({ by: 1 }).expect(201);
    const [record] = await records(key);
    expect(record).toBeDefined();
    const sealed = record?.response_body_enc ?? Buffer.alloc(0);
    expect(sealed.toString('latin1')).not.toContain('PLAINTEXT-MARKER');

    const crypto = new FakeCrypto();
    const context = `plt_idempotency_record.response_body_enc:USER:${user}:${key}`;
    expect((await crypto.decrypt(sealed, context)).toString('utf8')).toBe(res.text);
    await expect(crypto.decrypt(sealed, `${context}x`)).rejects.toThrow();
  });

  it('requires a UUID Idempotency-Key on every mutation', async () => {
    const id = await newCounter();
    const missing = await post(`/t/bump/${id}`).send({ by: 1 }).expect(400);
    expect((JSON.parse(missing.text) as { code: string }).code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    await post(`/t/bump/${id}`, 'not-a-uuid').send({ by: 1 }).expect(400);
    expect(await counterOf(id)).toBe(0);
  });

  it('requires an actor (401 UNAUTHENTICATED without one)', async () => {
    const id = await newCounter();
    const res = await request(server)
      .post(`/t/bump/${id}`)
      .set('Idempotency-Key', randomUUID())
      .send({ by: 1 })
      .expect(401);
    expect((JSON.parse(res.text) as { code: string }).code).toBe('UNAUTHENTICATED');
  });

  it('scopes keys per actor', async () => {
    const id = await newCounter();
    const key = randomUUID();
    await post(`/t/bump/${id}`, key).send({ by: 1 }).expect(201);
    const other = await post(`/t/bump/${id}`, key, randomUUID()).send({ by: 1 }).expect(201);
    expect(other.headers['idempotent-replayed']).toBeUndefined();
    expect(await counterOf(id)).toBe(2);
  });

  it('treats a record older than 24 h as absent', async () => {
    const id = await newCounter();
    const key = randomUUID();
    await post(`/t/bump/${id}`, key).send({ by: 1 }).expect(201);
    clock.advance(24 * 60 * 60 * 1000);
    const later = await post(`/t/bump/${id}`, key).send({ by: 7 }).expect(201);
    expect(later.headers['idempotent-replayed']).toBeUndefined();
    expect(await counterOf(id)).toBe(8);
  });

  it('replays an empty 204 as an empty 204', async () => {
    const id = await newCounter();
    const key = randomUUID();
    await post(`/t/empty/${id}`, key).expect(204);
    const again = await post(`/t/empty/${id}`, key).expect(204);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.text).toBe('');
    expect(await counterOf(id)).toBe(1);
  });

  it('leaves reads alone and lets an exempt route run without a key', async () => {
    const id = await newCounter();
    await request(server).get(`/t/counter/${id}`).expect(200, { n: 0 });
    await request(server).post('/t/webhook').expect(201, { ok: true });
  });

  it('lists every exemption, so each new one shows up in review', () => {
    // AppModule is imported by this file, so its controllers' exemptions are registered too.
    expect(AppModule).toBeDefined();
    expect(idempotencyExemptions()).toEqual([
      // Platform spec §14.8 (P2-02); registered when AppModule is imported.
      {
        route: 'WhatsAppWebhookController.receive',
        reason: 'provider webhook (deduplicated by the forward-only status update)',
      },
      // P5-10: the payout-account selfie stub panel (money spec §14); the KYC stub controller is imported first.
      {
        route: 'KycStubController.rematch',
        reason: 'Stage A stub: choosing the same outcome again changes nothing (access spec §8.1)',
      },
      // Access spec §11.1 (P2-03, OP-1); registered when AppModule is imported.
      {
        route: 'OtpController.request',
        reason: 'constant response; a repeat supersedes the open challenge (access spec §11.1)',
      },
      // Access spec §11.1 (P2-04).
      {
        route: 'SessionController.verify',
        reason: 'the atomic consume of the challenge is the guard (access spec §11.1)',
      },
      {
        route: 'SessionController.refresh',
        reason: 'the refresh-token rotation is the guard (access spec §11.1)',
      },
      // Access spec §11.1 (P2-08).
      {
        route: 'RecoveryController.phoneChange',
        reason: 'constant response; a repeat supersedes the open challenge (access spec §11.1)',
      },
      {
        route: 'RecoveryController.selfie',
        reason: 'one SUBMIT per step token (access spec §11.1)',
      },
      {
        route: 'SelfieStubController.result',
        reason: 'Stage A stub: choosing the same outcome again changes nothing (access spec §8.1)',
      },
      // Access spec §11.2 (P2-05).
      {
        route: 'StaffAuthController.requestOtp',
        reason: 'constant response; a repeat supersedes the open challenge (access spec §11.2)',
      },
      {
        route: 'StaffAuthController.verify',
        reason: 'the atomic consume of the challenge is the guard (access spec §11.2)',
      },
      {
        route: 'StaffAuthController.enrol',
        reason: 'one enrolment per step token; the TOTP step guard (access spec §11.2)',
      },
      {
        route: 'StaffAuthController.refresh',
        reason: 'the refresh-token rotation is the guard (access spec §11.2)',
      },
      // Money spec §5.5 (P5-03).
      {
        route: 'PaymentWebhookController.receive',
        reason: 'provider webhook, deduplicated by (provider, event_id)',
      },
      {
        route: 'TestController.webhook',
        reason: 'test: provider webhook, deduplicated by provider event id',
      },
    ]);
  });
});
