import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENCY_EXEMPT = 'goparcel:idempotency-exempt';

export interface IdempotencyExemption {
  /** `Controller.method`. */
  readonly route: string;
  readonly reason: string;
}

const exemptions: IdempotencyExemption[] = [];

/**
 * Exempts one mutation route from `Idempotency-Key` (platform spec §4.1). Allowed only for provider
 * webhooks (deduplicated by provider event id) and routes a module specification lists. Every exemption
 * is recorded, and a test lists them so each new one is visible in review.
 */
export function IdempotencyExempt(reason: string): MethodDecorator {
  if (reason.trim() === '') throw new Error('IdempotencyExempt needs a reason');
  return (target, propertyKey, descriptor) => {
    exemptions.push({ route: `${target.constructor.name}.${String(propertyKey)}`, reason });
    SetMetadata(IDEMPOTENCY_EXEMPT, reason)(target, propertyKey, descriptor);
  };
}

/** Every exemption declared by the controllers loaded so far. */
export function idempotencyExemptions(): readonly IdempotencyExemption[] {
  return [...exemptions];
}
