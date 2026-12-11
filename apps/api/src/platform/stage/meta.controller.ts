import { type MetaResponse, metaResponseSchema } from '@goparcel/contracts';
import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Public } from '../authz/access.decorators.js';
import { Stage } from './stage.js';

class MetaResponseDto extends createZodDto(metaResponseSchema) {}

/** `GET /api/v1/meta` (platform spec §7.6): the stage, for the web SIMULATION banner (P1-20). */
@ApiTags('meta')
@Controller('api/v1/meta')
export class MetaController {
  constructor(private readonly stage: Stage) {}

  @Get()
  @Public()
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({ operationId: 'getMeta', summary: 'Deployment stage' })
  @ApiOkResponse({ type: MetaResponseDto })
  meta(): MetaResponse {
    return { stage: this.stage.current() };
  }
}
