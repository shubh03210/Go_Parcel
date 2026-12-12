// The signed-in user's own account (access spec §7, §11.1, §11.3; USER-001, USER-002, PRIV-001):
// - GET /api/v1/me — any status the guard serves (SUSPENDED included); `Cache-Control: no-store`.
// - PATCH /api/v1/me — profile and `consents[]`; SUSPENDED and PENDING_DELETION may send `consents[]` only (the
//   use case re-checks the status under its lock).
// - GET, PATCH /api/v1/me/preferences — ACTIVE and RESTRICTED.
// Mutations need an Idempotency-Key and take the kernel write limit (platform spec §4, §7.5).
import {
  type Me,
  meSchema,
  meUpdateRequestSchema,
  type Preferences,
  preferencesSchema,
  preferencesUpdateRequestSchema,
} from '@goparcel/contracts';
import { Body, Controller, Get, Header, Patch, Req, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../platform/authz/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { Profile } from '../application/profile.js';
import { AccountStatusGuard, ServesAccountStatus } from './account-status.guard.js';
import { clientIp } from './device-cookie.js';
import type { HttpRequest } from './session.controller.js';

class MeDto extends createZodDto(meSchema) {}
class MeUpdateRequestDto extends createZodDto(meUpdateRequestSchema) {}
class PreferencesDto extends createZodDto(preferencesSchema) {}
class PreferencesUpdateRequestDto extends createZodDto(preferencesUpdateRequestSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

@ApiTags('me')
@Controller('api/v1/me')
@UseGuards(AccountStatusGuard)
export class MeController {
  constructor(private readonly profile: Profile) {}

  @Get()
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getMe',
    summary:
      'The signed-in user: status, restriction reasons, profile, preferences, KYC, re-consent',
  })
  @ApiOkResponse({ type: MeDto })
  me(): Promise<Me> {
    return this.profile.me(userId());
  }

  @Patch()
  @User()
  @ServesAccountStatus('SUSPENDED', 'PENDING_DELETION')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'updateMe',
    summary:
      'Change the profile, or accept changed legal texts (a suspended account may only accept texts)',
  })
  @ApiOkResponse({ type: MeDto })
  update(@Body() body: MeUpdateRequestDto, @Req() req: HttpRequest): Promise<Me> {
    return this.profile.update(userId(), body, clientIp(req));
  }

  @Get('preferences')
  @User()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ operationId: 'getPreferences', summary: 'Language and notification choices' })
  @ApiOkResponse({ type: PreferencesDto })
  preferences(): Promise<Preferences> {
    return this.profile.preferences(userId());
  }

  @Patch('preferences')
  @User()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'updatePreferences',
    summary: 'Change language or notification choices; opt-in changes are recorded as consents',
  })
  @ApiOkResponse({ type: PreferencesDto })
  updatePreferences(
    @Body() body: PreferencesUpdateRequestDto,
    @Req() req: HttpRequest,
  ): Promise<Preferences> {
    return this.profile.updatePreferences(userId(), body, clientIp(req));
  }
}
