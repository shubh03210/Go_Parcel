// Handover routes hosted by marketplace (custody spec §6, §14, OP-15; HAND-004, HAND-006, HAND-010, HAND-012,
// PAY-003/004; P6-03). User routes behind the access route guard; each mutation takes the kernel write limit and an
// Idempotency-Key (a 4xx is stored and replayed; a wrong code still counts, afterRollback). Not a party → NOT_FOUND.
//   GET  /api/v1/deliveries/{id}                    party (serves SUSPENDED; P6-09a): the delivery view with the
//                                                   live client config; no-store. NOT_FOUND
//   POST /api/v1/deliveries/{id}/cash-received      traveler; { stage } → 200. STATE_CONFLICT, NOT_FOUND
//   POST /api/v1/deliveries/{id}/pickup             traveler or sender; { code, claimedAt? } → 200
//   POST /api/v1/deliveries/{id}/deliver            traveler (serves SUSPENDED); the recipient route is P6-07
//   POST /api/v1/deliveries/{id}/return-handover    traveler or sender (serves SUSPENDED)
//        (submissions also take `HANDOVER_SUBMIT_RATE_LIMIT` per delivery) CODE_INVALID, CODE_LOCKED,
//        PICKUP_BLOCKED_ACCOUNT, CASH_NOT_CONFIRMED, STATE_CONFLICT, NOT_FOUND
//   POST /api/v1/deliveries/{id}/exception-report   traveler (serves SUSPENDED) → 200. STATE_CONFLICT, VALIDATION_FAILED
//   POST /api/v1/deliveries/{id}/traveler-no-show   sender  } (P6-04, custody spec §7.1, OP-10; serve SUSPENDED; no body)
//   POST /api/v1/deliveries/{id}/sender-no-show     traveler} → 202 PENDING_SYNC inside the stage's sync window;
//   POST /api/v1/deliveries/{id}/recipient-missed   traveler} before it STATE_CONFLICT NOT_YET; at/after the deadline
//                                                              CANCEL_NOT_ALLOWED until P7-02/P7-03
//   GET  /api/v1/trips/{id}/handovers               the trip's traveler (serves SUSPENDED; P6-09, App Flow §6.6): the
//                                                   day of travel by stop and time, first names, badges; no-store. NOT_FOUND
import {
  type CashConfirmationResponse,
  cashConfirmationSchema,
  type DeliveryViewResponse,
  deliveryViewSchema,
  cashReceivedSchema,
  exceptionReportResultSchema,
  type ExceptionReportResult,
  exceptionReportSchema,
  HANDOVER_SUBMIT_RATE_LIMIT,
  type HandoverResult,
  handoverResultSchema,
  handoverSubmitSchema,
  type PendingSync,
  pendingSyncSchema,
  type TripHandoversResponse,
  tripHandoversSchema,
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
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RateLimiter } from '../../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { AccountStatusGuard, ServesAccountStatus } from '../../../access/contracts/index.js';
import { DeliveryViews } from '../application/delivery-view.js';
import { HandoverUseCases } from '../application/handovers.js';
import { type DeliveryReportType, PendingReports } from '../application/pending-reports.js';
import { TripHandovers } from '../application/trip-handovers.js';

class CashReceivedDto extends createZodDto(cashReceivedSchema) {}
class CashConfirmationDto extends createZodDto(cashConfirmationSchema) {}
class HandoverSubmitDto extends createZodDto(handoverSubmitSchema) {}
class HandoverResultDto extends createZodDto(handoverResultSchema) {}
class ExceptionReportDto extends createZodDto(exceptionReportSchema) {}
class ExceptionReportResultDto extends createZodDto(exceptionReportResultSchema) {}
class PendingSyncDto extends createZodDto(pendingSyncSchema) {}
class DeliveryViewDto extends createZodDto(deliveryViewSchema) {}
class TripHandoversDto extends createZodDto(tripHandoversSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/** `handover:delivery:<id>` (custody spec §14, §20; `HANDOVER_SUBMIT_RATE_LIMIT`), taken before the command. */
@Injectable()
export class HandoverSubmitRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ params?: { id?: unknown } }>();
    const id = typeof req.params?.id === 'string' ? req.params.id : 'unknown';
    await this.rateLimiter.take(
      `handover:delivery:${id.toLowerCase()}`,
      HANDOVER_SUBMIT_RATE_LIMIT,
    );
    return true;
  }
}

@ApiTags('marketplace')
@Controller('api/v1/deliveries')
@UseGuards(AccountStatusGuard)
export class HandoversController {
  constructor(
    private readonly handovers: HandoverUseCases,
    private readonly reports: PendingReports,
    private readonly views: DeliveryViews,
  ) {}

