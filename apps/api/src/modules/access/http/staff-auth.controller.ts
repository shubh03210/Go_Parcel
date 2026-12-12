// Staff sign-in and session routes on the admin surface (access spec §6.1, §6.2, §11.2; ADMIN-001; arch §9.4).
// Only the admin host forwards `/api/v1/admin/*`, and the ActorResolver accepts only staff tokens there.
// - POST /api/v1/admin/auth/otp, /verify, /totp-enrolment — public, idempotency-exempt (access spec OP-1).
// - POST /api/v1/admin/auth/refresh — the `gp_srt` cookie authenticates; rotation is the guard; same-host Origin.
// - POST /api/v1/admin/auth/logout, GET /api/v1/admin/me — any signed-in staff member (`@StaffSession()`, OP-2).
import type { ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type AccessToken,
  accessTokenSchema,
  OTP_REQUEST_MIN_MS,
  REFRESH_IP_RATE_LIMIT,
  type StaffMe,
  staffMeSchema,
  type StaffOtpChallenge,
  staffOtpChallengeSchema,
  staffOtpRequestSchema,
  type StaffSessionResponse,
  staffSessionSchema,
  staffTotpEnrolmentRequiredSchema,
  staffTotpEnrolmentRequestSchema,
  type StaffVerifyResponse,
  staffVerifyRequestSchema,
} from '@goparcel/contracts';
import { Body, Controller, Get, Header, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Public, StaffSession } from '../../../platform/authz/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { IdempotencyExempt } from '../../../platform/idempotency/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { resolvedSessionOf } from '../application/access-actor-resolver.js';
import type { OpenSession } from '../application/sessions.js';
import { Sessions } from '../application/sessions.js';
import { StaffAdmin } from '../application/staff-admin.js';
import { StaffLogin } from '../application/staff-login.js';
import { Tokens } from '../application/tokens.js';
import { clientIp } from './device-cookie.js';
import {
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
  STAFF_REFRESH_COOKIE,
} from './refresh-cookie.js';
import { clientMeta, type HttpRequest, originIsOwnHost } from './session.controller.js';

class StaffOtpRequestDto extends createZodDto(staffOtpRequestSchema) {}
class StaffOtpChallengeDto extends createZodDto(staffOtpChallengeSchema) {}
class StaffVerifyRequestDto extends createZodDto(staffVerifyRequestSchema) {}
class StaffTotpEnrolmentRequiredDto extends createZodDto(staffTotpEnrolmentRequiredSchema) {}
class StaffTotpEnrolmentRequestDto extends createZodDto(staffTotpEnrolmentRequestSchema) {}
class StaffSessionDto extends createZodDto(staffSessionSchema) {}
class AccessTokenDto extends createZodDto(accessTokenSchema) {}
class StaffMeDto extends createZodDto(staffMeSchema) {}

@ApiTags('admin-auth')
@Controller('api/v1/admin')
export class StaffAuthController {
  constructor(
    private readonly login: StaffLogin,
    private readonly admin: StaffAdmin,
    private readonly sessions: Sessions,
    private readonly tokens: Tokens,
    private readonly crypto: Crypto,
    private readonly rateLimiter: RateLimiter,
    private readonly clock: Clock,
  ) {}

