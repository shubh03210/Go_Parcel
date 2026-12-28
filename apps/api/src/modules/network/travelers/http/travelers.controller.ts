// Travel Partner routes (network spec §8, §10.1; PD-19, KYC-005; P3-05). User routes behind the access route guard
// (SUSPENDED → ACCOUNT_SUSPENDED). Mutations take the kernel write limit and need an Idempotency-Key. Another user's
// vehicle → NOT_FOUND.
//   GET   /api/v1/me/travel-settings                                profile, cash opt-in, rules, vehicles (OP-4)
//   PATCH /api/v1/me/travel-settings                                create the profile, rules, cash opt-in
//   POST  /api/v1/vehicles                                          add a vehicle (201)
//   GET   /api/v1/vehicles                                          own vehicles, registration masked
//   POST  /api/v1/vehicles/{id}/documents                           document upload URL (201)
//   POST  /api/v1/vehicles/{id}/documents/{docId}/complete          upload completed (OP-4)
import {
  travelSettingsSchema,
  type TravelSettingsResponse,
  travelSettingsUpdateRequestSchema,
  vehicleCreatedSchema,
  type VehicleCreatedResponse,
  vehicleCreateRequestSchema,
  vehicleDocumentCompleteRequestSchema,
  vehicleDocumentCompleteSchema,
  type VehicleDocumentCompleteResponse,
  vehicleDocumentUploadRequestSchema,
  vehicleDocumentUploadSchema,
  type VehicleDocumentUploadResponse,
  vehicleListSchema,
  type VehicleListResponse,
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
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../../platform/authz/index.js';
import { DomainError } from '../../../../platform/errors/index.js';
import { RequestContext } from '../../../../platform/request/index.js';
import { AccountStatusGuard } from '../../../access/contracts/index.js';
import { TravelSettings } from '../application/travel-settings.js';
import { Vehicles } from '../application/vehicles.js';

class TravelSettingsDto extends createZodDto(travelSettingsSchema) {}
class TravelSettingsUpdateRequestDto extends createZodDto(travelSettingsUpdateRequestSchema) {}
class VehicleCreateRequestDto extends createZodDto(vehicleCreateRequestSchema) {}
class VehicleCreatedDto extends createZodDto(vehicleCreatedSchema) {}
class VehicleListDto extends createZodDto(vehicleListSchema) {}
class VehicleDocumentUploadRequestDto extends createZodDto(vehicleDocumentUploadRequestSchema) {}
class VehicleDocumentUploadDto extends createZodDto(vehicleDocumentUploadSchema) {}
class VehicleDocumentCompleteRequestDto extends createZodDto(
  vehicleDocumentCompleteRequestSchema,
) {}
class VehicleDocumentCompleteDto extends createZodDto(vehicleDocumentCompleteSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

@ApiTags('network')
@Controller('api/v1')
@UseGuards(AccountStatusGuard)
export class TravelersController {
  constructor(
    private readonly settings: TravelSettings,
    private readonly vehicles: Vehicles,
  ) {}

  @Get('me/travel-settings')
  @User()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getTravelSettings',
    summary: 'Travel Partner profile: cash opt-in, rules accepted, published trip, vehicles',
  })
  @ApiOkResponse({ type: TravelSettingsDto })
  getSettings(): Promise<TravelSettingsResponse> {
    return this.settings.get(userId());
  }

  @Patch('me/travel-settings')
  @User()
  @ApiOperation({
    operationId: 'updateTravelSettings',
    summary:
      'Create the Travel Partner profile (any body), accept the rules, turn cash bookings on or off',
  })
  @ApiOkResponse({ type: TravelSettingsDto })
  updateSettings(@Body() body: TravelSettingsUpdateRequestDto): Promise<TravelSettingsResponse> {
    return this.settings.update(userId(), body);
  }

  @Post('vehicles')
  @User()
  @HttpCode(201)
  @ApiOperation({
    operationId: 'createVehicle',
    summary: 'Add a car; its documents are reviewed before car trips can be published',
  })
  @ApiCreatedResponse({ type: VehicleCreatedDto })
  createVehicle(@Body() body: VehicleCreateRequestDto): Promise<VehicleCreatedResponse> {
    return this.vehicles.create(userId(), body);
  }

  @Get('vehicles')
  @User()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ operationId: 'listVehicles', summary: 'Own vehicles with document statuses' })
  @ApiOkResponse({ type: VehicleListDto })
  listVehicles(): Promise<VehicleListResponse> {
    return this.vehicles.list(userId());
  }

  @Post('vehicles/:id/documents')
  @User()
  @HttpCode(201)
  @ApiOperation({
    operationId: 'requestVehicleDocumentUpload',
    summary:
      'A signed upload URL for a driving licence, registration certificate or insurance (image or PDF)',
  })
  @ApiCreatedResponse({ type: VehicleDocumentUploadDto })
  requestDocumentUpload(
    @Param('id') id: string,
    @Body() body: VehicleDocumentUploadRequestDto,
  ): Promise<VehicleDocumentUploadResponse> {
    return this.vehicles.requestDocumentUpload(userId(), id, body);
  }

  @Post('vehicles/:id/documents/:docId/complete')
  @User()
  @HttpCode(200)
  @ApiOperation({
    operationId: 'completeVehicleDocumentUpload',
    summary: 'The document was uploaded: verifies size, type and SHA-256 and sends it for review',
  })
  @ApiOkResponse({ type: VehicleDocumentCompleteDto })
  completeDocumentUpload(
    @Param('id') id: string,
    @Param('docId') docId: string,
    @Body() body: VehicleDocumentCompleteRequestDto,
  ): Promise<VehicleDocumentCompleteResponse> {
    return this.vehicles.completeDocumentUpload(userId(), id, docId, body.sha256);
  }
}
