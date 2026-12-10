import type { AppStage } from '@goparcel/contracts';
import { Controller, Get, Header } from '@nestjs/common';
import { Public } from '../authz/access.decorators.js';
import { Stage } from './stage.js';

/** `GET /api/v1/meta` (platform spec §7.6): the stage, for the web SIMULATION banner (P1-20). */
@Controller('api/v1/meta')
export class MetaController {
  constructor(private readonly stage: Stage) {}

  @Get()
  @Public()
  @Header('Cache-Control', 'public, max-age=60')
  meta(): { stage: AppStage } {
    return { stage: this.stage.current() };
  }
}
