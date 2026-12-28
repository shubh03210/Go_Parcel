// Parcel routes of the sender (shipments spec §9; SHIP-001 … SHIP-006; P3-06). All are user routes behind the access
// route guard (SUSPENDED → ACCOUNT_SUSPENDED) except the owner reads and publish, which serve
// SUSPENDED: publish so that the use case reports `DUES_BLOCKED` before the account status (OP-5). Mutations take
// the kernel write limit and need an Idempotency-Key. Another user's parcel → NOT_FOUND.
//   GET   /api/v1/shipment-categories             categories, prohibited names, size classes (OP-8)
//   POST  /api/v1/shipments                       create a DRAFT (201)
//   PATCH /api/v1/shipments/{id}                  autosave a DRAFT
//   POST  /api/v1/shipments/{id}/publish          declaration + publish gates (§5)
//   POST  /api/v1/shipments/{id}/withdraw         OPEN → DRAFT (§6.1)
//   POST  /api/v1/shipments/{id}/cancel           DRAFT/OPEN → CANCELLED (§6.2, "Delete draft")
//   GET   /api/v1/shipments, GET /api/v1/shipments/{id}   own parcels (§4.2)
//   GET   /api/v1/shipments/{id}/estimate         draft estimate from the city-pair distance (§8.4; P3-07), rate limit
//                                                 `estimate:user` (ESTIMATE_RATE_LIMIT)
import type { IncomingMessage } from 'node:http';
import {
  ESTIMATE_RATE_LIMIT,
  type ShipmentCancelResponse,
  shipmentCancelSchema,
  type ShipmentCategoriesResponse,
  shipmentCategoriesSchema,
  shipmentDraftRequestSchema,
  type ShipmentEstimateResponse,
  shipmentEstimateSchema,
  type ShipmentListResponse,
  shipmentListQuerySchema,
  shipmentListSchema,
  shipmentPublishRequestSchema,
  type ShipmentPublishResponse,
  shipmentPublishSchema,
  type ShipmentResponse,
  shipmentSchema,
  type ShipmentWithdrawResponse,
  shipmentWithdrawSchema,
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
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RateLimiter } from '../../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { AccountStatusGuard, ServesAccountStatus } from '../../../access/contracts/index.js';
import { ShipmentEstimates } from '../../pricing/application/estimate.js';
import { ShipmentDrafts } from '../application/drafts.js';
import { ShipmentLifecycle } from '../application/lifecycle.js';
import { ShipmentPublisher } from '../application/publish.js';
import { ShipmentReads } from '../application/shipment-reads.js';

class ShipmentDraftRequestDto extends createZodDto(shipmentDraftRequestSchema) {}
class ShipmentDto extends createZodDto(shipmentSchema) {}
class ShipmentListQueryDto extends createZodDto(shipmentListQuerySchema) {}
class ShipmentListDto extends createZodDto(shipmentListSchema) {}
class ShipmentPublishRequestDto extends createZodDto(shipmentPublishRequestSchema) {}
class ShipmentPublishDto extends createZodDto(shipmentPublishSchema) {}
class ShipmentWithdrawDto extends createZodDto(shipmentWithdrawSchema) {}
class ShipmentCancelDto extends createZodDto(shipmentCancelSchema) {}
class ShipmentCategoriesDto extends createZodDto(shipmentCategoriesSchema) {}
class ShipmentEstimateDto extends createZodDto(shipmentEstimateSchema) {}

type HttpRequest = IncomingMessage & { readonly ip?: string };

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/** The client address as Express resolves it behind the trusted proxies (arch §9.4). */
function clientIp(req: HttpRequest): string | null {
  return req.ip ?? req.socket.remoteAddress ?? null;
}

/** `estimate:user:<userId>` (§9; ESTIMATE_RATE_LIMIT), in its own short transaction, after the account guard. */
@Injectable()
export class EstimateRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(): Promise<boolean> {
    await this.rateLimiter.take(`estimate:user:${userId()}`, ESTIMATE_RATE_LIMIT);
    return true;
  }
}

