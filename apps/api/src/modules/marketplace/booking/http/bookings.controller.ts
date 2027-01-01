// Requests, offers, reject and withdraw (marketplace spec §5, §13.1; BOOK-001, BOOK-002, BOOK-008; P4-03). User routes
// behind the access route guard (SUSPENDED → ACCOUNT_SUSPENDED) except `POST /bookings`, which serves SUSPENDED so
// that the use case reports `DUES_BLOCKED` first (OP-4). Mutations take the kernel write limit and need an
// Idempotency-Key (kernel interceptors; a 4xx is stored and replayed). Not a party / not own → NOT_FOUND.
//   POST /api/v1/bookings                   a sender's request for one leg (201)
//   POST /api/v1/trips/{id}/offers          a traveler's offer on an OPEN parcel (201)
//   POST /api/v1/bookings/{id}/accept       the receiving party accepts a request / an offer (P4-04; serves SUSPENDED,
//                                           so that dues are reported first, OP-4)
//   POST /api/v1/bookings/{id}/reject       the receiving party rejects a request / declines an offer
//   POST /api/v1/bookings/{id}/withdraw     the initiator withdraws a request / an offer
//   POST /api/v1/bookings/{id}/cancel       either party cancels while ACCEPTED_AWAITING_PAYMENT (P4-08, spec §7);
//                                           CONFIRMED inside the PICKUP sync window → 202 PENDING_SYNC (P6-04, custody
//                                           spec §7.1, OP-10), otherwise CANCEL_NOT_ALLOWED until P7-02
//   POST /api/v1/bookings/{id}/payments     the sender starts or resumes the online checkout of an AAP booking (P5-04,
//                                           money spec §6.1, OP-3): 201 new attempt, 200 the open one; serves
//                                           SUSPENDED (no account check, BR-44)
//   GET  /api/v1/bookings                   the viewer's bookings, filters role/status/shipmentId/tripId (P4-09)
//   GET  /api/v1/bookings/{id}              one booking as the viewer sees it, §13.2 (P4-09)
// The reads serve SUSPENDED users (App Flow §3.3) and carry no Idempotency-Key.
import {
  acceptBookingSchema,
  type PendingSync,
  pendingSyncSchema,
  type BookingListResponse,
  bookingListQuerySchema,
  bookingListSchema,
  type BookingResponse,
  bookingRequestSchema,
  bookingSchema,
  cancelBookingSchema,
  CHECKOUT_RATE_LIMIT,
  type CheckoutResponse,
  checkoutResponseSchema,
  offerRequestSchema,
} from '@goparcel/contracts';
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Injectable,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { Idempotency } from '../../../../platform/idempotency/index.js';
import { RateLimiter } from '../../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { AccountStatusGuard, ServesAccountStatus } from '../../../access/contracts/index.js';
import { BookingAcceptance } from '../application/accept.js';
import { BookingReads } from '../application/booking-reads.js';
import { BookingCancellation } from '../application/cancel.js';
import { BookingPayments } from '../application/payments.js';
import { BookingRequests } from '../application/requests.js';
import { BookingResponses } from '../application/responses.js';

class BookingRequestDto extends createZodDto(bookingRequestSchema) {}
class OfferRequestDto extends createZodDto(offerRequestSchema) {}
class AcceptBookingDto extends createZodDto(acceptBookingSchema) {}
class CancelBookingDto extends createZodDto(cancelBookingSchema) {}
class BookingDto extends createZodDto(bookingSchema) {}
class BookingListQueryDto extends createZodDto(bookingListQuerySchema) {}
class BookingListDto extends createZodDto(bookingListSchema) {}
class CheckoutDto extends createZodDto(checkoutResponseSchema) {}
class PendingSyncDto extends createZodDto(pendingSyncSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/**
 * `checkout:booking:<id>` (money spec §6.1, §16; `CHECKOUT_RATE_LIMIT`): checkout starts per booking. A guard, so the
 * bucket is taken in its own transaction before the idempotent command (platform rate-limit rule).
 */
@Injectable()
export class CheckoutRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ params?: { id?: unknown } }>();
    const id = typeof req.params?.id === 'string' ? req.params.id : 'unknown';
    await this.rateLimiter.take(`checkout:booking:${id.toLowerCase()}`, CHECKOUT_RATE_LIMIT);
    return true;
  }
}

@ApiTags('marketplace')
@Controller('api/v1/bookings')
@UseGuards(AccountStatusGuard)
export class BookingsController {
  constructor(
    private readonly requests: BookingRequests,
    private readonly responses: BookingResponses,
    private readonly acceptance: BookingAcceptance,
    private readonly cancellation: BookingCancellation,
    private readonly reads: BookingReads,
    private readonly payments: BookingPayments,
  ) {}

