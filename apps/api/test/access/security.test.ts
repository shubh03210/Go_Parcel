// Phase 2 security sweeps (Plan P2-12; access spec §5.4, §11, §17: T-SEC-01 and T-SEC-02, API parts). The
// routes are read from the running app (every controller method and its access rule, platform spec §7.4), so a
// route added later is covered without editing this file:
// - T-SEC-01 CSRF: every mutation that is not public, sent with valid user and staff refresh cookies and no
//   access token → 401, and no session moves; the public mutations are exactly the ones access spec §11 lists.
// - T-SEC-02 host isolation: a staff access token on every user route → 401; a user access token on every staff
//   route → 401; the user refresh cookie is host-only (no Domain) and scoped to the refresh path.
// The web parts of T-SEC-02 (the app host does not proxy /api/v1/admin/*, the admin host serves only console
// routes, cookies in the browser) are in apps/web/e2e/auth.spec.ts and admin.spec.ts.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { LEGAL_DOCUMENTS } from '@goparcel/contracts';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyConfig } from '../../scripts/config-apply.mts';
import { Sessions } from '../../src/modules/access/application/sessions.js';
import { Tokens } from '../../src/modules/access/application/tokens.js';
import { ACCESS_RULE, type AccessRule } from '../../src/platform/authz/access.decorators.js';
import { TestClock } from '../../src/platform/clock/index.js';
import { Crypto } from '../../src/platform/crypto/index.js';
import { captureLogs } from '../support/capture-logs';
import { startMigratedDatabase, type MigratedDatabase } from '../support/database';
import { FakeMessagingAdapter } from '../support/fake-messaging';
import { startMessagingApp } from '../support/messaging-app';

const CONSENT = {
  terms: LEGAL_DOCUMENTS.TERMS.current,
  privacy: LEGAL_DOCUMENTS.PRIVACY.current,
};

/** The public mutations of access spec §11 (OP-1) plus the WhatsApp webhook (platform spec §14.8) and the payment
 * webhook (money spec §5.5, P5-03). */
const PUBLIC_MUTATIONS = [
  'POST /api/v1/admin/auth/otp',
  'POST /api/v1/admin/auth/refresh',
  'POST /api/v1/admin/auth/totp-enrolment',
  'POST /api/v1/admin/auth/verify',
  'POST /api/v1/auth/otp',
  'POST /api/v1/auth/otp/verify',
  'POST /api/v1/auth/phone-change',
  'POST /api/v1/auth/recovery/selfie',
  'POST /api/v1/auth/recovery/selfie/stub-result',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/webhooks/:provider',
  'POST /api/v1/webhooks/whatsapp',
];

interface Route {
  readonly method: string;
  readonly path: string;
  readonly rule: AccessRule | undefined;
}

const MUTATIONS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Every HTTP route of the app with its access rule (handler first, then controller, as the authz guard reads it). */
function routesOf(app: INestApplication): Route[] {
  const reflector = app.get(Reflector);
  const routes: Route[] = [];
  for (const mod of app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const instance = wrapper.instance as object | undefined;
      const cls = wrapper.metatype as (new (...args: never[]) => unknown) | undefined;
      if (instance === undefined || cls === undefined) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, cls) ?? '');
      const proto = Object.getPrototypeOf(instance) as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        const verb = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (sub === undefined || verb === undefined) continue;
        const rule = reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_RULE, [
          handler as () => unknown,
          cls,
        ]);
        for (const p of ([] as string[]).concat(sub)) {
          const path = `/${[base, p].filter((s) => s !== '' && s !== '/').join('/')}`
            .replace(/\/+/g, '/')
            .replace(/\/$/, '');
          routes.push({ method: RequestMethod[verb], path, rule });
        }
      }
    }
  }
  return routes.sort((a, b) => `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`));
}

const label = (r: Route): string => `${r.method} ${r.path}`;
/** Path parameters become random ids: the actor check runs before any lookup or validation. */
const concrete = (path: string): string => path.replace(/:[A-Za-z]+/g, () => randomUUID());