  @Post('auth/otp')
  @Public()
  @IdempotencyExempt(
    'constant response; a repeat supersedes the open challenge (access spec §11.2)',
  )
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'requestStaffOtp',
    summary: 'Send a staff sign-in code by WhatsApp (same answer for every number)',
  })
  @ApiOkResponse({ type: StaffOtpChallengeDto })
  async requestOtp(
    @Body() body: StaffOtpRequestDto,
    @Req() req: HttpRequest,
  ): Promise<StaffOtpChallenge> {
    const started = performance.now();
    try {
      return await this.login.requestOtp(body.phone, clientIp(req));
    } finally {
      // Constant minimum duration for every outcome (access spec §4.1).
      const left = OTP_REQUEST_MIN_MS - (performance.now() - started);
      if (left > 0) await sleep(left);
    }
  }

  @Post('auth/verify')
  @Public()
  @IdempotencyExempt('the atomic consume of the challenge is the guard (access spec §11.2)')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'verifyStaffSignIn',
    summary: 'Verify the staff sign-in code and authenticator code',
  })
  @ApiExtraModels(StaffSessionDto, StaffTotpEnrolmentRequiredDto)
  @ApiOkResponse({
    description: 'A staff session, or the TOTP enrolment step (by `result`).',
    schema: {
      oneOf: [
        { $ref: '#/components/schemas/StaffSession' },
        { $ref: '#/components/schemas/StaffTotpEnrolmentRequired' },
      ],
    },
  })
  async verify(
    @Body() body: StaffVerifyRequestDto,
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<StaffVerifyResponse> {
    const result = await this.login.verify(body, clientMeta(req));
    if (result.kind === 'ENROL') {
      return {
        result: 'TOTP_ENROLMENT_REQUIRED',
        stepToken: result.stepToken,
        otpauthUri: result.otpauthUri,
      };
    }
    return this.signedIn(result.session, res);
  }

  @Post('auth/totp-enrolment')
  @Public()
  @IdempotencyExempt('one enrolment per step token; the TOTP step guard (access spec §11.2)')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'confirmStaffTotpEnrolment',
    summary: 'Confirm the first authenticator code and sign in',
  })
  @ApiOkResponse({ type: StaffSessionDto })
  async enrol(
    @Body() body: StaffTotpEnrolmentRequestDto,
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<StaffSessionResponse> {
    const session = await this.login.enrol(body.stepToken, body.totp, clientMeta(req));
    return this.signedIn(session, res);
  }

  @Post('auth/refresh')
  @Public()
  @IdempotencyExempt('the refresh-token rotation is the guard (access spec §11.2)')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'refreshStaffSession',
    summary: 'A new staff access token from the staff refresh cookie; the cookie is rotated',
  })
  @ApiOkResponse({ type: AccessTokenDto })
  async refresh(
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<AccessToken> {
    if (!originIsOwnHost(req)) throw new DomainError('UNAUTHENTICATED');
    const meta = clientMeta(req);
    const ipHmac = this.crypto.blindIndex('RATE_LIMIT', meta.ip).toString('hex');
    await this.rateLimiter.take(`refresh:ip:${ipHmac}`, REFRESH_IP_RATE_LIMIT);

    const token = readRefreshCookie(req, STAFF_REFRESH_COOKIE);
    const outcome =
      token === undefined
        ? ({ kind: 'REFUSED' } as const)
        : await this.sessions.refresh(token, 'STAFF', meta);
    if (outcome.kind !== 'ROTATED') {
      clearRefreshCookie(res, STAFF_REFRESH_COOKIE);
      throw new DomainError('UNAUTHENTICATED');
    }
    const { accessToken, expiresAt } = await this.signedIn(outcome.session, res);
    return { accessToken, expiresAt };
  }

  @Post('auth/logout')
  @StaffSession()
  @HttpCode(204)
  @ApiOperation({ operationId: 'staffLogout', summary: 'Sign the staff member out of this device' })
  @ApiNoContentResponse({ description: 'Signed out; the staff refresh cookie is cleared.' })
  async logout(
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    const session = resolvedSessionOf(req);
    if (session === undefined) throw new DomainError('UNAUTHENTICATED');
    await this.sessions.revokeFamily(session.familyId, 'LOGOUT');
    clearRefreshCookie(res, STAFF_REFRESH_COOKIE);
  }

  @Get('me')
  @StaffSession()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ operationId: 'getStaffMe', summary: 'The signed-in staff member and roles' })
  @ApiOkResponse({ type: StaffMeDto })
  async me(): Promise<StaffMe> {
    const actor = RequestContext.actor();
    if (actor?.type !== 'STAFF') throw new DomainError('UNAUTHENTICATED');
    const profile = await this.admin.profile(actor.id);
    return { id: profile.id, name: profile.name, roles: [...profile.roles] };
  }

  /** The staff access token (roles from active grants, §6.2) and the `gp_srt` cookie. */
  private async signedIn(session: OpenSession, res: ServerResponse): Promise<StaffSessionResponse> {
    const access = await this.tokens.signAccess({
      typ: 'staff',
      sub: session.subject.id,
      sid: session.sessionId,
      roles: session.roles ?? [],
    });
    setRefreshCookie(
      res,
      session.refreshToken,
      session.absoluteExpiresAt,
      this.clock.now(),
      STAFF_REFRESH_COOKIE,
    );
    return {
      result: 'SESSION',
      accessToken: access.token,
      expiresAt: access.expiresAt.toISOString(),
    };
  }
}
