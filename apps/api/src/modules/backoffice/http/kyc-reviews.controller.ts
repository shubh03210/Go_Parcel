// KYC review endpoints `/admin/kyc` (backoffice spec §8, §11; KYC-002; P3-10a). Admin host only;
// `@Staff('KYC_REVIEW_DECIDE')` (OPS, SENIOR_ADMIN; PRD §3.5). The detail read reveals the legal name and birth date
// (logged by access as STAFF_REVEAL). Commands need an Idempotency-Key.
import {
  kycApproveRequestSchema,
  kycRejectRequestSchema,
  kycResubmissionRequestSchema,
  type KycReviewDecisionResponse,
  kycReviewDecisionSchema,
  type KycReviewDetailResponse,
  kycReviewDetailSchema,
  type KycReviewListResponse,
  kycReviewListSchema,
  reviewPageQuerySchema,
} from '@goparcel/contracts';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Staff } from '../../../platform/authz/index.js';
import { KycQueue } from '../application/kyc-queue.js';
import { pathId, staffActor } from '../application/queue-support.js';

class ReviewPageQueryDto extends createZodDto(reviewPageQuerySchema) {}
class KycReviewListDto extends createZodDto(kycReviewListSchema) {}
class KycReviewDetailDto extends createZodDto(kycReviewDetailSchema) {}
class KycApproveRequestDto extends createZodDto(kycApproveRequestSchema) {}
class KycRejectRequestDto extends createZodDto(kycRejectRequestSchema) {}
class KycResubmissionRequestDto extends createZodDto(kycResubmissionRequestSchema) {}
class KycReviewDecisionDto extends createZodDto(kycReviewDecisionSchema) {}

@ApiTags('admin-kyc')
@Controller('api/v1/admin/kyc/reviews')
export class KycReviewsController {
  constructor(private readonly queue: KycQueue) {}

  @Get()
  @Staff('KYC_REVIEW_DECIDE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listKycReviews',
    summary: 'KYC records in manual review, oldest first, with the review deadline',
  })
  @ApiOkResponse({ type: KycReviewListDto })
  list(@Query() query: ReviewPageQueryDto): Promise<KycReviewListResponse> {
    return this.queue.list(query);
  }

  @Get(':id')
  @Staff('KYC_REVIEW_DECIDE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getKycReview',
    summary: 'A KYC record for review: identity, attempts, duplicates (the read is logged)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: KycReviewDetailDto })
  detail(@Param('id') id: string): Promise<KycReviewDetailResponse> {
    return this.queue.detail(pathId(id), staffActor());
  }

  @Post(':id/approve')
  @Staff('KYC_REVIEW_DECIDE')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'approveKycReview',
    summary: 'Approve the KYC; the account becomes verified',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: KycReviewDecisionDto })
  approve(
    @Param('id') id: string,
    @Body() body: KycApproveRequestDto,
  ): Promise<KycReviewDecisionResponse> {
    return this.queue.decide(pathId(id), 'APPROVE', body, staffActor());
  }

  @Post(':id/reject')
  @Staff('KYC_REVIEW_DECIDE')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'rejectKycReview',
    summary: 'Reject the KYC; uses one retry (fraud and duplicate reasons use all)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: KycReviewDecisionDto })
  reject(
    @Param('id') id: string,
    @Body() body: KycRejectRequestDto,
  ): Promise<KycReviewDecisionResponse> {
    return this.queue.decide(pathId(id), 'REJECT', body, staffActor());
  }

  @Post(':id/request-resubmission')
  @Staff('KYC_REVIEW_DECIDE')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'requestKycResubmission',
    summary: 'Ask the user to verify again; uses no retry',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: KycReviewDecisionDto })
  requestResubmission(
    @Param('id') id: string,
    @Body() body: KycResubmissionRequestDto,
  ): Promise<KycReviewDecisionResponse> {
    return this.queue.decide(pathId(id), 'REQUEST_RESUBMISSION', body, staffActor());
  }
}