describe('phase 2 security sweeps (P2-12)', () => {
  let database: MigratedDatabase;
  let owner: pg.Client;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let routes: Route[];
  const adapter = new FakeMessagingAdapter();
  const clock = new TestClock('2026-12-13T06:00:00.000Z');
  const logs = captureLogs();

  let user: { userId: string; accessToken: string; cookie: string; setCookie: string };
  let staff: { staffId: string; accessToken: string; cookie: string };

  const send = (r: Route, headers: Record<string, string>): request.Test => {
    const verb = r.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
    const req = request(server)[verb](concrete(r.path));
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    if (MUTATIONS.has(r.method)) req.set('Idempotency-Key', randomUUID());
    return MUTATIONS.has(r.method) ? req.send({}) : req;
  };

  const sessionRows = async () =>
    (
      await owner.query<{ id: string; rotated_at: Date | null; revoked_at: Date | null }>(
        `SELECT id, rotated_at, revoked_at FROM app.idn_session ORDER BY id`,
      )
    ).rows;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    owner = await database.connect('owner');
    await applyConfig(database.urls.owner, { now: clock.now() });
    app = await startMessagingApp({
      databaseUrl: database.urls.api,
      messaging: { adapter, allowList: [] },
      clock,
      logs,
      metricLines: [],
    });
    server = app.getHttpServer() as Parameters<typeof request>[0];
    routes = routesOf(app);

    // A user signed in through the real OTP flow (cookie as the browser gets it).
    const phone = '+919612345678';
    const otp = await request(server)
      .post('/api/v1/auth/otp')
      .send({ phone, purpose: 'LOGIN', language: 'en' })
      .expect(200);
    const signed = await request(server)
      .post('/api/v1/auth/otp/verify')
      .send({
        challengeId: (otp.body as { challengeId: string }).challengeId,
        code: adapter.last()?.code,
        phone,
        consent: CONSENT,
      })
      .expect(200);
    const setCookie = ([] as string[])
      .concat((signed.headers['set-cookie'] as string[] | string | undefined) ?? [])
      .find((c) => c.startsWith('gp_rt='));
    if (setCookie === undefined) throw new Error('no refresh cookie');
    const accessToken = (signed.body as { accessToken: string }).accessToken;
    user = {
      userId: (
        JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
          sub: string;
        }
      ).sub,
      accessToken,
      cookie: setCookie.slice(0, setCookie.indexOf(';')),
      setCookie,
    };

    // A staff member with every role and an open staff session (P2-05 signs in with OTP + TOTP; the sweep
    // needs only the session and its tokens).
    const staffId = randomUUID();
    const crypto = app.get(Crypto);
    await owner.query(
      `INSERT INTO app.idn_staff_user (id, updated_at, name, phone_enc, phone_hmac)
       VALUES ($1, $2, 'Staff Tester', $3, $4)`,
      [staffId, clock.now(), Buffer.from('x'), crypto.blindIndex('PHONE', '+919612340000')],
    );
    for (const role of ['SUPPORT', 'OPS', 'FINANCE', 'SENIOR_ADMIN']) {
      await owner.query(
        `INSERT INTO app.idn_staff_role_grant (id, updated_at, staff_user_id, role, granted_at)
         VALUES ($1, $2, $3, $4, $2)`,
        [randomUUID(), clock.now(), staffId, role],
      );
    }
    const open = await app
      .get(Sessions)
      .create({ type: 'STAFF', id: staffId }, { ip: '203.0.113.9' });
    const staffToken = (
      await app.get(Tokens).signAccess({
        typ: 'staff',
        sub: staffId,
        sid: open.sessionId,
        roles: open.roles ?? [],
      })
    ).token;
    staff = { staffId, accessToken: staffToken, cookie: `gp_srt=${open.refreshToken}` };
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await owner.end();
    await database.stop();
  });

  beforeEach(async () => {
    await owner.query(`DELETE FROM app.plt_rate_limit_bucket`);
  });

  it('finds the routes of every module with their access rules', () => {
    const names = routes.map(label);
    for (const known of [
      'PATCH /api/v1/me',
      'POST /api/v1/auth/logout',
      'POST /api/v1/kyc/sessions',
      'POST /api/v1/admin/auth/logout',
      'POST /api/v1/admin/staff',
      'POST /api/v1/admin/approvals/:id/approve',
      'GET /api/v1/admin/me',
      // P3-10a: the staff queues (T-SEC-02 extended: both sweeps below cover them).
      'GET /api/v1/admin/review-items',
      'POST /api/v1/admin/review-items/:id/route-distance/override',
      'GET /api/v1/admin/tickets/:proofId',
      'POST /api/v1/admin/tickets/:proofId/approve',
      'POST /api/v1/admin/kyc/reviews/:id/request-resubmission',
      'POST /api/v1/admin/vehicle-documents/:id/reject',
    ]) {
      expect(names).toContain(known);
    }
    // platform spec §7.4: every route declares exactly one rule.
    expect(routes.filter((r) => r.rule === undefined).map(label)).toEqual([]);
  });

  it('T-SEC-01: the public mutations are exactly those of access spec §11 and the webhook', () => {
    expect(
      routes.filter((r) => MUTATIONS.has(r.method) && r.rule?.kind === 'PUBLIC').map(label),
    ).toEqual(PUBLIC_MUTATIONS);
  });

  it('T-SEC-01: every other user and staff mutation with cookies only (no access token) → 401; no session moves', async () => {
    const before = await sessionRows();
    const mutations = routes.filter((r) => MUTATIONS.has(r.method) && r.rule?.kind !== 'PUBLIC');
    expect(mutations.length).toBeGreaterThanOrEqual(10);
    const statuses: Record<string, number> = {};
    for (const r of mutations) {
      // A same-site page: valid refresh cookies of both kinds, a matching Origin, a fresh Idempotency-Key.
      const res = await send(r, {
        Cookie: `${user.cookie}; ${staff.cookie}; gp_did=${'a'.repeat(32)}`,
        Host: 'app.goparcel.test',
        Origin: 'https://app.goparcel.test',
      });
      statuses[label(r)] = res.status;
    }
    // Recipient routes (P6-07, arch §9.3): the path token is the credential; an unknown token is the generic 404.
    const expected = (r: (typeof mutations)[number]): number =>
      r.rule?.kind === 'ACTOR' && r.rule.type === 'RECIPIENT' ? 404 : 401;
    expect(statuses).toEqual(Object.fromEntries(mutations.map((r) => [label(r), expected(r)])));
    expect(await sessionRows()).toEqual(before);
  });

  it('T-SEC-02: a staff access token on every user route → 401; a user access token on every staff route → 401', async () => {
    const userRoutes = routes.filter((r) => r.rule?.kind === 'ACTOR' && r.rule.type === 'USER');
    const staffRoutes = routes.filter(
      (r) => r.rule?.kind === 'STAFF' || r.rule?.kind === 'STAFF_SESSION',
    );
    expect(userRoutes.length).toBeGreaterThan(0);
    expect(staffRoutes.length).toBeGreaterThan(0);

    const statuses: Record<string, number> = {};
    for (const r of userRoutes) {
      statuses[`staff token → ${label(r)}`] = (
        await send(r, { Authorization: `Bearer ${staff.accessToken}` })
      ).status;
    }
    for (const r of staffRoutes) {
      statuses[`user token → ${label(r)}`] = (
        await send(r, { Authorization: `Bearer ${user.accessToken}` })
      ).status;
    }
    expect(statuses).toEqual(Object.fromEntries(Object.keys(statuses).map((k) => [k, 401])));

    // Each token still works on its own surface.
    await request(server)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);
    await request(server)
      .get('/api/v1/admin/me')
      .set('Authorization', `Bearer ${staff.accessToken}`)
      .expect(200);
  });

  it('T-SEC-02: the user refresh cookie is host-only, path-scoped, HttpOnly, Secure and SameSite=Strict', () => {
    expect(user.setCookie).not.toMatch(/;\s*Domain=/i);
    expect(user.setCookie).toMatch(/;\s*Path=\/api\/v1\/auth\/refresh(;|$)/);
    expect(user.setCookie).toMatch(/;\s*HttpOnly(;|$)/);
    expect(user.setCookie).toMatch(/;\s*Secure(;|$)/);
    expect(user.setCookie).toMatch(/;\s*SameSite=Strict(;|$)/);
    expect(user.userId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
