// Client address behind proxies (architecture §9.4; TRUST_PROXY_HOPS): which address and host the API sees for
// 0, 1 and 2 trusted hops. supertest connects from 127.0.0.1, which plays the nearest proxy.
import 'reflect-metadata';
import { Controller, Get, type INestApplication, Module, Req } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyTrustProxy, forwardedForCount } from '../../src/platform/http/index.js';

/** The Express request fields this test reads (express types are not a dependency of the api). */
interface Request {
  readonly ip?: string;
  readonly host?: string;
}

@Controller('t')
class WhoController {
  @Get('who')
  who(@Req() req: Request): { ip: string | undefined; host: string | undefined } {
    return { ip: req.ip, host: req.host };
  }
}

@Module({ controllers: [WhoController] })
class WhoModule {}

const appWith = async (hops: number): Promise<INestApplication> => {
  const app = await NestFactory.create(WhoModule, { logger: false });
  applyTrustProxy(app, hops);
  await app.init();
  return app;
};

describe('TRUST_PROXY_HOPS (architecture §9.4)', () => {
  const apps = new Map<number, INestApplication>();
  const who = (hops: number, headers: Record<string, string> = {}) => {
    const req = request(apps.get(hops)?.getHttpServer() as Parameters<typeof request>[0]).get(
      '/t/who',
    );
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return req.expect(200).then((res) => res.body as { ip: string; host: string });
  };

  beforeAll(async () => {
    for (const hops of [0, 1, 2]) apps.set(hops, await appWith(hops));
  });
  afterAll(async () => {
    for (const app of apps.values()) await app.close();
  });

  it('0 (local default): the socket address; forwarded headers are ignored', async () => {
    const seen = await who(0, {
      'X-Forwarded-For': '198.51.100.7',
      'X-Forwarded-Host': 'evil.example',
      Host: 'api.goparcel.test',
    });
    expect(seen.ip).toMatch(/127\.0\.0\.1$/);
    expect(seen.host).toBe('api.goparcel.test');
  });

  it('1 (behind the local web proxy): the last X-Forwarded-For entry; client-set entries to its left are ignored', async () => {
    expect((await who(1, { 'X-Forwarded-For': '203.0.113.5' })).ip).toBe('203.0.113.5');
    // A client that sends its own X-Forwarded-For: the web proxy keeps it, Express takes only the trusted hop.
    expect((await who(1, { 'X-Forwarded-For': '198.51.100.7, 203.0.113.5' })).ip).toBe(
      '203.0.113.5',
    );
    expect((await who(1, { 'X-Forwarded-Host': 'app.goparcel.test' })).host).toBe(
      'app.goparcel.test',
    );
  });

  it('2 (Render: edge proxy + web proxy): the entry one further back', async () => {
    // The web proxy forwards "client"; Render's edge appends the web service's egress address.
    expect((await who(2, { 'X-Forwarded-For': '203.0.113.5, 10.0.0.9' })).ip).toBe('203.0.113.5');
    expect((await who(2, { 'X-Forwarded-For': '198.51.100.7, 203.0.113.5, 10.0.0.9' })).ip).toBe(
      '203.0.113.5',
    );
  });

  it('rejects a negative or fractional hop count; counts X-Forwarded-For entries for calibration', async () => {
    const app = await NestFactory.create(WhoModule, { logger: false });
    expect(() => {
      applyTrustProxy(app, -1);
    }).toThrow(/TRUST_PROXY_HOPS/);
    expect(() => {
      applyTrustProxy(app, 1.5);
    }).toThrow(/TRUST_PROXY_HOPS/);
    await app.close();
    expect(forwardedForCount(undefined)).toBe(0);
    expect(forwardedForCount('a, b')).toBe(2);
    expect(forwardedForCount(['a', 'b, c'])).toBe(3);
  });
});
