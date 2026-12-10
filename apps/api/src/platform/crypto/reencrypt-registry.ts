import { Injectable } from '@nestjs/common';

/**
 * A module's re-encryption command for one encrypted column: re-wraps up to `limit` values not yet under the
 * current KEK (using `Crypto.isCurrent` and `Crypto.rewrap`) and returns how many it changed.
 */
export interface ReencryptCommand {
  /** `<table>.<column>`. */
  readonly name: string;
  run(limit: number): Promise<number>;
}

/**
 * Registry for `platform.kms-reencrypt` (architecture §10.2; platform spec §5.7). Modules register one command
 * per encrypted column; the batch job that runs them comes with the KMS migration in P10-00a.
 */
@Injectable()
export class ReencryptRegistry {
  private readonly commands = new Map<string, ReencryptCommand>();

  register(command: ReencryptCommand): void {
    if (!/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*_enc$/.test(command.name)) {
      throw new Error(`re-encryption command "${command.name}" is not <table>.<column>_enc`);
    }
    if (this.commands.has(command.name)) throw new Error(`"${command.name}" is registered twice`);
    this.commands.set(command.name, command);
  }

  all(): readonly ReencryptCommand[] {
    return [...this.commands.values()];
  }
}