  @Get(':id')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getDelivery',
    summary:
      'The delivery as a party sees it: stages, reveal, code state, claims, pending reports, cash confirmation, evidence summary, seat after reveal, client config',
  })
  @ApiOkResponse({ type: DeliveryViewDto })
  get(@Param('id') id: string): Promise<DeliveryViewResponse> {
    return this.views.get(userId(), id);
  }

  @Post(':id/cash-received')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'confirmCashReceived',
    summary:
      'The traveler confirms the cash of a cash-at-pickup (PICKUP) or COD (DELIVERY) booking before the code is entered',
  })
  @ApiOkResponse({ type: CashConfirmationDto })
  cashReceived(
    @Param('id') id: string,
    @Body() body: CashReceivedDto,
  ): Promise<CashConfirmationResponse> {
    return this.handovers.cashReceived(userId(), id, body);
  }

  @Post(':id/pickup')
  @User()
  @UseGuards(HandoverSubmitRateLimit)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'recordPickup',
    summary:
      "Pickup: the traveler enters the sender's code or the sender the traveler's; custody moves to the traveler",
  })
  @ApiOkResponse({ type: HandoverResultDto })
  pickup(@Param('id') id: string, @Body() body: HandoverSubmitDto): Promise<HandoverResult> {
    return this.handovers.recordPickup(userId(), id, body);
  }

  @Post(':id/deliver')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @UseGuards(HandoverSubmitRateLimit)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'recordDelivery',
    summary: "Delivery: the traveler enters the recipient's code; the parcel is delivered",
  })
  @ApiOkResponse({ type: HandoverResultDto })
  deliver(@Param('id') id: string, @Body() body: HandoverSubmitDto): Promise<HandoverResult> {
    return this.handovers.recordDelivery(userId(), id, body);
  }

  @Post(':id/return-handover')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @UseGuards(HandoverSubmitRateLimit)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'recordReturn',
    summary: 'Return: the parcel handed back to the sender with the return code',
  })
  @ApiOkResponse({ type: HandoverResultDto })
  returnHandover(
    @Param('id') id: string,
    @Body() body: HandoverSubmitDto,
  ): Promise<HandoverResult> {
    return this.handovers.recordReturn(userId(), id, body);
  }

  @Post(':id/exception-report')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'reportDeliveryException',
    summary: 'The traveler reports the parcel lost or damaged in transit; ops investigates',
  })
  @ApiOkResponse({ type: ExceptionReportResultDto })
  reportException(
    @Param('id') id: string,
    @Body() body: ExceptionReportDto,
  ): Promise<ExceptionReportResult> {
    return this.handovers.reportException(userId(), id, body);
  }

  @Post(':id/traveler-no-show')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(202)
  @ApiOperation({
    operationId: 'reportTravelerNoShow',
    summary:
      "The sender reports the Travel Partner didn't come to the pickup; held until the handover check (PENDING_SYNC)",
  })
  @ApiAcceptedResponse({ type: PendingSyncDto })
  travelerNoShow(@Param('id') id: string): Promise<PendingSync> {
    return this.report(id, 'TRAVELER_NO_SHOW');
  }

  @Post(':id/sender-no-show')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(202)
  @ApiOperation({
    operationId: 'reportSenderNoShow',
    summary:
      'The traveler reports the sender did not come to the pickup; held until the handover check (PENDING_SYNC)',
  })
  @ApiAcceptedResponse({ type: PendingSyncDto })
  senderNoShow(@Param('id') id: string): Promise<PendingSync> {
    return this.report(id, 'SENDER_NO_SHOW');
  }

  @Post(':id/recipient-missed')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(202)
  @ApiOperation({
    operationId: 'reportRecipientMissed',
    summary:
      'The traveler reports the recipient missed the delivery; held until the handover check (PENDING_SYNC)',
  })
  @ApiAcceptedResponse({ type: PendingSyncDto })
  recipientMissed(@Param('id') id: string): Promise<PendingSync> {
    return this.report(id, 'RECIPIENT_MISSED');
  }

  private report(id: string, type: DeliveryReportType): Promise<PendingSync> {
    return this.reports.reportForDelivery(userId(), id, type);
  }
}

/** `GET /trips/{id}/handovers` (custody spec §12.2, §14; App Flow §6.6; P6-09): the traveler's day of travel. */
@ApiTags('marketplace')
@Controller('api/v1/trips')
@UseGuards(AccountStatusGuard)
export class TripHandoversController {
  constructor(private readonly handovers: TripHandovers) {}

  @Get(':id/handovers')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listTripHandovers',
    summary:
      "The traveler's pickups, deliveries and returns of one trip by stop and time, with first names and pending-sync and claim badges",
  })
  @ApiOkResponse({ type: TripHandoversDto })
  list(@Param('id') id: string): Promise<TripHandoversResponse> {
    return this.handovers.list(userId(), id);
  }
}
