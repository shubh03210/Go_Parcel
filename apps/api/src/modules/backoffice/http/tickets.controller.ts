// Ticket queue endpoints `/admin/tickets` (backoffice spec §7, §11; TRIP-002; P3-10a). Admin host only;
// `@Staff('TICKET_REVIEW_DECIDE')` (OPS, SENIOR_ADMIN; PRD §3.5). The detail read reveals the PNR (logged by network
// as `PNR_VIEW`). Commands need an Idempotency-Key.
import {
  type PendingTicketListResponse,
  pendingTicketListSchema,
  reviewDecisionRequestSchema,
  reviewPageQuerySchema,
  type TicketDecisionResponse,
  ticketDecisionSchema,
  ticketRejectRequestSchema,
  type TicketReviewResponse,
  ticketReviewSchema,
} from '@goparcel/contracts';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Staff } from '../../../platform/authz/index.js';
import { pathId, staffActor } from '../application/queue-support.js';
import { TicketQueue } from '../application/ticket-queue.js';

class ReviewPageQueryDto extends createZodDto(reviewPageQuerySchema) {}
class PendingTicketListDto extends createZodDto(pendingTicketListSchema) {}
class TicketReviewDto extends createZodDto(ticketReviewSchema) {}
class TicketApproveRequestDto extends createZodDto(reviewDecisionRequestSchema) {}
class TicketRejectRequestDto extends createZodDto(ticketRejectRequestSchema) {}
class TicketDecisionDto extends createZodDto(ticketDecisionSchema) {}

@ApiTags('admin-tickets')
@Controller('api/v1/admin/tickets')
export class TicketsController {
  constructor(private readonly queue: TicketQueue) {}

  @Get()
  @Staff('TICKET_REVIEW_DECIDE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listPendingTickets',
    summary: 'Tickets waiting for a decision, oldest first, with mismatch hints',
  })
  @ApiOkResponse({ type: PendingTicketListDto })
  list(@Query() query: ReviewPageQueryDto): Promise<PendingTicketListResponse> {
    return this.queue.list(query);
  }

  @Get(':proofId')
  @Staff('TICKET_REVIEW_DECIDE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getTicketForReview',
    summary: 'A pending ticket with OCR, image link and PNR (the read is logged)',
  })
  @ApiParam({ name: 'proofId', format: 'uuid' })
  @ApiOkResponse({ type: TicketReviewDto })
  detail(@Param('proofId') proofId: string): Promise<TicketReviewResponse> {
    return this.queue.detail(pathId(proofId), staffActor());
  }

  @Post(':proofId/approve')
  @Staff('TICKET_REVIEW_DECIDE')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'approveTicket',
    summary: 'Accept the ticket; the trip is published after its publish checks',
  })
  @ApiParam({ name: 'proofId', format: 'uuid' })
  @ApiOkResponse({ type: TicketDecisionDto })
  approve(
    @Param('proofId') proofId: string,
    @Body() body: TicketApproveRequestDto,
  ): Promise<TicketDecisionResponse> {
    return this.queue.decide(pathId(proofId), 'APPROVE', body, staffActor());
  }

  @Post(':proofId/reject')
  @Staff('TICKET_REVIEW_DECIDE')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'rejectTicket',
    summary: 'Reject the ticket; the trip goes back to draft',
  })
  @ApiParam({ name: 'proofId', format: 'uuid' })
  @ApiOkResponse({ type: TicketDecisionDto })
  reject(
    @Param('proofId') proofId: string,
    @Body() body: TicketRejectRequestDto,
  ): Promise<TicketDecisionResponse> {
    return this.queue.decide(pathId(proofId), 'REJECT', body, staffActor());
  }

  @Post(':proofId/request-reupload')
  @Staff('TICKET_REVIEW_DECIDE')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'requestTicketReupload',
    summary: 'Ask the Travel Partner for a new ticket upload; the trip goes back to draft',
  })
  @ApiParam({ name: 'proofId', format: 'uuid' })
  @ApiOkResponse({ type: TicketDecisionDto })
  requestReupload(
    @Param('proofId') proofId: string,
    @Body() body: TicketRejectRequestDto,
  ): Promise<TicketDecisionResponse> {
    return this.queue.decide(pathId(proofId), 'ASK_REUPLOAD', body, staffActor());
  }
}
