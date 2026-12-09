// Worker entry point (architecture §5): outbox relay, sweepers, scheduled jobs, provider polling.
// Runs without an HTTP server. pg-boss starts here only, from P1-09.
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  Logger.log('worker started', 'Worker');
  // Stay up until the platform stops the process; Nest closes the context on SIGTERM/SIGINT.
  await new Promise<void>((resolve) => {
    process.once('SIGTERM', resolve);
    process.once('SIGINT', resolve);
  });
}

void bootstrap();