@ApiTags('shipments')
@Controller('api/v1/shipment-categories')
@UseGuards(AccountStatusGuard)
export class ShipmentCategoriesController {
  constructor(private readonly reads: ShipmentReads) {}

  @Get()
  @User()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listShipmentCategories',
    summary:
      'Selectable parcel categories, the prohibited ones for the declaration, and the size classes',
  })
  @ApiOkResponse({ type: ShipmentCategoriesDto })
  list(): Promise<ShipmentCategoriesResponse> {
    return this.reads.categories();
  }
}

@ApiTags('shipments')
@Controller('api/v1/shipments')
@UseGuards(AccountStatusGuard)
export class ShipmentsController {
  constructor(
    private readonly drafts: ShipmentDrafts,
    private readonly publisher: ShipmentPublisher,
    private readonly lifecycle: ShipmentLifecycle,
    private readonly reads: ShipmentReads,
    private readonly estimates: ShipmentEstimates,
  ) {}

  @Post()
  @User()
  @HttpCode(201)
  @ApiOperation({
    operationId: 'createShipment',
    summary: 'Start a parcel draft with any of its fields (autosave); no KYC needed',
  })
  @ApiCreatedResponse({ type: ShipmentDto })
  create(@Body() body: ShipmentDraftRequestDto): Promise<ShipmentResponse> {
    return this.drafts.create(userId(), body);
  }

  @Get()
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listShipments',
    summary: 'Own parcels, newest first; cancelled ones only with status=CANCELLED',
  })
  @ApiOkResponse({ type: ShipmentListDto })
  list(@Query() query: ShipmentListQueryDto): Promise<ShipmentListResponse> {
    return this.reads.list(userId(), query);
  }

  @Get(':id')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getShipment',
    summary: 'One own parcel with every field; the recipient decrypted for the owner',
  })
  @ApiOkResponse({ type: ShipmentDto })
  get(@Param('id') id: string): Promise<ShipmentResponse> {
    return this.reads.get(userId(), id);
  }

  @Get(':id/estimate')
  @User()
  @UseGuards(EstimateRateLimit)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getShipmentEstimate',
    summary:
      'Estimated price from the city-pair distance (not a quote); available false with a reason when there is none',
  })
  @ApiOkResponse({ type: ShipmentEstimateDto })
  estimate(@Param('id') id: string): Promise<ShipmentEstimateResponse> {
    return this.estimates.estimate(userId(), id);
  }

  @Patch(':id')
  @User()
  @ApiOperation({
    operationId: 'updateShipment',
    summary: 'Autosave a draft: any subset of the fields; an OPEN parcel is never edited',
  })
  @ApiOkResponse({ type: ShipmentDto })
  update(
    @Param('id') id: string,
    @Body() body: ShipmentDraftRequestDto,
  ): Promise<ShipmentResponse> {
    return this.drafts.update(userId(), id, body);
  }

  @Post(':id/publish')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'publishShipment',
    summary:
      'Sign the declaration and publish: dues, account, KYC, eligibility and switches are checked in that order',
  })
  @ApiOkResponse({ type: ShipmentPublishDto })
  publish(
    @Param('id') id: string,
    @Body() body: ShipmentPublishRequestDto,
    @Req() req: HttpRequest,
  ): Promise<ShipmentPublishResponse> {
    return this.publisher.publish(userId(), id, body, clientIp(req));
  }

  @Post(':id/withdraw')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'withdrawShipment',
    summary: 'Take an open parcel back to draft; publishing again needs a new declaration',
  })
  @ApiOkResponse({ type: ShipmentWithdrawDto })
  withdraw(@Param('id') id: string): Promise<ShipmentWithdrawResponse> {
    return this.lifecycle.withdrawOwn(userId(), id);
  }

  @Post(':id/cancel')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'cancelShipment',
    summary: 'Cancel a draft or open parcel ("Delete draft"); the record is kept as CANCELLED',
  })
  @ApiOkResponse({ type: ShipmentCancelDto })
  cancel(@Param('id') id: string): Promise<ShipmentCancelResponse> {
    return this.lifecycle.cancelOwn(userId(), id);
  }
}
