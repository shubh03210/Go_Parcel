import { type MetaResponse, metaResponseSchema } from '@goparcel/contracts';
import { Controller, Get, Header, Inject, Optional } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Public } from '../authz/access.decorators.js';
import { MessagingIncidents } from '../switches/messaging-incidents.js';
import { Stage } from './stage.js';

class MetaResponseDto extends createZodDto(metaResponseSchema) {}

/**
 * `GET /api/v1/meta` (platform spec §7.6, §14.9): the stage, for the web SIMULATION banner (P1-20), and whether
 * a messaging incident is open, for the status message on the login page (PRD R-08). The incident flag is read
 * through a cache of at most 30 s; the response may be cached as long.
 */
@ApiTags('meta')
@Controller('api/v1/meta')
export class MetaController {
  constructor(
    private readonly stage: Stage,
    @Optional() @Inject(MessagingIncidents) private readonly incidents?: MessagingIncidents,
  ) {}

  @Get()
  @Public()
  @Header('Cache-Control', 'public, max-age=30')
  @ApiOperation({ operationId: 'getMeta', summary: 'Deployment stage and messaging status' })
  @ApiOkResponse({ type: MetaResponseDto })
  async meta(): Promise<MetaResponse> {
    return {
      stage: this.stage.current(),
      messagingIncident: (await this.incidents?.isOpenCached()) ?? false,
    };
  }
}
