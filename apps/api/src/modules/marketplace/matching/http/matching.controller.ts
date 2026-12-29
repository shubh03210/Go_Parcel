// Match lists (marketplace spec §4.4, §13.1; MATCH-001 … MATCH-003, MATCH-006; P4-02). User routes behind the access
// route guard (SUSPENDED → ACCOUNT_SUSPENDED); reads, so no Idempotency-Key and no write limit, but one rate-limit
// bucket for both lists, `match:user:<userId>` (MATCH_RATE_LIMIT). Another user's parcel or trip → NOT_FOUND.
//   GET /api/v1/shipments/{id}/matches       ?sort=arrival|rating|price&cursor=&resultKey=   the sender's view
//   GET /api/v1/trips/{id}/open-parcels      ?cursor=&resultKey=                             the traveler's view
// The paths sit under the shipments and network prefixes; the controllers are marketplace's (L6 reads L3/L4).
import {
  MATCH_RATE_LIMIT,
  type MatchListResponse,
  matchListQuerySchema,
  matchListSchema,
  type OpenParcelListResponse,
  openParcelListQuerySchema,
  openParcelListSchema,
} from '@goparcel/contracts';
import {
  type CanActivate,
  Controller,
  Get,
  Header,
  Injectable,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RateLimiter } from '../../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { AccountStatusGuard } from '../../../access/contracts/index.js';
import { MatchFinder } from '../application/matching.js';

class MatchListQueryDto extends createZodDto(matchListQuerySchema) {}
class MatchListDto extends createZodDto(matchListSchema) {}
class OpenParcelListQueryDto extends createZodDto(openParcelListQuerySchema) {}
class OpenParcelListDto extends createZodDto(openParcelListSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/** `match:user:<userId>` (§13.1; MATCH_RATE_LIMIT), in its own short transaction, after the account guard. */
@Injectable()
export class MatchRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(): Promise<boolean> {
    await this.rateLimiter.take(`match:user:${userId()}`, MATCH_RATE_LIMIT);
    return true;
  }
}

@ApiTags('marketplace')
@Controller('api/v1/shipments')
@UseGuards(AccountStatusGuard)
export class ShipmentMatchesController {
  constructor(private readonly finder: MatchFinder) {}

  @Get(':id/matches')
  @User()
  @UseGuards(MatchRateLimit)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listShipmentMatches',
    summary:
      'Trips that can carry the own OPEN parcel, one result per (trip, pickup stop, delivery stop) with its price; SERVICE_PAUSED when a switch hides every result',
  })
  @ApiOkResponse({ type: MatchListDto })
  matches(@Param('id') id: string, @Query() query: MatchListQueryDto): Promise<MatchListResponse> {
    return this.finder.forShipment(userId(), id, query);
  }
}

@ApiTags('marketplace')
@Controller('api/v1/trips')
@UseGuards(AccountStatusGuard)
export class TripOpenParcelsController {
  constructor(private readonly finder: MatchFinder) {}

  @Get(':id/open-parcels')
  @User()
  @UseGuards(MatchRateLimit)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listTripOpenParcels',
    summary:
      'OPEN parcels the own PUBLISHED trip can carry between two of its stops, with "You earn ₹X" and a declared-value band',
  })
  @ApiOkResponse({ type: OpenParcelListDto })
  openParcels(
    @Param('id') id: string,
    @Query() query: OpenParcelListQueryDto,
  ): Promise<OpenParcelListResponse> {
    return this.finder.forTrip(userId(), id, query);
  }
}
