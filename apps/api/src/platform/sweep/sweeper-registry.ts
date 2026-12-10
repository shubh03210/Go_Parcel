import { Injectable } from '@nestjs/common';
import type { SweeperSpec } from './sweep.js';

/**
 * Sweepers declared by the modules (each registers its own in `onModuleInit`). The worker schedules every
 * registered sweeper at start (platform/jobs); the HTTP process never runs them.
 */
@Injectable()
export class SweeperRegistry {
  private readonly sweepers = new Map<string, SweeperSpec>();

  register(spec: SweeperSpec): void {
    if (this.sweepers.has(spec.name)) throw new Error(`sweeper "${spec.name}" is registered twice`);
    this.sweepers.set(spec.name, spec);
  }

  all(): readonly SweeperSpec[] {
    return [...this.sweepers.values()];
  }
}
