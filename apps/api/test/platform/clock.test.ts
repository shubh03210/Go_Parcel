// Kernel clock (Plan P1-07; platform spec §3.2).
import { describe, expect, it } from 'vitest';
import { SystemClock, TestClock } from '../../src/platform/clock/index.js';

describe('kernel clock (P1-07)', () => {
  it('SystemClock returns the current time', () => {
    const before = Date.now();
    const now = new SystemClock().now().getTime();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });

  it('TestClock starts at a fixed instant and only moves when told', () => {
    const clock = new TestClock('2026-12-01T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-12-01T00:00:00.000Z');
    clock.advance(90_000);
    expect(clock.now().toISOString()).toBe('2026-12-01T00:01:30.000Z');
    clock.set('2027-01-01T05:30:00.000Z');
    expect(clock.now().toISOString()).toBe('2027-01-01T05:30:00.000Z');
  });

  it('TestClock hands out copies, so callers cannot move it', () => {
    const clock = new TestClock();
    clock.now().setTime(0);
    expect(clock.now().toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
});
