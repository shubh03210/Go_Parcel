// Recovery and phone change (access spec §9.1, §9.3, §11.1; AUTH-004, PD-13; OP-1, OP-9, OP-10):
// - POST /api/v1/auth/phone-change — public; a user access token, when sent, makes it a signed-in phone change
//   (the route reads it itself, OP-1). Idempotency-exempt like `/auth/otp`: a constant body after at least
//   OTP_REQUEST_MIN_MS, whatever happened.
// - POST /api/v1/auth/recovery/selfie — public with the step token of the verify; exempt: one SUBMIT per step
//   token is the guard.
import type { ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type OtpChallenge,
  otpChallengeSchema,
  OTP_REQUEST_MIN_MS,
  phoneChangeRequestSchema,
  phoneChangedSchema,
  type RecoverySelfieResponse,
  recoverySelfieRequestSchema,
  selfieStartedSchema,
} from '@goparcel/contracts';
import { Body, Controller, Header, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiExtraModels, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Public } from '../../../platform/authz/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { IdempotencyExempt } from '../../../platform/idempotency/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { AccessActorResolver } from '../application/access-actor-resolver.js';
import { Recovery } from '../application/recovery.js';
import { Tokens } from '../application/tokens.js';
import { clientIp, deviceId } from './device-cookie.js';
import { clearRefreshCookie } from './refresh-cookie.js';
import {
  clientMeta,
  type HttpRequest,
  sessionResponse,
  SessionResponseDto,
} from './session.controller.js';

class PhoneChangeRequestDto extends createZodDto(phoneChangeRequestSchema) {}
class OtpChallengeDto extends createZodDto(otpChallengeSchema) {}
class RecoverySelfieRequestDto extends createZodDto(recoverySelfieRequestSchema) {}
class SelfieStartedDto extends createZodDto(selfieStartedSchema) {}
class PhoneChangedDto extends createZodDto(phoneChangedSchema) {}

@ApiTags('auth')
@Controller('api/v1/auth')
export class RecoveryController {
  constructor(
    private readonly recovery: Recovery,
    private readonly resolver: AccessActorResolver,
    private readonly tokens: Tokens,
    private readonly crypto: Crypto,
    private readonly clock: Clock,
  ) {}

  @Post('phone-change')
  @Public()
  @IdempotencyExempt(
    'constant response; a repeat supersedes the open challenge (access spec §11.1)',
  )
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'requestPhoneChange',
    summary:
      'Send a code to a new number by WhatsApp: phone change when signed in, recovery with the old number when not',
  })
  @ApiOkResponse({ type: OtpChallengeDto })
  async phoneChange(
    @Body() body: PhoneChangeRequestDto,
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<OtpChallenge> {
    // A sent token must be a valid user session (a bad one is refused, not treated as logged out).
    let userId: string | null = null;
    if (req.headers.authorization !== undefined) {
      const actor = await this.resolver.resolve(req);
      if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
      RequestContext.setActor(actor);
      userId = actor.id;
    }
    const started = performance.now();
    try {
      const device = deviceId(req, res, () => this.crypto.randomToken(16));
      return await this.recovery.requestPhoneChange(body, userId, {
        ipHmac: this.crypto.blindIndex('RATE_LIMIT', clientIp(req)),
        deviceHash: this.crypto.blindIndex('RATE_LIMIT', device),
      });
    } finally {
      // Constant minimum duration for every outcome (§4.1, §11.1 "as /auth/otp").
      const left = OTP_REQUEST_MIN_MS - (performance.now() - started);
      if (left > 0) await sleep(left);
    }
  }

  @Post('recovery/selfie')
  @Public()
  @IdempotencyExempt('one SUBMIT per step token (access spec §11.1)')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'recoverySelfie',
    summary:
      'The selfie step: START a re-match session, then SUBMIT its result (recycled number, recovery, phone change)',
  })
  @ApiExtraModels(SelfieStartedDto, SessionResponseDto, PhoneChangedDto)
  @ApiOkResponse({
    description:
      'START: the selfie session. SUBMIT: signed in (recycled number) or the number changed (recovery, phone change).',
    schema: {
      oneOf: [
        { $ref: '#/components/schemas/SelfieStarted' },
        { $ref: '#/components/schemas/Session' },
        { $ref: '#/components/schemas/PhoneChanged' },
      ],
    },
  })
  async selfie(
    @Body() body: RecoverySelfieRequestDto,
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<RecoverySelfieResponse> {
    if (body.action === 'START') return this.recovery.startSelfie(body.stepToken, clientIp(req));
    const outcome = await this.recovery.submitSelfie(
      {
        stepToken: body.stepToken,
        providerSessionRef: body.providerSessionRef ?? '',
        phone: body.phone,
      },
      clientMeta(req),
    );
    if (outcome.result === 'PHONE_CHANGED') {
      // Every session of the account was revoked; this device signs in again with the new number.
      clearRefreshCookie(res);
      return { result: 'PHONE_CHANGED' };
    }
    return sessionResponse(outcome, this.tokens, this.clock, res);
  }
}
