// User sign-in and session routes (access spec §4.2, §4.3, §5, §11.1; AUTH-002, AUTH-003):
// - POST /api/v1/auth/otp/verify — public, idempotency-exempt: the atomic consume is the guard (OP-1).
// - POST /api/v1/auth/refresh — the refresh cookie authenticates; exempt: rotation is the guard. The one
//   cookie-authenticated mutation, so it also requires `Origin` (when sent) to be this host (§5.2).
// - POST /api/v1/auth/logout, /logout-all — a signed-in user in any status, with an Idempotency-Key.
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  type AccessToken,
  accessTokenSchema,
  otpVerifyRequestSchema,
  REFRESH_IP_RATE_LIMIT,
  type SessionResponse,
  sessionResponseSchema,
} from '@goparcel/contracts';
import { Body, Controller, Header, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Public, User } from '../../../platform/authz/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { IdempotencyExempt } from '../../../platform/idempotency/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { resolvedSessionOf } from '../application/access-actor-resolver.js';
import { Login } from '../application/login.js';
import { type ClientMeta, Sessions } from '../application/sessions.js';
import { Tokens } from '../application/tokens.js';
import { AccountStatusGuard, ServesAccountStatus } from './account-status.guard.js';
import { clientIp } from './device-cookie.js';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './refresh-cookie.js';

class OtpVerifyRequestDto extends createZodDto(otpVerifyRequestSchema) {}
class SessionResponseDto extends createZodDto(sessionResponseSchema) {}
class AccessTokenDto extends createZodDto(accessTokenSchema) {}

export type HttpRequest = IncomingMessage & { readonly ip?: string; readonly host?: string };

export function clientMeta(req: HttpRequest): ClientMeta {
  const ua = req.headers['user-agent'];
  return { ip: clientIp(req), userAgent: typeof ua === 'string' ? ua : undefined };
}

/**
 * §5.2 origin check: a browser's `Origin`, when sent, must name this host. Behind the web proxy the host is the
 * one the browser used (Express `req.host` reads X-Forwarded-Host from trusted proxies, TRUST_PROXY_HOPS).
 */
export function originIsOwnHost(req: HttpRequest): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  const host = req.host ?? req.headers.host;
  if (typeof host !== 'string' || origin === 'null') return false;
  try {
    return new URL(origin).host === host.toLowerCase();
  } catch {
    return false;
  }
}

@ApiTags('auth')
@Controller('api/v1/auth')
@UseGuards(AccountStatusGuard)
export class SessionController {
  constructor(
    private readonly login: Login,
    private readonly sessions: Sessions,
    private readonly tokens: Tokens,
    private readonly crypto: Crypto,
    private readonly rateLimiter: RateLimiter,
    private readonly clock: Clock,
  ) {}

  @Post('otp/verify')
  @Public()
  @IdempotencyExempt('the atomic consume of the challenge is the guard (access spec §11.1)')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'verifyOtp',
    summary: 'Verify a sign-in code: signs in, creating the account for a new number',
  })
  @ApiOkResponse({ type: SessionResponseDto })
  async verify(
    @Body() body: OtpVerifyRequestDto,
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<SessionResponse> {
    const result = await this.login.verify(body, clientMeta(req));
    const { session } = result;
    const access = await this.tokens.signAccess({
      typ: 'user',
      sub: session.subject.id,
      sid: session.sessionId,
    });
    setRefreshCookie(res, session.refreshToken, session.absoluteExpiresAt, this.clock.now());
    return {
      result: 'SESSION',
      accessToken: access.token,
      expiresAt: access.expiresAt.toISOString(),
      isNew: result.isNew,
      needsProfile: result.needsProfile,
      reconsent: [...result.reconsent],
      status: result.status,
    };
  }

  @Post('refresh')
  @Public()
  @IdempotencyExempt('the refresh-token rotation is the guard (access spec §11.1)')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'refreshSession',
    summary: 'A new access token from the refresh cookie; the cookie is rotated',
  })
  @ApiOkResponse({ type: AccessTokenDto })
  async refresh(
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<AccessToken> {
    // A cross-site request never touches the session (and does not clear the cookie either).
    if (!originIsOwnHost(req)) throw new DomainError('UNAUTHENTICATED');
    const meta = clientMeta(req);
    const ipHmac = this.crypto.blindIndex('RATE_LIMIT', meta.ip).toString('hex');
    await this.rateLimiter.take(`refresh:ip:${ipHmac}`, REFRESH_IP_RATE_LIMIT);

    const token = readRefreshCookie(req);
    const outcome =
      token === undefined
        ? ({ kind: 'REFUSED' } as const)
        : await this.sessions.refresh(token, 'USER', meta);
    if (outcome.kind !== 'ROTATED') {
      clearRefreshCookie(res);
      throw new DomainError('UNAUTHENTICATED');
    }
    const { session } = outcome;
    const access = await this.tokens.signAccess({
      typ: 'user',
      sub: session.subject.id,
      sid: session.sessionId,
    });
    setRefreshCookie(res, session.refreshToken, session.absoluteExpiresAt, this.clock.now());
    return { accessToken: access.token, expiresAt: access.expiresAt.toISOString() };
  }

  @Post('logout')
  @User()
  @ServesAccountStatus('SUSPENDED', 'PENDING_DELETION')
  @HttpCode(204)
  @ApiOperation({ operationId: 'logout', summary: 'Sign out of this device' })
  @ApiNoContentResponse({ description: 'Signed out; the refresh cookie is cleared.' })
  async logout(
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    const session = resolvedSessionOf(req);
    if (session === undefined) throw new DomainError('UNAUTHENTICATED');
    await this.sessions.revokeFamily(session.familyId, 'LOGOUT');
    clearRefreshCookie(res);
  }

  @Post('logout-all')
  @User()
  @ServesAccountStatus('SUSPENDED', 'PENDING_DELETION')
  @HttpCode(204)
  @ApiOperation({ operationId: 'logoutAll', summary: 'Sign out of every device' })
  @ApiNoContentResponse({ description: 'Every session revoked; the refresh cookie is cleared.' })
  async logoutAll(
    @Req() req: HttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    const actor = RequestContext.actor();
    if (actor?.type !== 'USER' || resolvedSessionOf(req) === undefined) {
      throw new DomainError('UNAUTHENTICATED');
    }
    await this.sessions.revokeAll({ type: 'USER', id: actor.id }, 'LOGOUT_ALL');
    clearRefreshCookie(res);
  }
}
