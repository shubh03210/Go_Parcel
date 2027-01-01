// Handover codes (custody spec §5, §14; HAND-004; arch §8.9, §9.5; P6-02). User routes behind the access route guard.
// The mutation takes the kernel write limit and an Idempotency-Key (a 4xx is stored and replayed); the OTP step also
// takes the access `otp-verify` limit. Not the sender of the delivery → NOT_FOUND.
//   POST /api/v1/deliveries/{id}/codes/{stage}/regenerate   {} → 202 OTP sent; { otpId, otpCode } → 200 new codes.
//        REGENERATE_NOT_ALLOWED, REGEN_LIMIT_REACHED, OTP_*, OTP_NOT_SENT, STATE_CONFLICT, NOT_FOUND
//   GET  /api/v1/deliveries/{id}/codes/{stage}   (P6-03, §5.2) the viewer's own code, no-store, serves SUSPENDED,
//        `CODE_DISPLAY_RATE_LIMIT` per viewer. NOT_FOUND, STATE_CONFLICT (NOT_YET, VERIFIED, CLOSED)
import {
  CODE_DISPLAY_RATE_LIMIT,
  type HandoverCodeDisplay,
  handoverCodeDisplaySchema,
  type CodeRegenerated,
  codeRegeneratedSchema,
  codeRegenerateOtpSentSchema,
  type CodeRegenerateOtpSent,
  codeRegenerateSchema,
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
import { ApiAcceptedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../platform/authz/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import {
  AccessOtp,
  AccountStatusGuard,
  ServesAccountStatus,
} from '../../access/contracts/index.js';
import { CodeDisplay } from '../application/code-display.js';
import { CodeRegeneration } from '../application/regenerate.js';

class CodeRegenerateDto extends createZodDto(codeRegenerateSchema) {}
class CodeRegenerateOtpSentDto extends createZodDto(codeRegenerateOtpSentSchema) {}
class CodeRegeneratedDto extends createZodDto(codeRegeneratedSchema) {}
class HandoverCodeDisplayDto extends createZodDto(handoverCodeDisplaySchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/** The access `otp-verify` limit (custody spec §14 "write + otp-verify"), per client IP, on the OTP step only. */
@Injectable()
export class RegenerateVerifyRateLimit implements CanActivate {
  constructor(private readonly otp: AccessOtp) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      ip?: string;
      socket?: { remoteAddress?: string };
      body?: { otpId?: unknown };
    }>();
    if (req.body?.otpId !== undefined) {
      await this.otp.takeVerifyLimit(req.ip ?? req.socket?.remoteAddress ?? 'unknown');
    }
    return true;
  }
}

/** `code-display:user:<id>` (custody spec §14, §20; `CODE_DISPLAY_RATE_LIMIT`), taken before the read. */
@Injectable()
export class CodeDisplayRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(): Promise<boolean> {
    await this.rateLimiter.take(
      `code-display:user:${userId().toLowerCase()}`,
      CODE_DISPLAY_RATE_LIMIT,
    );
    return true;
  }
}

@ApiTags('custody')
@Controller('api/v1/deliveries')
@UseGuards(AccountStatusGuard)
export class HandoverCodesController {
  constructor(
    private readonly regeneration: CodeRegeneration,
    private readonly display: CodeDisplay,
  ) {}

  @Get(':id/codes/:stage')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @UseGuards(CodeDisplayRateLimit)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getHandoverCode',
    summary:
      "The viewer's own handover code of a stage, from the seat reveal until the handover is verified (never stored)",
  })
  @ApiOkResponse({ type: HandoverCodeDisplayDto })
  getCode(@Param('id') id: string, @Param('stage') stage: string): Promise<HandoverCodeDisplay> {
    return this.display.forUser(userId(), id, stage);
  }

  @Post(':id/codes/:stage/regenerate')
  @User()
  @UseGuards(RegenerateVerifyRateLimit)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'regenerateHandoverCodes',
    summary:
      'The sender asks for new codes of a locked-out PICKUP or RETURN handover: {} sends a WhatsApp code (202); the code replaces both handover codes (200)',
  })
  @ApiAcceptedResponse({
    type: CodeRegenerateOtpSentDto,
    description: 'A WhatsApp code was sent to the sender.',
  })
  @ApiOkResponse({ type: CodeRegeneratedDto, description: 'Both codes were replaced.' })
  regenerate(
    @Param('id') id: string,
    @Param('stage') stage: string,
    @Body() body: CodeRegenerateDto,
  ): Promise<CodeRegenerateOtpSent | CodeRegenerated> {
    return this.regeneration.regenerate(userId(), id, stage, body);
  }
}
