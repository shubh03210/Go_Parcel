// P0-09a: Nest 12 + nestjs-zod validation through HTTP (vitest transforms decorators with oxc).
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/http/app.module.js';

describe('Nest 12 + nestjs-zod', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    await app.init();
  });
  afterAll(async () => { await app.close(); });

  it('constructor injection works (decorator metadata emitted)', async () => {
    await request(app.getHttpServer()).get('/health').expect(200, { ok: true, node: process.version });
  });

  it('valid body → 201 and the parsed DTO', async () => {
    const tripId = '0190a0a0-0000-7000-8000-000000000001';
    const res = await request(app.getHttpServer()).post('/bookings').send({ tripId, seats: 2, extra: 'stripped' }).expect(201);
    expect(res.body).toEqual({ status: 'PENDING', tripId, seats: 2 });
  });

  it('invalid body → 400 with Zod issues', async () => {
    const res = await request(app.getHttpServer()).post('/bookings').send({ tripId: 'nope', seats: 9 }).expect(400);
    expect(JSON.stringify(res.body)).toMatch(/tripId/);
    expect(JSON.stringify(res.body)).toMatch(/seats/);
  });
});
