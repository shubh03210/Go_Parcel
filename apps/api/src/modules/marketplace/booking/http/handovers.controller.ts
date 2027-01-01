// Handover routes hosted by marketplace (custody spec §6, §14, OP-15; HAND-004, HAND-006, HAND-010, HAND-012,
// PAY-003/004; P6-03). User routes behind the access route guard; each mutation takes the kernel write limit and an
// Idempotency-Key (a 4xx is stored and replayed; a wrong code still counts, afterRollback). Not a party → NOT_FOUND.
//   POST /api/v1/deliveries/{id}/cash-received      traveler; { stage } → 200. STATE_CONFLICT, NOT_FOUND
//   POST /api/v1/deliveries/{id}/pickup             traveler or sender; { code, claimedAt? } → 200
//   POST /api/v1/deliveries/{id}/deliver            traveler (serves SUSPENDED); the recipient route is P6-07
//   POST /api/v1/deliveries/{id}/return-handover    traveler or sender (serves SUSPENDED)
//        (submissions also take `HANDOVER_SUBMIT_RATE_LIMIT` per delivery) CODE_INVALID, CODE_LOCKED,
//        PICKUP_BLOCKED_ACCOUNT, CASH_NOT_CONFIRMED, STATE_CONFLICT, NOT_FOUND
//   POST /api/v1/deliveries/{id}/exception-report   traveler (serves SUSPENDED) → 200. STATE_CONFLICT, VALIDATION_FAILED
import {
  type CashConfirmationResponse,
  cashConfirmationSchema,
  cashReceivedSchema,
  exceptionReportResultSchema,
  type ExceptionReportResult,
  exceptionReportSchema,
  HANDOVER_SUBMIT_RATE_LIMIT,
  type HandoverResult,
  handoverResultSchema,
  handoverSubmitSchema,
} from '@goparcel/contracts';
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Header,
  HttpCode,
  Injectable,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RateLimiter } from '../../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { AccountStatusGuard, ServesAccountStatus } from '../../../access/contracts/index.js';
import { HandoverUseCases } from '../application/handovers.js';

class CashReceivedDto extends createZodDto(cashReceivedSchema) {}
class CashConfirmationDto extends createZodDto(cashConfirmationSchema) {}
class HandoverSubmitDto extends createZodDto(handoverSubmitSchema) {}
class HandoverResultDto extends createZodDto(handoverResultSchema) {}
class ExceptionReportDto extends createZodDto(exceptionReportSchema) {}
class ExceptionReportResultDto extends createZodDto(exceptionReportResultSchema) {}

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
  constructor(private readonly handovers: HandoverUseCases) {}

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
}
