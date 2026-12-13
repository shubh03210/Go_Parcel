// Circuit breaker on provider failures (platform spec §14.7; PRD Section 8 "circuit breaking on repeated
// failure"). Per process and per adapter, in memory: every API and worker instance finds a broken provider on
// its own within a few calls. Time comes from the injected clock.
//
// CLOSED → OPEN after N consecutive PROVIDER or CONFIGURATION results (a success resets the count; RECIPIENT
// results neither count nor reset). OPEN: no provider call for the open period. Then HALF_OPEN: one probe is
// let through; accepted → CLOSED, failed → OPEN again.
import type { Clock } from '../clock/clock.js';

export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';
/** How a provider call ended, for the breaker. */
export type BreakerOutcome = 'success' | 'failure' | 'neutral';

export interface BreakerSettings {
  readonly failuresToOpen: number;
  readonly openMs: number;
}

export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private probing = false;

  constructor(
    private readonly clock: Clock,
    private readonly settings: BreakerSettings,
  ) {}

  state(): BreakerState {
    if (this.openedAt === null) return 'CLOSED';
    return this.clock.now().getTime() - this.openedAt >= this.settings.openMs
      ? 'HALF_OPEN'
      : 'OPEN';
  }

  /** May a provider call be made now? In HALF_OPEN only one call at a time (the probe). */
  tryAcquire(): boolean {
    switch (this.state()) {
      case 'CLOSED':
        return true;
      case 'OPEN':
        return false;
      case 'HALF_OPEN':
        if (this.probing) return false;
        this.probing = true;
        return true;
    }
  }

  /** Records the outcome of a call that `tryAcquire` allowed. */
  record(outcome: BreakerOutcome): void {
    const probe = this.probing;
    this.probing = false;
    if (outcome === 'neutral') return;
    if (outcome === 'success') {
      this.failures = 0;
      this.openedAt = null;
      return;
    }
    if (probe) {
      this.open();
      return;
    }
    this.failures += 1;
    if (this.openedAt === null && this.failures >= this.settings.failuresToOpen) this.open();
  }

  private open(): void {
    this.openedAt = this.clock.now().getTime();
    this.failures = 0;
  }
}
