// Approach taps (custody spec §8.2, §14; HAND-002; P6-05). User route behind the access route guard; the kernel write
// limit and an Idempotency-Key (the offline queue sends the key it stored with the tap).
//   POST /api/v1/deliveries/{id}/approach   traveler of a bus or car trip; serves SUSPENDED (BR-41: a traveler carrying
//        a parcel must still be able to tell the counterparty; P6-05 decision, custody spec v1.3 §14)
//        { stage, kind: THIRTY_MIN | ARRIVED } → 200 { deliveryId, stage, kind, reportedAt }
//        STATE_CONFLICT (TRAIN, VERIFIED, LOCKED, NONE, the delivery status), NOT_FOUND
import { type ApproachResult, approachResultSchema, approachSchema } from '@goparcel/contracts';
import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../platform/authz/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { AccountStatusGuard, ServesAccountStatus } from '../../access/contracts/index.js';
import { Approaches } from '../application/reveal-alerts.js';

class ApproachDto extends createZodDto(approachSchema) {}
class ApproachResultDto extends createZodDto(approachResultSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

@ApiTags('custody')
@Controller('api/v1/deliveries')
@UseGuards(AccountStatusGuard)
export class ApproachController {
  constructor(private readonly approaches: Approaches) {}

  @Post(':id/approach')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'reportApproach',
    summary: '"30 min away" / "Arrived" (bus and car trips): tells the handover counterparty once',
  })
  @ApiOkResponse({ type: ApproachResultDto })
  async approach(@Param('id') id: string, @Body() body: ApproachDto): Promise<ApproachResult> {
    const result = await this.approaches.report(userId(), id, body);
    return {
      deliveryId: result.deliveryId,
      stage: result.stage,
      kind: result.kind,
      reportedAt: result.reportedAt.toISOString(),
    };
  }
}
