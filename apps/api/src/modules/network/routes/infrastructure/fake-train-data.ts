// `FakeTrainDataAdapter` (TRAIN_DATA_ADAPTER=fake; network spec §6.2, §16.1, OP-23): in-process fixture schedules
// keyed by (train number, weekday of the start date), and a running-status timeline that tests move with the
// TestClock. Train `99999` always answers ProviderUnavailable. Local development, CI and Stage A run on it until the
// vendor's sandbox adapter exists. Every call is recorded (tests check counts and that no personal data is sent).
import type { Clock } from '../../../../platform/clock/index.js';
import {
  type LocalDate,
  NOT_FOUND,
  type NotFound,
  PROVIDER_UNAVAILABLE,
  type ProviderUnavailable,
  type RunningStatus,
  TrainDataProvider,
  type TrainSchedule,
} from '../domain/ports.js';
import { FIXTURE_TRAINS, type FixtureTrain, UNAVAILABLE_TRAIN } from './fake-fixtures.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;

export interface FakeTrainDataCall {
  readonly op: 'getSchedule' | 'getRunningStatus';
  readonly trainNumber: string;
  readonly date: LocalDate;
}

/** `YYYY-MM-DD` plus `days`. */
function addDays(date: LocalDate, days: number): LocalDate {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

const minutesOf = (hhmm: string): number => {
  const [h = '0', m = '0'] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
};

const instantOf = (local: string | null): Date | null =>
  local === null ? null : new Date(`${local}:00+05:30`);

export class FakeTrainDataAdapter extends TrainDataProvider {
  readonly name = 'fake';
  readonly calls: FakeTrainDataCall[] = [];
  private readonly trains = new Map<string, FixtureTrain>();
  /** Delay timeline per `<train>|<date>`: the latest entry at or before now applies. */
  private readonly timelines = new Map<string, { at: number; delayMinutes: number }[]>();
  private unavailable = false;
  private hanging = false;

  constructor(
    private readonly clock: Clock,
    trains: readonly FixtureTrain[] = FIXTURE_TRAINS,
  ) {
    super();
    for (const train of trains) this.trains.set(train.number, train);
  }

  /** Tests: add or replace a fixture train. */
  addTrain(train: FixtureTrain): void {
    this.trains.set(train.number, train);
  }

  /** Tests: every call answers ProviderUnavailable while on. */
  setUnavailable(on: boolean): void {
    this.unavailable = on;
  }

  /** Tests: every call hangs (never answers) while on, to exercise the gateway's timeout. */
  setHanging(on: boolean): void {
    this.hanging = on;
  }

  /** Tests: from now on (TestClock) the train runs `delayMinutes` late at every stop. */
  setDelay(trainNumber: string, date: LocalDate, delayMinutes: number): void {
    const key = `${trainNumber}|${date}`;
    const timeline = this.timelines.get(key) ?? [];
    timeline.push({ at: this.clock.now().getTime(), delayMinutes });
    this.timelines.set(key, timeline);
  }

  getSchedule(
    trainNumber: string,
    date: LocalDate,
  ): Promise<TrainSchedule | ProviderUnavailable | NotFound> {
    this.calls.push({ op: 'getSchedule', trainNumber, date });
    return this.answer(() => this.schedule(trainNumber, date));
  }

  getRunningStatus(
    trainNumber: string,
    date: LocalDate,
  ): Promise<RunningStatus | ProviderUnavailable | NotFound> {
    this.calls.push({ op: 'getRunningStatus', trainNumber, date });
    return this.answer(() => {
      const schedule = this.schedule(trainNumber, date);
      if (schedule.kind !== 'SCHEDULE') return schedule;
      const now = this.clock.now().getTime();
      const delay =
        (this.timelines.get(`${trainNumber}|${date}`) ?? []).filter((e) => e.at <= now).at(-1)
          ?.delayMinutes ?? 0;
      const shift = (d: Date | null): Date | null =>
        d === null ? null : new Date(d.getTime() + delay * MINUTE_MS);
      return {
        kind: 'RUNNING_STATUS',
        asOf: new Date(now),
        stops: schedule.stops.map((s) => {
          const estDeparture = shift(instantOf(s.departure));
          return {
            stationCode: s.stationCode,
            estArrival: shift(instantOf(s.arrival)),
            estDeparture,
            actualDeparted: estDeparture !== null && estDeparture.getTime() <= now,
          };
        }),
      };
    });
  }

  private answer<T>(build: () => T): Promise<T | ProviderUnavailable> {
    if (this.hanging) return new Promise<never>(() => undefined);
    if (this.unavailable) return Promise.resolve(PROVIDER_UNAVAILABLE);
    return Promise.resolve(build());
  }

  private schedule(
    trainNumber: string,
    date: LocalDate,
  ): TrainSchedule | ProviderUnavailable | NotFound {
    if (trainNumber === UNAVAILABLE_TRAIN) return PROVIDER_UNAVAILABLE;
    const train = this.trains.get(trainNumber);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (train === undefined || !train.runsOn.includes(weekday)) return NOT_FOUND;
    return {
      kind: 'SCHEDULE',
      trainNumber,
      date,
      stops: train.stops.map((s) => {
        const day = addDays(date, s.day);
        return {
          stationCode: s.code,
          arrival: s.arr === null ? null : `${day}T${s.arr}`,
          departure: s.dep === null ? null : `${day}T${s.dep}`,
          haltMinutes: s.arr === null || s.dep === null ? 0 : minutesOf(s.dep) - minutesOf(s.arr),
          dayOffset: s.day,
          cumulativeDistanceM: s.km * 1000,
        };
      }),
    };
  }
}
