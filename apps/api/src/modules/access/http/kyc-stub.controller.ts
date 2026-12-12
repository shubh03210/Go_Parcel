// Stage A only (access spec §8.1, §11.1, OP-16): the web stub panel (`/kyc/verify`) posts the outcome the tester
// picked for the user's own open KYC attempt. AccessModule registers this controller only when the stub adapter is
// active and APP_STAGE = alpha; in pilot the route does not exist (404).
import {
  type KycStubResult,
  kycStubResultRequestSchema,
  kycStubResultSchema,
} from '@goparcel/contracts';
import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { validate as isUuid } from 'uuid';
import { User } from '../../../platform/authz/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Kyc } from '../application/kyc.js';
import { AccountStatusGuard } from './account-status.guard.js';
import { userId } from './kyc.controller.js';

class KycStubResultRequestDto extends createZodDto(kycStubResultRequestSchema) {}
class KycStubResultDto extends createZodDto(kycStubResultSchema) {}

@ApiTags('kyc')
@Controller('api/v1/kyc')
@UseGuards(AccountStatusGuard)
export class KycStubController {
  constructor(private readonly kyc: Kyc) {}

  @Post('sessions/:id/stub-result')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'postKycStubResult',
    summary: 'Stage A only: apply the outcome a tester picked on the KYC stub panel',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'The attempt id from POST /kyc/sessions' })
  @ApiOkResponse({ type: KycStubResultDto })
  async result(
    @Param('id') id: string,
    @Body() body: KycStubResultRequestDto,
  ): Promise<KycStubResult> {
    if (!isUuid(id)) throw new DomainError('NOT_FOUND');
    return this.kyc.applyStubResult(userId(), id.toLowerCase(), body.outcome);
  }
}
