// Trip and parcel change routes (marketplace spec §9; TRIP-003, TRIP-004, SHIP-004, SHIP-006; P4-11). They moved
// here from network and shipments with unchanged paths and bodies (OP-27): network (L3) and shipments (L4) cannot call
// marketplace, which must cancel the REQUESTED/OFFERED bookings in the same transaction. User routes behind the
// access route guard (SUSPENDED → ACCOUNT_SUSPENDED); no account guard beyond that (a restricted user may still edit,
// cancel and withdraw). Mutations take the kernel write limit and need an Idempotency-Key. Not own → NOT_FOUND.
//   PATCH /api/v1/trips/{id}               autosave / edit (§9.1; network spec §4.4)
//   POST  /api/v1/trips/{id}/cancel        cancel with reason (§9.2; network spec §4.6)
//   POST  /api/v1/shipments/{id}/withdraw  OPEN → DRAFT (§9.3; shipments spec §6.1)
//   POST  /api/v1/shipments/{id}/cancel    DRAFT/OPEN → CANCELLED (§9.3; shipments spec §6.2, "Delete draft")
import {
  type ShipmentCancelResponse,
  shipmentCancelSchema,
  type ShipmentWithdrawResponse,
  shipmentWithdrawSchema,
  type TripCancelResponse,
  tripCancelRequestSchema,
  tripCancelSchema,
  type TripResponse,
  tripSchema,
  tripUpdateRequestSchema,
} from '@goparcel/contracts';
import { Body, Controller, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { AccountStatusGuard } from '../../../access/contracts/index.js';
import { TripParcelChanges } from '../application/changes.js';

class TripUpdateRequestDto extends createZodDto(tripUpdateRequestSchema) {}
class TripDto extends createZodDto(tripSchema) {}
class TripCancelRequestDto extends createZodDto(tripCancelRequestSchema) {}
class TripCancelDto extends createZodDto(tripCancelSchema) {}
class ShipmentWithdrawDto extends createZodDto(shipmentWithdrawSchema) {}
class ShipmentCancelDto extends createZodDto(shipmentCancelSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

@ApiTags('marketplace')
@Controller('api/v1/trips')
@UseGuards(AccountStatusGuard)
export class TripChangesController {
  constructor(private readonly changes: TripParcelChanges) {}

  @Patch(':id')
  @User()
  @ApiOperation({
    operationId: 'updateTrip',
    summary:
      'Autosave a draft or edit a trip: any subset of the editable fields; stops replace the list',
  })
  @ApiOkResponse({ type: TripDto })
  update(@Param('id') id: string, @Body() body: TripUpdateRequestDto): Promise<TripResponse> {
    return this.changes.editTrip(userId(), id, body);
  }

  @Post(':id/cancel')
  @User()
  @HttpCode(200)
  @ApiOperation({ operationId: 'cancelTrip', summary: 'Cancel a trip with a reason' })
  @ApiOkResponse({ type: TripCancelDto })
  cancel(@Param('id') id: string, @Body() body: TripCancelRequestDto): Promise<TripCancelResponse> {
    return this.changes.cancelTrip(userId(), id, body.reason, body.note);
  }
}

@ApiTags('marketplace')
@Controller('api/v1/shipments')
@UseGuards(AccountStatusGuard)
export class ShipmentChangesController {
  constructor(private readonly changes: TripParcelChanges) {}

  @Post(':id/withdraw')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'withdrawShipment',
    summary: 'Take an open parcel back to draft; publishing again needs a new declaration',
  })
  @ApiOkResponse({ type: ShipmentWithdrawDto })
  withdraw(@Param('id') id: string): Promise<ShipmentWithdrawResponse> {
    return this.changes.withdrawParcel(userId(), id);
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
    return this.changes.cancelParcel(userId(), id);
  }
}
