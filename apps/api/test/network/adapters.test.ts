// Network provider adapters and the provider gateway, without a database (Plan P3-03; network spec §6, §16.1; tests
// T-NET-12 and the unit part of T-NET-11): adapter choice and refusals at startup, the Stage A credential guard, the
// fakes' fixtures, the timeout, the one retry and the "never inside a transaction" guard.
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { NetworkProviders } from '../../src/modules/network/routes/application/providers.js';
import { ProviderCallInTransactionError } from '../../src/modules/network/routes/application/providers.js';
import {
  type GeoPoint,
  PROVIDER_UNAVAILABLE,
  RoutingProvider,
  type TicketOcrProvider,
} from '../../src/modules/network/routes/domain/ports.js';
import {
  FAKE_NETWORK_ADAPTERS,
  NETWORK_CREDENTIALS,
  networkAdaptersFromEnv,
} from '../../src/modules/network/routes/infrastructure/adapters-from-env.js';
import {
  FAKE_ROAD_FACTOR,
  FakeRoutingAdapter,
  greatCircleM,
} from '../../src/modules/network/routes/infrastructure/fake-routing.js';
import { FakeTrainDataAdapter } from '../../src/modules/network/routes/infrastructure/fake-train-data.js';
import { StubTicketOcrAdapter } from '../../src/modules/network/routes/infrastructure/stub-ticket-ocr.js';
import { TestClock } from '../../src/platform/clock/index.js';
import type { Db } from '../../src/platform/db/index.js';
import { Metrics } from '../../src/platform/metrics/index.js';
import { LiveCredentialsInAlphaError, Stage } from '../../src/platform/stage/index.js';

const INDB: GeoPoint = { lat: 22.718, lon: 75.868 };
const BPL: GeoPoint = { lat: 23.267, lon: 77.413 };

function gateway(options: {
  routing?: RoutingProvider;
  train?: FakeTrainDataAdapter;
  inTransaction?: boolean;
  timeoutMs?: number;
}) {
  const clock = new TestClock('2026-12-21T00:00:00Z');
  const lines: string[] = [];
  const db = { inTransaction: () => options.inTransaction === true } as unknown as Db;
  const providers = new NetworkProviders(
    db,
    new Metrics(clock, (line) => lines.push(line)),
    options.train ?? new FakeTrainDataAdapter(clock),
    options.routing ?? new FakeRoutingAdapter(),
    new StubTicketOcrAdapter(),
    { timeoutMs: options.timeoutMs ?? 100 },
  );
  const calls = () =>
    lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((m) => 'network.provider.calls' in m);
  return { providers, calls, clock };
}

