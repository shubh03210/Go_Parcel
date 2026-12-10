import { Global, Module } from '@nestjs/common';
import { Outbox } from './outbox.js';

/** `outbox.emit` for both processes. The relay and handler runner are worker-only (platform/jobs). */
@Global()
@Module({ providers: [Outbox], exports: [Outbox] })
export class OutboxModule {}
