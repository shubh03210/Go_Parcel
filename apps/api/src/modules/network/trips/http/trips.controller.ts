// Trip routes of the traveler (network spec §10.1; TRIP-001 … TRIP-005; P3-04). All are user routes behind the
// access route guard (SUSPENDED → ACCOUNT_SUSPENDED) except the owner reads, which also serve SUSPENDED (App Flow
// §3.3). Mutations take the kernel write limit and need an Idempotency-Key. Another user's trip → NOT_FOUND.
//   POST  /api/v1/trips                                   create a DRAFT (201)
//   PATCH /api/v1/trips/{id}                              autosave / edit
//   POST  /api/v1/trips/{id}/publish                      publish (§4.3)
//   POST  /api/v1/trips/{id}/ticket                       ticket upload URL (201)
//   POST  /api/v1/trips/{id}/ticket/{proofId}/complete    upload completed (OP-4)
//   POST  /api/v1/trips/{id}/cancel                       cancel with reason (§4.6)
//   POST  /api/v1/trips/{id}/delay                        delay with reason (§4.7)
//   GET   /api/v1/trips, GET /api/v1/trips/{id}           own trips (§4.8)
import {
  type TicketCompleteResponse,
  ticketCompleteRequestSchema,
  ticketCompleteSchema,
  type TicketUploadResponse,
  ticketUploadRequestSchema,
  ticketUploadSchema,
  type TripCancelResponse,
  tripCancelRequestSchema,
  tripCancelSchema,
  tripCreateRequestSchema,
  type TripDelayResponse,
  tripDelayRequestSchema,
  tripDelaySchema,
  type TripListResponse,
  tripListQuerySchema,
  tripListSchema,
  type TripPublishResponse,
  tripPublishSchema,
  type TripResponse,
  tripSchema,
  tripUpdateRequestSchema,
} from '@goparcel/contracts';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { AccountStatusGuard, ServesAccountStatus } from '../../../access/contracts/index.js';
import { TripPublisher } from '../application/publish.js';
import { TripTickets } from '../application/tickets.js';
import { TripReads } from '../application/trip-reads.js';
import { TripUserCommands } from '../application/user-commands.js';

class TripCreateRequestDto extends createZodDto(tripCreateRequestSchema) {}
class TripUpdateRequestDto extends createZodDto(tripUpdateRequestSchema) {}
class TripDto extends createZodDto(tripSchema) {}
class TripListQueryDto extends createZodDto(tripListQuerySchema) {}
class TripListDto extends createZodDto(tripListSchema) {}
class TripPublishDto extends createZodDto(tripPublishSchema) {}
class TicketUploadRequestDto extends createZodDto(ticketUploadRequestSchema) {}
class TicketUploadDto extends createZodDto(ticketUploadSchema) {}
class TicketCompleteRequestDto extends createZodDto(ticketCompleteRequestSchema) {}
class TicketCompleteDto extends createZodDto(ticketCompleteSchema) {}
class TripCancelRequestDto extends createZodDto(tripCancelRequestSchema) {}
class TripCancelDto extends createZodDto(tripCancelSchema) {}
class TripDelayRequestDto extends createZodDto(tripDelayRequestSchema) {}
class TripDelayDto extends createZodDto(tripDelaySchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

@ApiTags('network')
@Controller('api/v1/trips')
@UseGuards(AccountStatusGuard)
export class TripsController {
  constructor(
    private readonly commands: TripUserCommands,
    private readonly publisher: TripPublisher,
    private readonly tickets: TripTickets,
    private readonly reads: TripReads,
  ) {}

  @Post()
  @User()
  @HttpCode(201)
  @ApiOperation({
    operationId: 'createTrip',
    summary: 'Start a trip draft for a mode; needs the Travel Partner setup (rules accepted)',
  })
  @ApiCreatedResponse({ type: TripDto })
  create(@Body() body: TripCreateRequestDto): Promise<TripResponse> {
    return this.commands.create(userId(), body.mode);
  }

  @Get()
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ operationId: 'listTrips', summary: 'Own trips, newest first' })
  @ApiOkResponse({ type: TripListDto })
  list(@Query() query: TripListQueryDto): Promise<TripListResponse> {
    return this.reads.list(userId(), query);
  }

  @Get(':id')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getTrip',
    summary: 'One own trip; coach and seat for the owner, the PNR never (only pnrSet)',
  })
  @ApiOkResponse({ type: TripDto })
  get(@Param('id') id: string): Promise<TripResponse> {
    return this.reads.get(userId(), id);
  }

  @Patch(':id')
  @User()
  @ApiOperation({
    operationId: 'updateTrip',
    summary:
      'Autosave a draft or edit a trip: any subset of the editable fields; stops replace the list',
  })
  @ApiOkResponse({ type: TripDto })
  update(@Param('id') id: string, @Body() body: TripUpdateRequestDto): Promise<TripResponse> {
    return this.commands.update(userId(), id, body);
  }

  @Post(':id/publish')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'publishTrip',
    summary: 'Publish a draft: PUBLISHED, or PENDING_VERIFICATION until the ticket is verified',
  })
  @ApiOkResponse({ type: TripPublishDto })
  publish(@Param('id') id: string): Promise<TripPublishResponse> {
    const user = userId();
    return this.publisher.publish(user, id, { type: 'USER', id: user });
  }

  @Post(':id/ticket')
  @User()
  @HttpCode(201)
  @ApiOperation({
    operationId: 'requestTicketUpload',
    summary:
      'A signed upload URL for the ticket (image or PDF, camera or file); train and bus only',
  })
  @ApiCreatedResponse({ type: TicketUploadDto })
  requestTicketUpload(
    @Param('id') id: string,
    @Body() body: TicketUploadRequestDto,
  ): Promise<TicketUploadResponse> {
    return this.tickets.requestUpload(userId(), id, body);
  }

  @Post(':id/ticket/:proofId/complete')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'completeTicketUpload',
    summary:
      'The ticket was uploaded: verifies size, type and SHA-256 and queues it for verification',
  })
  @ApiOkResponse({ type: TicketCompleteDto })
  completeTicketUpload(
    @Param('id') id: string,
    @Param('proofId') proofId: string,
    @Body() body: TicketCompleteRequestDto,
  ): Promise<TicketCompleteResponse> {
    return this.tickets.completeUpload(userId(), id, proofId, body.sha256);
  }

  @Post(':id/cancel')
  @User()
  @HttpCode(200)
  @ApiOperation({ operationId: 'cancelTrip', summary: 'Cancel a trip with a reason' })
  @ApiOkResponse({ type: TripCancelDto })
  cancel(@Param('id') id: string, @Body() body: TripCancelRequestDto): Promise<TripCancelResponse> {
    return this.commands.cancel(userId(), id, body.reason, body.note);
  }

  @Post(':id/delay')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'reportTripDelay',
    summary: 'Report a delay with a reason; shifts the estimates, never the schedule',
  })
  @ApiOkResponse({ type: TripDelayDto })
  delay(@Param('id') id: string, @Body() body: TripDelayRequestDto): Promise<TripDelayResponse> {
    return this.commands.delay(userId(), id, body);
  }
}