  @Get()
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listBookings',
    summary:
      "The viewer's bookings, newest first, each as the booking body; filter by role, statuses (comma list), parcel and trip",
  })
  @ApiOkResponse({ type: BookingListDto })
  list(@Query() query: BookingListQueryDto): Promise<BookingListResponse> {
    return this.reads.list(userId(), query);
  }

  @Get(':id')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getBooking',
    summary: 'One booking as the viewer (a party) sees it; not a party → NOT_FOUND',
  })
  @ApiOkResponse({ type: BookingDto })
  get(@Param('id') id: string): Promise<BookingResponse> {
    return this.reads.get(userId(), id);
  }

  @Post()
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(201)
  @ApiOperation({
    operationId: 'createBookingRequest',
    summary:
      'Request one leg of a match result for the own OPEN parcel: dues, account, KYC, switches, limits, still matches, short halt and price are checked in that order',
  })
  @ApiCreatedResponse({ type: BookingDto })
  request(@Body() body: BookingRequestDto): Promise<BookingResponse> {
    return this.requests.request(userId(), body);
  }

  @Post(':id/accept')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'acceptBooking',
    summary:
      'The receiving party accepts a request (traveler) or an offer (sender): switches, dues, accounts, KYC, cash and custody cap, parcel, expiry, still matches, time guard, short halt and capacity are checked in that order; online → ACCEPTED_AWAITING_PAYMENT, cash → CONFIRMED',
  })
  @ApiOkResponse({ type: BookingDto })
  accept(@Param('id') id: string, @Body() body: AcceptBookingDto): Promise<BookingResponse> {
    return this.acceptance.accept(userId(), id, body);
  }

  @Post(':id/reject')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'rejectBooking',
    summary:
      'The receiving party rejects a request (traveler) or declines an offer (sender); no penalty',
  })
  @ApiOkResponse({ type: BookingDto })
  reject(@Param('id') id: string): Promise<BookingResponse> {
    return this.responses.reject(userId(), id);
  }

  @Post(':id/withdraw')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'withdrawBooking',
    summary:
      'The initiator withdraws a request (sender) or an offer (traveler, no reliability mark)',
  })
  @ApiOkResponse({ type: BookingDto })
  withdraw(@Param('id') id: string): Promise<BookingResponse> {
    return this.responses.withdraw(userId(), id);
  }

  @Post(':id/cancel')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'cancelBooking',
    summary:
      'Either party cancels a booking awaiting payment: the sender (no money effect before P5) or the traveler (one reliability mark); capacity released, parcel open again. CONFIRMED inside the pickup sync window → 202 PENDING_SYNC (held until the handover check); otherwise CANCEL_NOT_ALLOWED until P7-02',
  })
  // The optional `reason` note is documented but not read: P4 stores no note (P7-02 decides its use).
  @ApiBody({ type: CancelBookingDto, required: false })
  @ApiOkResponse({ type: BookingDto })
  @ApiAcceptedResponse({
    type: PendingSyncDto,
    description:
      'A CONFIRMED booking inside the pickup sync window: held until the handover check.',
  })
  cancel(@Param('id') id: string): Promise<BookingResponse | PendingSync> {
    return this.cancellation.cancel(userId(), id);
  }

  @Post(':id/payments')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @UseGuards(CheckoutRateLimit)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'startBookingPayment',
    summary:
      'The sender starts (201) or resumes (200) the online checkout of a booking awaiting payment; redirect to checkout.url. PAYMENT_WINDOW_CLOSED after the deadline, PAYMENT_UNAVAILABLE (503) when the provider cannot be reached',
  })
  @ApiCreatedResponse({ type: CheckoutDto, description: 'A new payment attempt.' })
  @ApiOkResponse({ type: CheckoutDto, description: 'The open payment attempt.' })
  async startPayment(@Param('id') id: string): Promise<CheckoutResponse> {
    const { created, view } = await this.payments.start(userId(), id);
    if (!created) Idempotency.respondWith(200);
    return view;
  }
}

@ApiTags('marketplace')
@Controller('api/v1/trips')
@UseGuards(AccountStatusGuard)
export class TripOffersController {
  constructor(private readonly requests: BookingRequests) {}

  @Post(':id/offers')
  @User()
  @HttpCode(201)
  @ApiOperation({
    operationId: 'createTripOffer',
    summary:
      'Offer to carry an OPEN parcel on a leg of the own PUBLISHED trip: account, KYC, switches, offer limit and the accept-time eligibility are checked',
  })
  @ApiCreatedResponse({ type: BookingDto })
  offer(@Param('id') id: string, @Body() body: OfferRequestDto): Promise<BookingResponse> {
    return this.requests.offer(userId(), id, body);
  }
}
