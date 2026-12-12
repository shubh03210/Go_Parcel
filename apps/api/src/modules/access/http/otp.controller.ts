// `POST /api/v1/auth/otp` (access spec §4.1, §11.1; AUTH-001). Public and idempotency-exempt (access spec OP-1):
// every number gets the same body, after at least OTP_REQUEST_MIN_MS, whatever happened. The verify route
// (`POST /api/v1/auth/otp/verify`) answers with a session and lives in `SessionController` (P2-04).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  normalizePhoneE164,
  type OtpChallenge,
  otpChallengeSchema,
  OTP_REQUEST_MIN_MS,
  otpRequestSchema,
} from '@goparcel/contracts';
import { Body, Controller, Header, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Public } from '../../../platform/authz/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { IdempotencyExempt } from '../../../platform/idempotency/index.js';
import { OtpIssuer } from '../application/otp-issuer.js';
import { clientIp, deviceId } from './device-cookie.js';

class OtpRequestDto extends createZodDto(otpRequestSchema) {}
class OtpChallengeDto extends createZodDto(otpChallengeSchema) {}

@ApiTags('auth')
@Controller('api/v1/auth')
export class OtpController {
  constructor(
    private readonly issuer: OtpIssuer,
    private readonly crypto: Crypto,
  ) {}

  @Post('otp')
  @Public()
  @IdempotencyExempt(
    'constant response; a repeat supersedes the open challenge (access spec §11.1)',
  )
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'requestOtp',
    summary: 'Send a sign-in code by WhatsApp (same answer for every number)',
  })
  @ApiOkResponse({ type: OtpChallengeDto })
  async request(
    @Body() body: OtpRequestDto,
    @Req() req: IncomingMessage & { readonly ip?: string },
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<OtpChallenge> {
    const started = performance.now();
    try {
      const device = deviceId(req, res, () => this.crypto.randomToken(16));
      return await this.issuer.issue({
        phone: normalizePhoneE164(body.phone),
        purpose: body.purpose,
        language: body.language,
        userId: null,
        contextRef: null,
        ipHmac: this.crypto.blindIndex('RATE_LIMIT', clientIp(req)),
        deviceHash: this.crypto.blindIndex('RATE_LIMIT', device),
      });
    } finally {
      // Constant minimum duration for every outcome (§4.1; P2-12 enumeration-safe timing).
      const left = OTP_REQUEST_MIN_MS - (performance.now() - started);
      if (left > 0) await sleep(left);
    }
  }
}
