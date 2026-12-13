// KYC of the signed-in user (access spec §8, §11.1, §11.3; KYC-001, KYC-003, PRIV-001):
// - POST /api/v1/kyc/sessions — start (or restart) verification; not for SUSPENDED accounts. Rate limit
//   `kyc:user` (10 per day) on top of the kernel write limit; needs an Idempotency-Key.
// - GET /api/v1/kyc/status — any status the guard serves, SUSPENDED included.
// The Stage A stub route lives in kyc-stub.controller.ts (registered in alpha with the stub adapter only, OP-16).
import {
  KYC_SESSION_USER_RATE_LIMIT,
  type KycSession,
  kycSessionRequestSchema,
  kycSessionSchema,
  type KycStatusResponse,
  kycStatusSchema,
} from '@goparcel/contracts';
import {
  Body,
  type CanActivate,
  Controller,
  Get,
  Header,
  HttpCode,
  Injectable,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../platform/authz/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { Kyc } from '../application/kyc.js';
import { AccountStatusGuard, ServesAccountStatus } from './account-status.guard.js';
import { clientIp } from './device-cookie.js';
import type { HttpRequest } from './session.controller.js';

class KycSessionRequestDto extends createZodDto(kycSessionRequestSchema) {}
class KycSessionDto extends createZodDto(kycSessionSchema) {}
class KycStatusDto extends createZodDto(kycStatusSchema) {}

export function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/**
 * `kyc:user:<userId>` (access spec §4.6): taken in its own short transaction before the request's transaction
 * (platform spec §7.5), after the account-status guard, so a refused status spends no token.
 */
@Injectable()
export class KycSessionRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(): Promise<boolean> {
    await this.rateLimiter.take(`kyc:user:${userId()}`, KYC_SESSION_USER_RATE_LIMIT);
    return true;
  }
}

@ApiTags('kyc')
@Controller('api/v1/kyc')
@UseGuards(AccountStatusGuard)
export class KycController {
  constructor(private readonly kyc: Kyc) {}

  @Post('sessions')
  @User()
  @UseGuards(KycSessionRateLimit)
  @HttpCode(201)
  @ApiOperation({
    operationId: 'startKycSession',
    summary:
      'Start identity verification: records the KYC purpose notice and returns where the provider flow continues',
  })
  @ApiCreatedResponse({ type: KycSessionDto })
  start(@Body() body: KycSessionRequestDto, @Req() req: HttpRequest): Promise<KycSession> {
    return this.kyc.startSession(userId(), body, clientIp(req));
  }

  @Get('status')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ operationId: 'getKycStatus', summary: 'Identity verification status' })
  @ApiOkResponse({ type: KycStatusDto })
  status(): Promise<KycStatusResponse> {
    return this.kyc.status(userId());
  }
}
