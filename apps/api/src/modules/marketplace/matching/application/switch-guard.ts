// Switches on new bookings (arch §7.7, BR-44; marketplace spec §4.3, §5.1 step 4, §5.2 step 2): a cached read through
// the kernel; a paused switch → `SERVICE_PAUSED` with every paused key (`switches`) and the first as `switchKey`, so
// the screen can say what is paused (App Flow §9). The accept transaction re-reads directly (P4-04).
import type { SwitchRef } from '@goparcel/contracts';
import { DomainError } from '../../../../platform/errors/index.js';
import type { Switches } from '../../../../platform/switches/index.js';

export async function requireSwitchesOn(
  switches: Switches,
  refs: readonly SwitchRef[],
): Promise<void> {
  try {
    await switches.requireOn(refs);
  } catch (error) {
    if (error instanceof DomainError && error.code === 'SERVICE_PAUSED') {
      const paused = (error.extra?.['switches'] ?? []) as readonly string[];
      throw new DomainError('SERVICE_PAUSED', { switches: paused, switchKey: paused[0] ?? null });
    }
    throw error;
  }
}
