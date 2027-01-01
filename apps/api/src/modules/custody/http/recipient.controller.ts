// Recipient routes hosted by custody (custody spec §10, §14, OP-15; arch §9.3; HAND-006, PD-12, PD-27; P6-07). Every
// route is `@Recipient()`: the kernel resolves the link through custody's `RecipientLinkResolver` (rate limit per IP,
// unknown or expired link → the generic `404 NOT_FOUND`). Session routes add `RecipientSessionGuard` (`gp_rs` bound to
// this link, else `401 UNAUTHENTICATED` → the page shows the OTP gate). Mutations take the kernel write limit (actor
// RECIPIENT = the delivery id) and an Idempotency-Key. Every answer: `Cache-Control: no-store`,
// `Referrer-Policy: no-referrer`.
//   POST /api/v1/recipient/{token}/otp                {} → 202 sent; { code } → 200 { state: READY } + Set-Cookie gp_rs
//   GET  /api/v1/recipient/{token}/codes              session; the DELIVERY counterparty code, only on an explicit tap
//   POST /api/v1/recipient/{token}/codes/regenerate   session; {} → 202; { otpId, otpCode } → 200 (after lockout)
//   POST /api/v1/recipient/{token}/handover-claim     session; { claimedAt? } → 201 (DELIVERY stage)
//   POST /api/v1/recipient/{token}/report             session; { type, description, claimedAmountPaise? } → 201
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CODE_DISPLAY_RATE_LIMIT,
  type CodeRegenerated,
  codeRegeneratedSchema,
  codeRegenerateOtpSentSchema,
  type CodeRegenerateOtpSent,
  codeRegenerateSchema,
  type HandoverClaimResult,
  handoverClaimResultSchema,
  type HandoverCodeDisplay,
  handoverCodeDisplaySchema,
  recipientHandoverClaimSchema,
  recipientOtpSchema,
  type RecipientOtpSent,
  recipientOtpSentSchema,
  type RecipientOtpVerified,
  recipientOtpVerifiedSchema,
  type RecipientReportResult,
  recipientReportResultSchema,
  recipientReportSchema,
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
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Recipient } from '../../../platform/authz/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Idempotency } from '../../../platform/idempotency/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import { AccessOtp } from '../../access/contracts/index.js';
import { CodeDisplay } from '../application/code-display.js';
import { OfflineHandovers } from '../application/offline.js';
import {
  cookieOf,
  recipientActor,
  recipientLinkOf,
  RecipientOtps,
  RecipientReports,
  type RecipientSession,
  RecipientSessions,
  tokenOfRequest,
} from '../application/recipient-access.js';
import { CodeRegeneration } from '../application/regenerate.js';
import type { DeliveryRow } from '../infrastructure/delivery.sql.js';

class RecipientOtpDto extends createZodDto(recipientOtpSchema) {}
class RecipientOtpSentDto extends createZodDto(recipientOtpSentSchema) {}
class RecipientOtpVerifiedDto extends createZodDto(recipientOtpVerifiedSchema) {}
class HandoverCodeDisplayDto extends createZodDto(handoverCodeDisplaySchema) {}
class CodeRegenerateDto extends createZodDto(codeRegenerateSchema) {}
class CodeRegenerateOtpSentDto extends createZodDto(codeRegenerateOtpSentSchema) {}
class CodeRegeneratedDto extends createZodDto(codeRegeneratedSchema) {}
class RecipientHandoverClaimDto extends createZodDto(recipientHandoverClaimSchema) {}
class HandoverClaimResultDto extends createZodDto(handoverClaimResultSchema) {}
class RecipientReportDto extends createZodDto(recipientReportSchema) {}
class RecipientReportResultDto extends createZodDto(recipientReportResultSchema) {}

type Request = IncomingMessage & { ip?: string; body?: Record<string, unknown> };

const sessions = new WeakMap<IncomingMessage, RecipientSession>();

/** The session `RecipientSessionGuard` accepted for this request. */
export function recipientSessionOf(req: IncomingMessage): RecipientSession {
  const session = sessions.get(req);
  if (session === undefined) throw new DomainError('UNAUTHENTICATED');
  return session;
}

/** The delivery the kernel resolved (`@Recipient()` ran first). */
function linkOf(req: IncomingMessage): DeliveryRow {
  const row = recipientLinkOf(req);
  if (row === undefined) throw new DomainError('NOT_FOUND');
  return row;
}

const ipOf = (req: Request): string => req.ip ?? req.socket.remoteAddress ?? 'unknown';

/**
 * The recipient session (custody spec §10.1, §18): the `gp_rs` cookie must name a live session of this link's delivery
 * (`RecipientAccess.resolve`), else `401 UNAUTHENTICATED`. Runs after the kernel guard, before idempotency, so a
 * refusal is never stored under the recipient's key.
 */
@Injectable()
export class RecipientSessionGuard implements CanActivate {
  constructor(private readonly recipientSessions: RecipientSessions) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const token = tokenOfRequest(req);
    const session =
      token === null ? null : await this.recipientSessions.resolve(token, cookieOf(req));
    const link = recipientLinkOf(req);
    if (session === null || link === undefined || session.deliveryId !== link.id) {
      throw new DomainError('UNAUTHENTICATED');
    }
    sessions.set(req, session);
    return true;
  }
}

/** The access `otp-verify` limit per client IP on the verify steps (`{ code }`, `{ otpId, otpCode }`). */
@Injectable()
export class RecipientOtpVerifyRateLimit implements CanActivate {
  constructor(private readonly otp: AccessOtp) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.body?.['code'] !== undefined || req.body?.['otpId'] !== undefined) {
      await this.otp.takeVerifyLimit(ipOf(req));
    }
    return true;
  }
}

