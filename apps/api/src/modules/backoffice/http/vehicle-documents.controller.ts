// Vehicle-document queue endpoints, the "Vehicles" tab of `/admin/kyc` (backoffice spec §9, OP-6; network spec §8.3,
// OP-14; KYC-005; P3-10a). Admin host only; `@Staff('VEHICLE_REVIEW_DECIDE')` (OPS, SENIOR_ADMIN; PRD §3.5). Network
// logs the detail read and audits the decision. Commands need an Idempotency-Key.
import {
  type PendingVehicleDocumentListResponse,
  pendingVehicleDocumentListSchema,
  reviewPageQuerySchema,
  vehicleDocumentApproveRequestSchema,
  type VehicleDocumentDecisionResponse,
  vehicleDocumentDecisionSchema,
  vehicleDocumentRejectRequestSchema,
  type VehicleDocumentReviewResponse,
  vehicleDocumentReviewSchema,
} from '@goparcel/contracts';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Staff } from '../../../platform/authz/index.js';
import { pathId, staffActor } from '../application/queue-support.js';
import { VehicleQueue } from '../application/vehicle-queue.js';

class ReviewPageQueryDto extends createZodDto(reviewPageQuerySchema) {}
class PendingVehicleDocumentListDto extends createZodDto(pendingVehicleDocumentListSchema) {}
class VehicleDocumentReviewDto extends createZodDto(vehicleDocumentReviewSchema) {}
class VehicleDocumentApproveRequestDto extends createZodDto(vehicleDocumentApproveRequestSchema) {}
class VehicleDocumentRejectRequestDto extends createZodDto(vehicleDocumentRejectRequestSchema) {}
class VehicleDocumentDecisionDto extends createZodDto(vehicleDocumentDecisionSchema) {}

@ApiTags('admin-vehicle-documents')
@Controller('api/v1/admin/vehicle-documents')
export class VehicleDocumentsController {
  constructor(private readonly queue: VehicleQueue) {}

  @Get()
  @Staff('VEHICLE_REVIEW_DECIDE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listPendingVehicleDocuments',
    summary: 'Vehicle documents waiting for a decision, oldest first',
  })
  @ApiOkResponse({ type: PendingVehicleDocumentListDto })
  list(@Query() query: ReviewPageQueryDto): Promise<PendingVehicleDocumentListResponse> {
    return this.queue.list(query);
  }

  @Get(':id')
  @Staff('VEHICLE_REVIEW_DECIDE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getVehicleDocumentForReview',
    summary: 'A pending vehicle document with its details and image link (the read is logged)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: VehicleDocumentReviewDto })
  detail(@Param('id') id: string): Promise<VehicleDocumentReviewResponse> {
    return this.queue.detail(pathId(id), staffActor());
  }

  @Post(':id/approve')
  @Staff('VEHICLE_REVIEW_DECIDE')
  @HttpCode(200)
  @ApiOperation({ operationId: 'approveVehicleDocument', summary: 'Approve a vehicle document' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: VehicleDocumentDecisionDto })
  approve(
    @Param('id') id: string,
    @Body() body: VehicleDocumentApproveRequestDto,
  ): Promise<VehicleDocumentDecisionResponse> {
    return this.queue.decide(pathId(id), 'APPROVE', body, staffActor());
  }

  @Post(':id/reject')
  @Staff('VEHICLE_REVIEW_DECIDE')
  @HttpCode(200)
  @ApiOperation({ operationId: 'rejectVehicleDocument', summary: 'Reject a vehicle document' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: VehicleDocumentDecisionDto })
  reject(
    @Param('id') id: string,
    @Body() body: VehicleDocumentRejectRequestDto,
  ): Promise<VehicleDocumentDecisionResponse> {
    return this.queue.decide(pathId(id), 'REJECT', body, staffActor());
  }
}
