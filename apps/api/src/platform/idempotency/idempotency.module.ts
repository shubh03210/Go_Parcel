import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Idempotency } from './idempotency.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';

/**
 * Idempotency for every API mutation (architecture §7.4). Needs the global `Db`, `Clock` and `Crypto`
 * providers; the HTTP app imports it once `crypto` exists (P1-13).
 */
@Module({
  providers: [Idempotency, { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor }],
  exports: [Idempotency],
})
export class IdempotencyModule {}
