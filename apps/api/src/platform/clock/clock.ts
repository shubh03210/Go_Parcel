// Kernel `clock` (architecture §6.4, §15; platform spec §3.2). Every use case reads the time from the
// injected Clock and passes it to SQL as a parameter, so tests control time in the application and in the
// database alike. Outside this folder, `new Date()` and `Date.now()` are lint errors in apps/api/src.

/** Injection token and contract: the current instant, in UTC. */
export abstract class Clock {
  abstract now(): Date;
}

export class SystemClock extends Clock {
  now(): Date {
    return new Date();
  }
}

/** A clock that moves only when a test moves it. */
export class TestClock extends Clock {
  private instant: number;

  constructor(start: Date | string = '2026-12-01T00:00:00.000Z') {
    super();
    this.instant = new Date(start).getTime();
  }

  now(): Date {
    return new Date(this.instant);
  }

  set(at: Date | string): void {
    this.instant = new Date(at).getTime();
  }

  advance(ms: number): void {
    this.instant += ms;
  }
}
