// The one way network calls its provider ports (network spec §6.1; TRD §3): never inside a database transaction,
// a timeout per call (`NETWORK_PROVIDER_TIMEOUT_MS`), at most one retry when the adapter throws (a network error),
// every failure mapped to ProviderUnavailable, and each call counted: `network.provider.calls{provider,op,outcome}`
// and `network.provider.latency_ms{provider,op}` (§15).
import { NETWORK_PROVIDER_TIMEOUT_MS } from '@goparcel/contracts';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Db } from '../../../../platform/db/index.js';
import { Metrics } from '../../../../platform/metrics/index.js';
import {
  type FileRef,
  type GeoPoint,
  type LocalDate,
  type NoRoute,
  type NotFound,
  PROVIDER_UNAVAILABLE,
  type ProviderUnavailable,
  type RouteDistanceResult,
  RoutingProvider,
  type RunningStatus,
  type TicketOcrResult,
  TicketOcrProvider,
  TrainDataProvider,
  type TrainSchedule,
} from '../domain/ports.js';

export const NETWORK_PROVIDER_OPTIONS = Symbol('NETWORK_PROVIDER_OPTIONS');

export interface NetworkProviderOptions {
  /** Per-call timeout; default NETWORK_PROVIDER_TIMEOUT_MS (tests use a short one). */
  readonly timeoutMs?: number;
}

/** A provider port called while a `db.tx` is open: a programming error (§6.1), never a user error. */
export class ProviderCallInTransactionError extends Error {
  constructor(provider: string, op: string) {
    super(`${provider}.${op} must not be called inside a database transaction (network spec §6.1)`);
    this.name = 'ProviderCallInTransactionError';
  }
}

type ProviderName = 'train-data' | 'routing' | 'ticket-ocr';
type Outcome = { readonly kind: string };

const TIMED_OUT = Symbol('TIMED_OUT');

@Injectable()
export class NetworkProviders {
  private readonly logger = new Logger('NetworkProviders');
  private readonly timeoutMs: number;

  constructor(
    private readonly db: Db,
    private readonly metrics: Metrics,
    private readonly trainData: TrainDataProvider,
    private readonly routing: RoutingProvider,
    private readonly ticketOcr: TicketOcrProvider,
    @Optional() @Inject(NETWORK_PROVIDER_OPTIONS) options?: NetworkProviderOptions,
  ) {
    this.timeoutMs = options?.timeoutMs ?? NETWORK_PROVIDER_TIMEOUT_MS;
  }

  getSchedule(
    trainNumber: string,
    date: LocalDate,
  ): Promise<TrainSchedule | ProviderUnavailable | NotFound> {
    return this.call('train-data', 'getSchedule', () =>
      this.trainData.getSchedule(trainNumber, date),
    );
  }

  getRunningStatus(
    trainNumber: string,
    date: LocalDate,
  ): Promise<RunningStatus | ProviderUnavailable | NotFound> {
    return this.call('train-data', 'getRunningStatus', () =>
      this.trainData.getRunningStatus(trainNumber, date),
    );
  }

  distance(
    from: GeoPoint,
    to: GeoPoint,
    mode: 'BUS' | 'CAR',
  ): Promise<RouteDistanceResult | ProviderUnavailable | NoRoute> {
    return this.call('routing', 'distance', () => this.routing.distance(from, to, mode));
  }

  extractTicket(
    object: FileRef,
    mode: 'TRAIN' | 'BUS',
  ): Promise<TicketOcrResult | ProviderUnavailable> {
    return this.call('ticket-ocr', 'extract', () => this.ticketOcr.extract(object, mode));
  }

  private async call<T extends Outcome>(
    provider: ProviderName,
    op: string,
    invoke: () => Promise<T>,
  ): Promise<T | ProviderUnavailable> {
    if (this.db.inTransaction()) throw new ProviderCallInTransactionError(provider, op);
    const started = performance.now();
    let result: T | ProviderUnavailable = PROVIDER_UNAVAILABLE;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const answer = await this.withTimeout(invoke());
        if (answer === TIMED_OUT) {
          this.logger.warn(`${provider}.${op} timed out after ${String(this.timeoutMs)} ms`);
          break; // no retry: the caller is waiting (publish, prefill)
        }
        result = answer;
        break;
      } catch (error) {
        // A thrown error is a network error: one retry (TRD §3), then unavailable. Never log a payload.
        this.logger.warn(
          `${provider}.${op} failed (attempt ${String(attempt)}): ${error instanceof Error ? error.name : 'error'}`,
        );
      }
    }
    this.metrics.emit('network.provider.calls', 1, 'Count', {
      provider,
      op,
      outcome: result.kind.toLowerCase(),
    });
    this.metrics.emit('network.provider.latency_ms', performance.now() - started, 'Milliseconds', {
      provider,
      op,
    });
    return result;
  }

  private withTimeout<T>(promise: Promise<T>): Promise<T | typeof TIMED_OUT> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => {
        resolve(TIMED_OUT);
      }, this.timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => {
      clearTimeout(timer);
    });
  }
}
