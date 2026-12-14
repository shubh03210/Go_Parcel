// Train prefill route (network spec §4.1, §10.1, OP-4; TRIP-001; INT-06):
// - GET /api/v1/trains/{number}/schedule?date=YYYY-MM-DD — signed-in user (the traveler filling in a trip); not for
//   SUSPENDED accounts (access route guard). Rate limit `train-schedule:user` (TRAIN_SCHEDULE_RATE_LIMIT): every
//   look-up may call the train-data provider. No personal data goes to the provider (train number and date only).
import {
  TRAIN_SCHEDULE_RATE_LIMIT,
  type TrainScheduleResponse,
  trainScheduleQuerySchema,
  trainScheduleSchema,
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
import { TrainScheduleLookup } from '../application/train-schedule.js';

class TrainScheduleQueryDto extends createZodDto(trainScheduleQuerySchema) {}
class TrainScheduleDto extends createZodDto(trainScheduleSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/** `train-schedule:user:<userId>`, in its own short transaction, after the account-status guard. */
@Injectable()
export class TrainScheduleRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(): Promise<boolean> {
    await this.rateLimiter.take(`train-schedule:user:${userId()}`, TRAIN_SCHEDULE_RATE_LIMIT);
    return true;
  }
}

@ApiTags('network')
@Controller('api/v1/trains')
@UseGuards(AccountStatusGuard)
export class TrainsController {
  constructor(private readonly schedules: TrainScheduleLookup) {}

  @Get(':number/schedule')
  @User()
  @UseGuards(TrainScheduleRateLimit)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getTrainSchedule',
    summary:
      "A train's scheduled stops on master-list stations, to prefill a trip; available false when the provider is down",
  })
  @ApiOkResponse({ type: TrainScheduleDto })
  schedule(
    @Param('number') trainNumber: string,
    @Query() query: TrainScheduleQueryDto,
  ): Promise<TrainScheduleResponse> {
    return this.schedules.lookup(trainNumber, query.date);
  }
}
