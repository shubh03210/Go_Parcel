// Stage A only (access spec §8.1, §9, OP-16): the selfie stub panel (`/kyc/selfie?attemptId=…`) posts the outcome
// the tester picked for an open re-match attempt of the step token, and receives the provider session to SUBMIT
// with `POST /auth/recovery/selfie`. AccessModule registers this controller only when the stub adapter is active and
// APP_STAGE = alpha; in pilot the route does not exist (404).
import {
  type SelfieStubResult,
  selfieStubResultRequestSchema,
  selfieStubResultSchema,
} from '@goparcel/contracts';
import { Body, Controller, Header, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Public } from '../../../platform/authz/index.js';
import { IdempotencyExempt } from '../../../platform/idempotency/index.js';
import { Recovery } from '../application/recovery.js';

class SelfieStubResultRequestDto extends createZodDto(selfieStubResultRequestSchema) {}
class SelfieStubResultDto extends createZodDto(selfieStubResultSchema) {}

@ApiTags('auth')
@Controller('api/v1/auth')
export class SelfieStubController {
  constructor(private readonly recovery: Recovery) {}

  @Post('recovery/selfie/stub-result')
  @Public()
  @IdempotencyExempt(
    'Stage A stub: choosing the same outcome again changes nothing (access spec §8.1)',
  )
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'postSelfieStubResult',
    summary: 'Stage A only: the selfie outcome a tester picked on the stub panel',
  })
  @ApiOkResponse({ type: SelfieStubResultDto })
  result(@Body() body: SelfieStubResultRequestDto): Promise<SelfieStubResult> {
    return this.recovery.chooseStubSelfie(
      body.stepToken,
      body.attemptId.toLowerCase(),
      body.outcome,
    );
  }
}
