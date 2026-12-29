// Switches on new bookings (arch §7.7, BR-44; marketplace spec §4.3, §5.1 step 4, §5.2 step 2): a cached read through
// the kernel; a paused switch → `SERVICE_PAUSED` with every paused key (`switches`) and the first as `switchKey`, so
// the screen can say what is paused (App Flow §9). The accept transaction re-reads the rows directly (P4-04,
// `requireSwitchesOnTx`, arch §7.7).
import type { SwitchRef } from '@goparcel/contracts';
import { DomainError } from '../../../../platform/errors/index.js';
import type { Switches } from '../../../../platform/switches/index.js';

export async function requireSwitchesOn(
  switches: Switches,
  refs: readonly SwitchRef[],
): Promise<void> {
  await withSwitchKey(() => switches.requireOn(refs));
}

/** The same answer from a direct read of the switch rows inside the caller's transaction (accept, §6.1 step 3). */
export async function requireSwitchesOnTx(
  switches: Switches,
  refs: readonly SwitchRef[],
): Promise<void> {
  await withSwitchKey(() => switches.requireOnTx(refs));
}

async function withSwitchKey(check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (error instanceof DomainError && error.code === 'SERVICE_PAUSED') {
      const paused = (error.extra?.['switches'] ?? []) as readonly string[];
      throw new DomainError('SERVICE_PAUSED', { switches: paused, switchKey: paused[0] ?? null });
    }
    throw error;
  }
}
