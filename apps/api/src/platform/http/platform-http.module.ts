import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { ZodValidationPipe } from 'nestjs-zod';
import { ProblemFilter } from '../errors/problem.filter.js';
import { MetricsModule } from '../metrics/metrics.module.js';
import { RequestIdMiddleware } from '../request/request-id.js';
import { HealthController } from './health.controller.js';
import { OpenApiController, OpenApiDocument } from './openapi.controller.js';
import { RequestLogMiddleware } from './request-log.js';

/**
 * HTTP cross-cutting concerns of the API process (platform spec §3.3–§3.4, §9): request id on every request,
 * one log line and latency metric per request, Zod validation of every DTO, problem+json for every error,
 * the health endpoints and, outside production, the OpenAPI document.
 */
@Module({
  imports: [MetricsModule],
  controllers: [HealthController, OpenApiController],
  providers: [
    OpenApiDocument,
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_FILTER, useClass: ProblemFilter },
  ],
})
export class PlatformHttpModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(RequestIdMiddleware, RequestLogMiddleware)
      .forRoutes({ path: '{*path}', method: RequestMethod.ALL });
  }
}
