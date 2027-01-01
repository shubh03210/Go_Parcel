// Handover claims (custody spec §7.2, §14; arch §8.9 offline step 4; PD-27; P6-04). User route behind the access route
// guard; the kernel write limit and an Idempotency-Key (the offline queue sends the key it stored with the tap).
//   POST /api/v1/deliveries/{id}/handover-claim   traveler (any stage) or sender (PICKUP, RETURN); serves SUSPENDED;
//        { stage, claimedAt? } → 201. STATE_CONFLICT (VERIFIED, NONE, the delivery status), NOT_FOUND
// The recipient's `POST /recipient/{token}/handover-claim` arrives with the recipient session (P6-07).
import {
  type HandoverClaimResult,
  handoverClaimResultSchema,
  handoverClaimSchema,
} from '@goparcel/contracts';
import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../platform/authz/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { AccountStatusGuard, ServesAccountStatus } from '../../access/contracts/index.js';
import { OfflineHandovers } from '../application/offline.js';

class HandoverClaimDto extends createZodDto(handoverClaimSchema) {}
class HandoverClaimResultDto extends createZodDto(handoverClaimResultSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

@ApiTags('custody')
@Controller('api/v1/deliveries')
@UseGuards(AccountStatusGuard)
export class HandoverClaimsController {
  constructor(private readonly offline: OfflineHandovers) {}

  @Post(':id/handover-claim')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(201)
  @ApiOperation({
    operationId: 'claimHandover',
    summary:
      '"Handed over — waiting for network": records a claim for an unverified handover (not custody; no transition)',
  })
  @ApiCreatedResponse({ type: HandoverClaimResultDto })
  async claim(
    @Param('id') id: string,
    @Body() body: HandoverClaimDto,
  ): Promise<HandoverClaimResult> {
    const result = await this.offline.claimForUser(userId(), id, body);
    return {
      claimId: result.claimId,
      deliveryId: result.deliveryId,
      stage: result.stage,
      party: result.party,
      claimedAt: result.claimedAt.toISOString(),
    };
  }
}
