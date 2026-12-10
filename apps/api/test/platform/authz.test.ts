// Kernel authz and the generic write limit over HTTP (Plan P1-14; platform spec §7.4–§7.5; tests T-AUTHZ-01
// and the HTTP half of T-RL-01). Runs as api_rw on a migrated database; the actor comes from a test header.
import 'reflect-metadata';
import type { Server } from 'node:http';
import { Controller, Get, HttpCode, type INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Actor, WRITE_RATE_LIMIT } from '@goparcel/contracts';
import { AuditModule } from '../../src/platform/audit/index.js';
import { AuthzModule, Public, Recipient, Staff, User } from '../../src/platform/authz/index.js';
import { Clock, ClockModule, TestClock } from '../../src/platform/clock/index.js';
import { DbModule } from '../../src/platform/db/index.js';
import { PlatformHttpModule } from '../../src/platform/http/index.js';
import { RateLimitModule } from '../../src/platform/rate-limit/index.js';
import { RequestContext } from '../../src/platform/request/index.js';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { actorHeader, TEST_ACTOR_HEADER, TestActorResolver } from '../support/test-actor-resolver';

@Controller('t')
class TestController {
  @Get('open')
  @Public()
  open(): { ok: true } {
    return { ok: true };
  }

  @Get('me')
  @User()
  me(): { actor: Actor | undefined } {
    return { actor: RequestContext.actor() };
  }

  @Post('write')
  @User()
  @HttpCode(200)
  write(): { ok: true } {
    return { ok: true };
  }

  @Get('delivery')
  @Recipient()
  delivery(): { ok: true } {
    return { ok: true };
  }

  @Post('pause')
  @Staff('SWITCH_PAUSE')
  @HttpCode(200)
  pause(): { ok: true } {
    return { ok: true };
  }

  @Get('forgotten')
  forgotten(): { leaked: true } {
    return { leaked: true };
  }
}

const USER: Actor = { type: 'USER', id: '0193b0a0-0000-7000-8000-000000000001' };
const OTHER_USER: Actor = { type: 'USER', id: '0193b0a0-0000-7000-8000-000000000002' };
const OPS: Actor = { type: 'STAFF', id: '0193b0a0-0000-7000-8000-0000000000a1', roles: ['OPS'] };
const SENIOR: Actor = {
  type: 'STAFF',
  id: '0193b0a0-0000-7000-8000-0000000000a2',
  roles: ['SENIOR_ADMIN'],
};

describe('kernel authz (P1-14)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Server;
  const clock = new TestClock('2026-12-10T06:00:00.000Z');

  const actorAs = (actor: Actor): [string, string] => [TEST_ACTOR_HEADER, actorHeader(actor)];
  const denials = async (actorId: string) =>
    (
      await owner.query<{ note: string; actor_type: string; request_id: string; after: unknown }>(
        `SELECT note, actor_type, request_id, after FROM app.plt_audit_log
          WHERE action = 'AUTHZ_DENIED' AND actor_id = $1::uuid`,
        [actorId],
      )
    ).rows;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    const mod = await Test.createTestingModule({
      imports: [
        ClockModule,
        PlatformHttpModule,
        DbModule.forRoot({ url: database.urls.api, poolMax: 4 }),
        AuditModule,
        RateLimitModule,
        AuthzModule.forRoot({ resolver: new TestActorResolver() }),
      ],
      controllers: [TestController],
    })
      .overrideProvider(Clock)
      .useValue(clock)
      .compile();
    app = mod.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await owner.query('TRUNCATE app.plt_rate_limit_bucket');
  });

  it('@Public() answers without an actor', async () => {
    await request(server).get('/t/open').expect(200, { ok: true });
  });

  it('no actor → 401 UNAUTHENTICATED; the actor reaches the request context', async () => {
    const res = await request(server).get('/t/me').expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
    const ok = await request(server)
      .get('/t/me')
      .set(...actorAs(USER))
      .expect(200);
    expect(ok.body).toEqual({ actor: USER });
  });

  it('the wrong actor type → 403 FORBIDDEN', async () => {
    await request(server)
      .get('/t/me')
      .set(...actorAs(SENIOR))
      .expect(403);
    await request(server)
      .get('/t/delivery')
      .set(...actorAs(USER))
      .expect(403);
  });

  it('a route without an access decorator is refused, even with an actor', async () => {
    const res = await request(server)
      .get('/t/forgotten')
      .set(...actorAs(SENIOR))
      .expect(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('T-AUTHZ-01: staff without the role → 403 FORBIDDEN and one AUTHZ_DENIED audit row', async () => {
    const res = await request(server)
      .post('/t/pause')
      .set(...actorAs(OPS))
      .expect(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
    const rows = await denials(OPS.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      note: 'SWITCH_PAUSE',
      actor_type: 'STAFF',
      request_id: res.headers['x-request-id'],
      after: { command: 'SWITCH_PAUSE', roles: ['OPS'] },
    });

    // The permitted role runs it, and nothing is recorded as denied.
    await request(server)
      .post('/t/pause')
      .set(...actorAs(SENIOR))
      .expect(200);
    expect(await denials(SENIOR.id)).toHaveLength(0);

    // A non-staff actor on a staff command is refused and recorded too.
    await request(server)
      .post('/t/pause')
      .set(...actorAs(USER))
      .expect(403);
    expect(await denials(USER.id)).toHaveLength(1);
  });

  it('T-RL-01 (HTTP): the generic write limit answers 429 with Retry-After, per actor', async () => {
    for (let i = 0; i < WRITE_RATE_LIMIT.capacity; i++) {
      await request(server)
        .post('/t/write')
        .set(...actorAs(USER))
        .expect(200);
    }
    const refused = await request(server)
      .post('/t/write')
      .set(...actorAs(USER))
      .expect(429);
    expect(refused.headers['retry-after']).toBe('1');
    expect(refused.body).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 1 });

    // Reads are not limited; another actor has its own bucket; time refills.
    await request(server)
      .get('/t/me')
      .set(...actorAs(USER))
      .expect(200);
    await request(server)
      .post('/t/write')
      .set(...actorAs(OTHER_USER))
      .expect(200);
    clock.advance(1_000);
    await request(server)
      .post('/t/write')
      .set(...actorAs(USER))
      .expect(200);
  });
});
