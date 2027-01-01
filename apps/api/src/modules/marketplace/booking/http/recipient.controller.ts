// Recipient routes hosted by marketplace (custody spec §10.3, §14, OP-15; HAND-006, PD-12; P6-07). The page view needs
// booking facts and the delivery runs the shared handover use case, so both live here; custody owns the link, the
// session and the OTP routes (`modules/custody/http/recipient.controller.ts`). Every answer: `Cache-Control:
// no-store`, `Referrer-Policy: no-referrer`.
//   GET  /api/v1/recipient/{token}           `@Recipient({ optional })`: UNAVAILABLE | OTP_REQUIRED | READY (never 404,
//                                             so the page can render a generic "link not available")
//   POST /api/v1/recipient/{token}/deliver   session; { code, claimedAt? } → 200 — the recipient enters the traveler's
//                                             code (submitter COUNTERPARTY, actor RECIPIENT); `HANDOVER_SUBMIT_RATE_LIMIT`
//                                             per delivery. CODE_INVALID, CODE_LOCKED, CASH_NOT_CONFIRMED, STATE_CONFLICT
import type { IncomingMessage } from 'node:http';
import {
  HANDOVER_SUBMIT_RATE_LIMIT,
  type HandoverResult,
  handoverResultSchema,
  handoverSubmitSchema,
  type RecipientView,
  recipientViewSchema,
} from '@goparcel/contracts';
import {
  Body,
  type CanActivate,
  Controller,
  Get,
  Header,
  HttpCode,
  Injectable,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Recipient } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RateLimiter } from '../../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import {
  recipientSessionCookie,
  RecipientSessionGuard,
  recipientSessionOf,
} from '../../../custody/contracts/index.js';
import { HandoverUseCases } from '../application/handovers.js';
import { RecipientViews } from '../application/recipient-view.js';

class RecipientViewDto extends createZodDto(recipientViewSchema) {}
class HandoverSubmitDto extends createZodDto(handoverSubmitSchema) {}
class HandoverResultDto extends createZodDto(handoverResultSchema) {}

/** `handover:delivery:<id>` for the recipient's delivery (the same bucket as the traveler's submissions). */
@Injectable()
export class RecipientDeliverRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(): Promise<boolean> {
    const actor = RequestContext.actor();
    if (actor?.type !== 'RECIPIENT') throw new DomainError('NOT_FOUND');
    await this.rateLimiter.take(`handover:delivery:${actor.id}`, HANDOVER_SUBMIT_RATE_LIMIT);
    return true;
  }
}

@ApiTags('marketplace')
@Controller('api/v1/recipient')
export class RecipientViewController {
  constructor(
    private readonly views: RecipientViews,
    private readonly handovers: HandoverUseCases,
  ) {}

  @Get(':token')
  @Recipient({ optional: true })
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiParam({ name: 'token', description: 'The recipient link token (43 characters)' })
  @ApiOperation({
    operationId: 'getRecipientView',
    summary:
      'The recipient page: link unavailable, OTP required on this device, or the delivery (stop, seat after reveal, COD amount, status)',
  })
  @ApiOkResponse({ type: RecipientViewDto })
  view(@Param('token') token: string, @Req() req: IncomingMessage): Promise<RecipientView> {
    return this.views.view(RequestContext.actor(), token, recipientSessionCookie(req));
  }

  @Post(':token/deliver')
  @Recipient()
  @UseGuards(RecipientSessionGuard, RecipientDeliverRateLimit)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiParam({ name: 'token', description: 'The recipient link token (43 characters)' })
  @ApiOperation({
    operationId: 'recordRecipientDelivery',
    summary: "Delivery from the recipient's side: the recipient enters the traveler's code",
  })
  @ApiOkResponse({ type: HandoverResultDto })
  deliver(@Req() req: IncomingMessage, @Body() body: HandoverSubmitDto): Promise<HandoverResult> {
    return this.handovers.recordDeliveryByRecipient(recipientSessionOf(req).deliveryId, body);
  }
}
