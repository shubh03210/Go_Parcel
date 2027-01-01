// Staff support-case reads `/admin/support-cases` (custody spec §11.3, OP-29; backoffice spec §2.4; P6-07). Admin host
// only; `@Staff('SUPPORT_CASE_VIEW')` (SUPPORT, OPS, SENIOR_ADMIN; PRD §3.5 "View support cases"). Read-only: the
// commands (start, reply, resolve, close) are P9-07. Nothing here is cached.
//   GET /api/v1/admin/support-cases?deliveryId=&userId=&status=&cursor=&limit=   ids and codes, newest first
//   GET /api/v1/admin/support-cases/{id}   messages decrypted; each read audited (`SUPPORT_CASE_VIEW`). NOT_FOUND
import {
  type SupportCaseDetailResponse,
  supportCaseDetailSchema,
  type SupportCaseListResponse,
  supportCaseListQuerySchema,
  supportCaseListSchema,
} from '@goparcel/contracts';
import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Staff } from '../../../platform/authz/index.js';
import { pathId, staffActor } from '../application/queue-support.js';
import { SupportCases } from '../application/support-cases.js';

class SupportCaseListQueryDto extends createZodDto(supportCaseListQuerySchema) {}
class SupportCaseListDto extends createZodDto(supportCaseListSchema) {}
class SupportCaseDetailDto extends createZodDto(supportCaseDetailSchema) {}

@ApiTags('admin-support')
@Controller('api/v1/admin/support-cases')
export class SupportCasesController {
  constructor(private readonly cases: SupportCases) {}

  @Get()
  @Staff('SUPPORT_CASE_VIEW')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listSupportCases',
    summary: 'Support cases by delivery, user and status, newest first (ids and codes only)',
  })
  @ApiOkResponse({ type: SupportCaseListDto })
  list(@Query() query: SupportCaseListQueryDto): Promise<SupportCaseListResponse> {
    return this.cases.list(query);
  }

  @Get(':id')
  @Staff('SUPPORT_CASE_VIEW')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getSupportCase',
    summary: 'A support case with its messages and history; the read is audited',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: SupportCaseDetailDto })
  detail(@Param('id') id: string): Promise<SupportCaseDetailResponse> {
    return this.cases.detail(pathId(id), staffActor());
  }
}
