// Kernel HTTP behaviour: request id, problem+json, validation (Plan P1-07; platform spec §3.3–§3.4).
import 'reflect-metadata';
import type { Server } from 'node:http';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  type INestApplication,
  Module,
  Post,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createZodDto } from 'nestjs-zod';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ProblemDetails } from '@goparcel/contracts';
import { ClockModule } from '../../src/platform/clock/index.js';
import { DbUnavailableError } from '../../src/platform/db/index.js';
import { DomainError } from '../../src/platform/errors/index.js';
import { PlatformHttpModule } from '../../src/platform/http/index.js';
import { RequestContext } from '../../src/platform/request/index.js';

class CreateThing extends createZodDto(
  z.object({ name: z.string().min(2), seats: z.number().int().positive() }).strict(),
) {}

@Controller('t')
class TestController {
  @Get('context')
  context(): { requestId: string | undefined } {
    return { requestId: RequestContext.requestId() };
  }

  @Post('things')
  @HttpCode(201)
  create(@Body() body: CreateThing): { name: string } {
    return { name: body.name };
  }

  @Get('paused')
  paused(): never {
    throw new DomainError('SERVICE_PAUSED', { switch: 'bookings', status: 999 });
  }

  @Get('boom')
  boom(): never {
    throw new Error('secret detail: password=hunter2');
  }

  @Get('busy')
  busy(): never {
    throw new DbUnavailableError('statement timeout', '57014');
  }
}

@Module({ imports: [ClockModule, PlatformHttpModule], controllers: [TestController] })
class TestAppModule {}

/** Parsed problem+json body. */
const problem = (text: string): ProblemDetails & { errors?: unknown } =>
  JSON.parse(text) as ProblemDetails;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('kernel http (P1-07)', () => {
  let app: INestApplication;
  let server: Server;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [TestAppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app.close();
  });

  it('generates a UUIDv7 request id and exposes it to the request context', async () => {
    const res = await request(server).get('/t/context').expect(200);
    const id = res.headers['x-request-id'];
    expect(id).toMatch(UUID);
    expect(res.body).toEqual({ requestId: id });
  });

  it('keeps a valid incoming request id and replaces an invalid one', async () => {
    const incoming = '0193b3a2-7c4e-7a10-8b2c-1234567890ab';
    const kept = await request(server)
      .get('/t/context')
      .set('X-Request-Id', incoming.toUpperCase());
    expect(kept.headers['x-request-id']).toBe(incoming);

    const replaced = await request(server).get('/t/context').set('X-Request-Id', 'not-a-uuid');
    expect(replaced.headers['x-request-id']).toMatch(UUID);
  });

  it('gives parallel requests distinct ids', async () => {
    const ids = await Promise.all(
      Array.from(
        { length: 20 },
        async () => (await request(server).get('/t/context')).headers['x-request-id'] as string,
      ),
    );
    expect(new Set(ids).size).toBe(20);
  });

  it('answers an unknown route with problem+json NOT_FOUND and the request id', async () => {
    const res = await request(server).get('/nowhere').expect(404);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(problem(res.text)).toEqual({
      type: 'urn:goparcel:problem:NOT_FOUND',
      title: 'Not found',
      status: 404,
      code: 'NOT_FOUND',
      requestId: res.headers['x-request-id'],
    });
  });

  it('T-ERR-01: rejects invalid input with VALIDATION_FAILED, listing paths and rules but never the input', async () => {
    const res = await request(server)
      .post('/t/things')
      .send({ name: 'Sx-SECRET-VALUE', seats: -3, extra: 'Sx-OTHER' })
      .expect(400);
    const body = problem(res.text);
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.errors).toEqual(
      expect.arrayContaining([
        { path: 'seats', code: 'too_small' },
        { path: '', code: 'unrecognized_keys' },
      ]),
    );
    expect(res.text).not.toContain('SECRET');
    expect(res.text).not.toContain('Sx-OTHER');
  });

  it('accepts valid input', async () => {
    await request(server)
      .post('/t/things')
      .send({ name: 'ok', seats: 2 })
      .expect(201, { name: 'ok' });
  });

  it('answers malformed JSON with VALIDATION_FAILED', async () => {
    const res = await request(server)
      .post('/t/things')
      .set('Content-Type', 'application/json')
      .send('{"name":')
      .expect(400);
    expect(problem(res.text).code).toBe('VALIDATION_FAILED');
  });

  it('maps a DomainError to its code and status; extras cannot override standard members', async () => {
    const res = await request(server).get('/t/paused').expect(409);
    expect(problem(res.text)).toMatchObject({
      code: 'SERVICE_PAUSED',
      status: 409,
      switch: 'bookings',
      requestId: res.headers['x-request-id'],
    });
  });

  it('hides unexpected errors behind INTERNAL_ERROR', async () => {
    const res = await request(server).get('/t/boom').expect(500);
    expect(problem(res.text).code).toBe('INTERNAL_ERROR');
    expect(res.text).not.toContain('hunter2');
    expect(res.text).not.toContain('secret');
  });

  it('maps database unavailability to SERVICE_UNAVAILABLE', async () => {
    const res = await request(server).get('/t/busy').expect(503);
    expect(problem(res.text).code).toBe('SERVICE_UNAVAILABLE');
  });
});