describe('network adapters (P3-03)', () => {
  it('T-NET-12: the fakes run in alpha; sandbox and pilot refuse to start', () => {
    const alpha = { APP_ENV: 'local', APP_STAGE: 'alpha' } as const;
    expect(networkAdaptersFromEnv(alpha)).toBe(FAKE_NETWORK_ADAPTERS);
    expect(() => networkAdaptersFromEnv({ ...alpha, TRAIN_DATA_ADAPTER: 'sandbox' })).toThrow(
      /TRAIN_DATA_ADAPTER=sandbox.*vendor/,
    );
    expect(() => networkAdaptersFromEnv({ ...alpha, ROUTING_ADAPTER: 'sandbox' })).toThrow(
      /ROUTING_ADAPTER=sandbox/,
    );
    expect(() => networkAdaptersFromEnv({ ...alpha, TICKET_OCR_ADAPTER: 'sandbox' })).toThrow(
      /TICKET_OCR_ADAPTER=sandbox/,
    );
    expect(() => networkAdaptersFromEnv({ APP_ENV: 'production', APP_STAGE: 'pilot' })).toThrow(
      /trainData=fake, routing=fake, ticketOcr=stub refuse to start when APP_STAGE=pilot/,
    );
  });

  it('T-NET-12: a vendor key set in alpha is refused as a live credential', () => {
    for (const { adapter, variable } of NETWORK_CREDENTIALS) {
      const env = { [variable]: 'some-vendor-key-123' };
      const stage = new Stage({ stage: 'alpha', env });
      for (const c of NETWORK_CREDENTIALS) {
        stage.registerLiveCredentialCheck({
          adapter: c.adapter,
          isLiveCredential: (e) => (e[c.variable] ?? '') !== '',
        });
      }
      expect(() => {
        stage.assertNoLiveCredentials();
      }).toThrow(LiveCredentialsInAlphaError);
      expect(() => {
        stage.assertNoLiveCredentials();
      }).toThrow(adapter);
    }
    // No key: alpha starts.
    const clean = new Stage({ stage: 'alpha', env: {} });
    clean.registerLiveCredentialCheck({
      adapter: 'network.routing',
      isLiveCredential: (e) => (e['ROUTING_API_KEY'] ?? '') !== '',
    });
    expect(() => {
      clean.assertNoLiveCredentials();
    }).not.toThrow();
  });

  it('the fake train data: fixture schedule by weekday, 99999 unavailable, unknown train not found', async () => {
    const clock = new TestClock('2026-12-21T00:00:00Z');
    const fake = new FakeTrainDataAdapter(clock);
    const schedule = await fake.getSchedule('54321', '2026-12-21');
    if (schedule.kind !== 'SCHEDULE') throw new Error('expected a schedule');
    // Overnight: the day offset is in the date-time; the halt is departure − arrival.
    expect(schedule.stops.find((s) => s.stationCode === 'BPL')).toEqual({
      stationCode: 'BPL',
      arrival: '2026-12-22T06:00',
      departure: '2026-12-22T06:10',
      haltMinutes: 10,
      dayOffset: 1,
      cumulativeDistanceM: 532_000,
    });
    expect(schedule.stops[0]?.arrival).toBeNull();
    expect(schedule.stops.at(-1)?.departure).toBeNull();
    expect(await fake.getSchedule('99999', '2026-12-21')).toEqual(PROVIDER_UNAVAILABLE);
    expect((await fake.getSchedule('11111', '2026-12-21')).kind).toBe('NOT_FOUND');
    fake.addTrain({ number: '22222', runsOn: [1], stops: [] }); // Mondays only
    expect((await fake.getSchedule('22222', '2026-12-21')).kind).toBe('SCHEDULE'); // a Monday
    expect((await fake.getSchedule('22222', '2026-12-22')).kind).toBe('NOT_FOUND');
    // Only train numbers and dates reach the provider.
    expect(fake.calls[0]).toEqual({ op: 'getSchedule', trainNumber: '54321', date: '2026-12-21' });
  });

  it('the fake running status follows the delay timeline on the test clock', async () => {
    const clock = new TestClock('2026-12-21T00:00:00Z');
    const fake = new FakeTrainDataAdapter(clock);
    const onTime = await fake.getRunningStatus('12345', '2026-12-21');
    if (onTime.kind !== 'RUNNING_STATUS') throw new Error('expected a status');
    expect(onTime.stops[0]?.estDeparture?.toISOString()).toBe('2026-12-21T00:30:00.000Z');
    expect(onTime.stops.every((s) => !s.actualDeparted)).toBe(true);
    fake.setDelay('12345', '2026-12-21', 20);
    clock.advance(60 * 60_000); // 06:30 IST: the 06:00 departure + 20 min has passed
    const late = await fake.getRunningStatus('12345', '2026-12-21');
    if (late.kind !== 'RUNNING_STATUS') throw new Error('expected a status');
    expect(late.asOf.toISOString()).toBe('2026-12-21T01:00:00.000Z');
    expect(late.stops[0]?.estDeparture?.toISOString()).toBe('2026-12-21T00:50:00.000Z');
    expect(late.stops[0]?.actualDeparted).toBe(true);
    expect(late.stops[1]?.actualDeparted).toBe(false);
  });

  it('the fake routing: great-circle × 1.25, deterministic; the fixture pair has no route', async () => {
    const fake = new FakeRoutingAdapter();
    const result = await fake.distance(INDB, BPL, 'BUS');
    expect(result).toEqual({
      kind: 'DISTANCE',
      distanceM: Math.round(greatCircleM(INDB, BPL) * FAKE_ROAD_FACTOR),
    });
    expect(greatCircleM(INDB, BPL)).toBeGreaterThan(150_000);
    expect(greatCircleM(INDB, BPL)).toBeLessThan(180_000);
    expect(
      await fake.distance({ lat: 23.265, lon: 77.404 }, { lat: 24.579, lon: 80.829 }, 'BUS'),
    ).toEqual({ kind: 'NO_ROUTE' });
  });

  it('the OCR stub answers unavailable unless a result is queued (Stage A: manual review)', async () => {
    const stub = new StubTicketOcrAdapter();
    const port: TicketOcrProvider = stub; // called through the port, as the trips module will
    expect(await port.extract({ objectKey: 'tickets/a/b' }, 'TRAIN')).toEqual(PROVIDER_UNAVAILABLE);
    stub.next({ kind: 'OCR', confidence: 0.95, number: '12345' });
    expect((await port.extract({ objectKey: 'tickets/a/b' }, 'TRAIN')).kind).toBe('OCR');
    expect((await port.extract({ objectKey: 'tickets/a/b' }, 'TRAIN')).kind).toBe('UNAVAILABLE');
  });

  it('T-NET-11: a hanging provider times out as unavailable; no call while a transaction is open', async () => {
    const routing = new FakeRoutingAdapter();
    routing.setHanging(true);
    const { providers, calls } = gateway({ routing, timeoutMs: 50 });
    const started = performance.now();
    expect(await providers.distance(INDB, BPL, 'CAR')).toEqual(PROVIDER_UNAVAILABLE);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(routing.calls).toHaveLength(1); // a timeout is not retried
    expect(calls()).toEqual([
      expect.objectContaining({ provider: 'routing', op: 'distance', outcome: 'unavailable' }),
    ]);

    const inTx = gateway({ inTransaction: true });
    await expect(inTx.providers.getSchedule('12345', '2026-12-21')).rejects.toThrow(
      ProviderCallInTransactionError,
    );
  });

  it('a network error is retried once, then counted as unavailable', async () => {
    class Flaky extends RoutingProvider {
      readonly name = 'flaky';
      attempts = 0;
      constructor(private readonly failures: number) {
        super();
      }
      distance() {
        this.attempts += 1;
        if (this.attempts <= this.failures) return Promise.reject(new TypeError('fetch failed'));
        return Promise.resolve({ kind: 'DISTANCE' as const, distanceM: 1000 });
      }
    }
    const once = new Flaky(1);
    expect(await gateway({ routing: once }).providers.distance(INDB, BPL, 'BUS')).toEqual({
      kind: 'DISTANCE',
      distanceM: 1000,
    });
    expect(once.attempts).toBe(2);
    const always = new Flaky(5);
    const g = gateway({ routing: always });
    expect(await g.providers.distance(INDB, BPL, 'BUS')).toEqual(PROVIDER_UNAVAILABLE);
    expect(always.attempts).toBe(2);
    expect(g.calls()[0]).toMatchObject({ outcome: 'unavailable' });
  });
});
