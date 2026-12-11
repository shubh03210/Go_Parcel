// Liveness and readiness (platform spec §9.4). Outside /api/v1; public; never cached; never reveal versions
// or which dependency failed.
import { Controller, Get, Header, Inject, Optional } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../authz/access.decorators.js';
import { Config } from '../config/config.js';
import { Db } from '../db/db.js';
import { DomainError } from '../errors/domain-error.js';
import { Switches } from '../switches/switches.js';

/** How long readiness waits for `SELECT 1`. */
export const READY_DB_TIMEOUT_MS = 2_000;

// Not part of the client API (P1-23): absent from the OpenAPI document.
@ApiExcludeController()
@Controller()
export class HealthController {
  constructor(
    @Optional() @Inject(Db) private readonly db?: Db,
    @Optional() @Inject(Config) private readonly config?: Config,
    @Optional() @Inject(Switches) private readonly switches?: Switches,
  ) {}

  /** The process is up. No dependency checks: a database outage must not restart healthy servers. */
  @Get('healthz')
  @Public()
  @Header('Cache-Control', 'no-store')
  healthz(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** The process can serve: database answers within 2 s, config and switch caches loaded. */
  @Get('readyz')
  @Public()
  @Header('Cache-Control', 'no-store')
  async readyz(): Promise<{ status: 'ready' }> {
    const db = this.db;
    const cachesLoaded = (this.config?.isLoaded() ?? true) && (this.switches?.isLoaded() ?? true);
    if (db === undefined || !cachesLoaded || !(await db.ping(READY_DB_TIMEOUT_MS))) {
      throw new DomainError('SERVICE_UNAVAILABLE');
    }
    return { status: 'ready' };
  }
}