/** `code-display:recipient:<deliveryId>` (`CODE_DISPLAY_RATE_LIMIT`, per viewer). */
@Injectable()
export class RecipientCodeDisplayRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const link = linkOf(context.switchToHttp().getRequest<Request>());
    await this.rateLimiter.take(`code-display:recipient:${link.id}`, CODE_DISPLAY_RATE_LIMIT);
    return true;
  }
}

/** `recipient-report:delivery:<id>` (`RECIPIENT_REPORT_RATE_LIMIT`). */
@Injectable()
export class RecipientReportRateLimit implements CanActivate {
  constructor(private readonly reports: RecipientReports) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    await this.reports.takeLimit(linkOf(context.switchToHttp().getRequest<Request>()).id);
    return true;
  }
}

@ApiTags('custody')
@Controller('api/v1/recipient')
@ApiParam({ name: 'token', description: 'The recipient link token (never logged)' })
export class RecipientController {
  constructor(
    private readonly db: Db,
    private readonly otps: RecipientOtps,
    private readonly recipientSessions: RecipientSessions,
    private readonly display: CodeDisplay,
    private readonly regeneration: CodeRegeneration,
    private readonly offline: OfflineHandovers,
    private readonly reports: RecipientReports,
  ) {}

  @Post(':token/otp')
  @Recipient()
  @UseGuards(RecipientOtpVerifyRateLimit)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    operationId: 'recipientOtp',
    summary:
      'Recipient OTP: {} sends a WhatsApp code to the recipient phone (202); { code } verifies it and opens a session on this device',
  })
  @ApiAcceptedResponse({ type: RecipientOtpSentDto })
  @ApiOkResponse({ type: RecipientOtpVerifiedDto })
  async otp(
    @Req() req: Request,
    @Res({ passthrough: true }) res: ServerResponse,
    @Body() body: RecipientOtpDto,
  ): Promise<RecipientOtpSent | RecipientOtpVerified> {
    const delivery = linkOf(req);
    if (body.code === undefined) {
      const sent = await this.db.detached(() => this.otps.issue(delivery, 'VIEW', ipOf(req)));
      Idempotency.respondWith(202);
      return {
        sent: true,
        resendAfterSeconds: sent.resendAfterSeconds,
        maskedPhone: sent.maskedPhone,
      };
    }
    await this.otps.consume(delivery.id, 'VIEW', null, body.code);
    const token = tokenOfRequest(req);
    if (token === null) throw new DomainError('NOT_FOUND');
    const ua = req.headers['user-agent'];
    res.appendHeader(
      'Set-Cookie',
      await this.recipientSessions.create(
        delivery.id,
        token,
        typeof ua === 'string' ? ua : undefined,
      ),
    );
    return { state: 'READY' };
  }

  @Get(':token/codes')
  @Recipient()
  @UseGuards(RecipientSessionGuard, RecipientCodeDisplayRateLimit)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    operationId: 'recipientCodes',
    summary: "The recipient's DELIVERY code, fetched only after a tap (never pre-fetched); logged",
  })
  @ApiOkResponse({ type: HandoverCodeDisplayDto })
  codes(@Req() req: Request): Promise<HandoverCodeDisplay> {
    return this.display.forRecipient(recipientSessionOf(req).deliveryId);
  }

  @Post(':token/codes/regenerate')
  @Recipient()
  @UseGuards(RecipientSessionGuard, RecipientOtpVerifyRateLimit)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    operationId: 'recipientRegenerateCodes',
    summary:
      'New DELIVERY codes after code entry locked out: {} sends a WhatsApp code to the recipient (202); { otpId, otpCode } replaces both codes (200)',
  })
  @ApiAcceptedResponse({ type: CodeRegenerateOtpSentDto })
  @ApiOkResponse({ type: CodeRegeneratedDto })
  regenerate(
    @Req() req: Request,
    @Body() body: CodeRegenerateDto,
  ): Promise<CodeRegenerateOtpSent | CodeRegenerated> {
    recipientSessionOf(req);
    return this.regeneration.regenerateForRecipient(linkOf(req), body, ipOf(req));
  }

  @Post(':token/handover-claim')
  @Recipient()
  @UseGuards(RecipientSessionGuard)
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    operationId: 'recipientClaimHandover',
    summary:
      '"Received — waiting for network": the recipient claims the DELIVERY handover (not custody)',
  })
  @ApiCreatedResponse({ type: HandoverClaimResultDto })
  async claim(
    @Req() req: Request,
    @Body() body: RecipientHandoverClaimDto,
  ): Promise<HandoverClaimResult> {
    const { deliveryId } = recipientSessionOf(req);
    const result = await this.offline.claim({
      deliveryId,
      stage: 'DELIVERY',
      party: 'RECIPIENT',
      ...(body.claimedAt === undefined ? {} : { claimedAt: new Date(body.claimedAt) }),
      actor: recipientActor(deliveryId),
    });
    return {
      claimId: result.claimId,
      deliveryId: result.deliveryId,
      stage: result.stage,
      party: result.party,
      claimedAt: result.claimedAt.toISOString(),
    };
  }

  @Post(':token/report')
  @Recipient()
  @UseGuards(RecipientSessionGuard, RecipientReportRateLimit)
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    operationId: 'recipientReport',
    summary:
      'The recipient reports a problem; a NOT_DELIVERED report only after the delivery deadline + grace (LOST_CLAIM_TOO_EARLY)',
  })
  @ApiCreatedResponse({ type: RecipientReportResultDto })
  report(@Req() req: Request, @Body() body: RecipientReportDto): Promise<RecipientReportResult> {
    const session = recipientSessionOf(req);
    return this.reports.submit(linkOf(req), session.sessionId, body);
  }
}
