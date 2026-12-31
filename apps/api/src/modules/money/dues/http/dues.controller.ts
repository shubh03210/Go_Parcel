// The person's dues (money spec §10.2, §10.3, §15; PAY-009, PAY-010; P5-07). User routes behind the access route
// guard; both serve SUSPENDED (and RESTRICTED) users, who must be able to pay (App Flow §3.3, PD-58). The mutation takes
// the kernel write limit, `DUES_LINK_RATE_LIMIT` and an Idempotency-Key (a 4xx is stored and replayed).
//   GET  /api/v1/me/dues                 totals, the outstanding items and the open link (§10.2 `getSummary`)
//   POST /api/v1/me/dues/payment-link    one open link for the whole outstanding amount: 201 new, 200 reused (§10.3);
//                                        NO_DUES_OWED, PAYMENT_UNAVAILABLE (503), RATE_LIMITED
import {
  DUES_LINK_RATE_LIMIT,
  type DuesLinkResponse,
  duesLinkResponseSchema,
  type DuesSummaryResponse,
  duesSummarySchema,
} from '@goparcel/contracts';
import {
  type CanActivate,
  Controller,
  Get,
  Header,
  Injectable,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Idempotency } from '../../../../platform/idempotency/index.js';
import { RateLimiter } from '../../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { AccountStatusGuard, ServesAccountStatus } from '../../../access/contracts/index.js';
import { DuesLinks } from '../application/dues-links.js';
import { DuesReads } from '../application/dues-reads.js';

class DuesSummaryDto extends createZodDto(duesSummarySchema) {}
class DuesLinkDto extends createZodDto(duesLinkResponseSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/** `dues-link:user:<id>` (money spec §10.3 step 4; `DUES_LINK_RATE_LIMIT`), in its own transaction before the command. */
@Injectable()
export class DuesLinkRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(): Promise<boolean> {
    await this.rateLimiter.take(`dues-link:user:${userId().toLowerCase()}`, DUES_LINK_RATE_LIMIT);
    return true;
  }
}

@ApiTags('money')
@Controller('api/v1/me/dues')
@UseGuards(AccountStatusGuard)
export class DuesController {
  constructor(
    private readonly reads: DuesReads,
    private readonly links: DuesLinks,
  ) {}

  @Get()
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getMyDues',
    summary:
      'The viewer’s dues: totals by role (written-off included), the outstanding items oldest first and the open payment link',
  })
  @ApiOkResponse({ type: DuesSummaryDto })
  get(): Promise<DuesSummaryResponse> {
    return this.reads.getSummary(userId());
  }

  @Post('payment-link')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @UseGuards(DuesLinkRateLimit)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'createDuesPaymentLink',
    summary:
      'A payment link for everything owed (201), or the open one when nothing changed (200). NO_DUES_OWED when nothing is owed, PAYMENT_UNAVAILABLE (503) when the provider cannot be reached',
  })
  @ApiCreatedResponse({ type: DuesLinkDto, description: 'A new payment link.' })
  @ApiOkResponse({ type: DuesLinkDto, description: 'The open payment link, reused.' })
  async createLink(): Promise<DuesLinkResponse> {
    const { created, view } = await this.links.request(userId());
    if (!created) Idempotency.respondWith(200);
    return view;
  }
}
