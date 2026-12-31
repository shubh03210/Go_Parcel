// Payout accounts (money spec §12.1, §15; KYC-004, PD-13, PD-56, PD-59; P5-08). User routes behind the access route
// guard; all serve SUSPENDED (and RESTRICTED) users (App Flow §3.3: `/money/payout-account` is always reachable). The
// mutations take the kernel write limit and an Idempotency-Key (a 4xx is stored and replayed); the start also takes
// `BENEFICIARY_RATE_LIMIT`, the verify the access `otp-verify` limit.
//   GET  /api/v1/me/beneficiaries               the verified and pending accounts (masked) and the hold
//   POST /api/v1/me/beneficiaries               201: PENDING + WhatsApp OTP + selfie re-match; VALIDATION_FAILED,
//                                                KYC_REQUIRED, OTP_NOT_SENT, KYC_UNAVAILABLE, RATE_LIMITED
//   POST /api/v1/me/beneficiaries/{id}/verify   200 VERIFIED / 202 IN_REVIEW; OTP_*, SELFIE_MISMATCH,
//                                                BENEFICIARY_INVALID, PAYMENT_UNAVAILABLE (503), STATE_CONFLICT, NOT_FOUND
import {
  BENEFICIARY_RATE_LIMIT,
  type BeneficiariesResponse,
  beneficiariesSchema,
  beneficiaryStartResponseSchema,
  beneficiaryStartSchema,
  type BeneficiaryStartResponse,
  beneficiaryVerifyResponseSchema,
  beneficiaryVerifySchema,
  type BeneficiaryVerifyResponse,
} from '@goparcel/contracts';
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Header,
  HttpCode,
  Injectable,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Idempotency } from '../../../../platform/idempotency/index.js';
import { RateLimiter } from '../../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import {
  AccessOtp,
  AccountStatusGuard,
  ServesAccountStatus,
} from '../../../access/contracts/index.js';
import { Beneficiaries } from '../application/beneficiaries.js';
import { BeneficiaryReads } from '../application/beneficiary-reads.js';

class BeneficiaryStartDto extends createZodDto(beneficiaryStartSchema) {}
class BeneficiaryStartedDto extends createZodDto(beneficiaryStartResponseSchema) {}
class BeneficiaryVerifyDto extends createZodDto(beneficiaryVerifySchema) {}
class BeneficiaryVerifiedDto extends createZodDto(beneficiaryVerifyResponseSchema) {}
class BeneficiariesDto extends createZodDto(beneficiariesSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/** `beneficiary:user:<id>` (money spec §12.1; `BENEFICIARY_RATE_LIMIT`), in its own transaction before the command. */
@Injectable()
export class BeneficiaryRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(): Promise<boolean> {
    await this.rateLimiter.take(
      `beneficiary:user:${userId().toLowerCase()}`,
      BENEFICIARY_RATE_LIMIT,
    );
    return true;
  }
}

/** The access `otp-verify` limit (money spec §15 "write + otp-verify"), per client IP, before the verify. */
@Injectable()
export class BeneficiaryVerifyRateLimit implements CanActivate {
  constructor(private readonly otp: AccessOtp) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<{ ip?: string; socket?: { remoteAddress?: string } }>();
    await this.otp.takeVerifyLimit(req.ip ?? req.socket?.remoteAddress ?? 'unknown');
    return true;
  }
}

@ApiTags('money')
@Controller('api/v1/me/beneficiaries')
@UseGuards(AccountStatusGuard)
export class BeneficiariesController {
  constructor(
    private readonly beneficiaries: Beneficiaries,
    private readonly reads: BeneficiaryReads,
  ) {}

  @Get()
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getMyBeneficiaries',
    summary:
      'The viewer’s payout account: the verified one, a pending one (or in review) and the payout hold after a change — masked values only',
  })
  @ApiOkResponse({ type: BeneficiariesDto })
  get(): Promise<BeneficiariesResponse> {
    return this.reads.view(userId());
  }

  @Post()
  @User()
  @ServesAccountStatus('SUSPENDED')
  @UseGuards(BeneficiaryRateLimit)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'startBeneficiary',
    summary:
      'Starts adding a UPI ID or bank account: sends a WhatsApp code and starts the selfie re-match. KYC_REQUIRED without verified KYC',
  })
  @ApiCreatedResponse({ type: BeneficiaryStartedDto })
  start(@Body() body: BeneficiaryStartDto): Promise<BeneficiaryStartResponse> {
    return this.beneficiaries.start(userId(), body);
  }

  @Post(':id/verify')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @UseGuards(BeneficiaryVerifyRateLimit)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'verifyBeneficiary',
    summary:
      'The WhatsApp code and the selfie: the account is validated with the provider and becomes the payout account (200), or waits for an ops name review (202 IN_REVIEW)',
  })
  @ApiOkResponse({ type: BeneficiaryVerifiedDto, description: 'The account is verified.' })
  @ApiAcceptedResponse({
    type: BeneficiaryVerifiedDto,
    description: 'The name at the bank does not match; ops review it.',
  })
  async verify(
    @Param('id') id: string,
    @Body() body: BeneficiaryVerifyDto,
  ): Promise<BeneficiaryVerifyResponse> {
    const outcome = await this.beneficiaries.verify(userId(), id, body);
    if (outcome.status === 'IN_REVIEW') Idempotency.respondWith(202);
    return outcome;
  }
}
