// Route-distance queue endpoints `/admin/routes` (backoffice spec §6, §11; App Flow §11.2; P3-10a). Admin host only
// (the staff session guard); `@Staff('ROUTE_DISTANCE_DECIDE')` (OPS, SENIOR_ADMIN; PRD §3.5) on reads and commands —
// on a read route it checks the roles only (platform spec §7.4). Commands need an Idempotency-Key.
import {
  type ReviewItemDetailResponse,
  reviewItemDetailSchema,
  type ReviewItemListResponse,
  reviewItemListQuerySchema,
  reviewItemListSchema,
  type ReviewItemStatusResponse,
  reviewItemStatusSchema,
  reviewDecisionRequestSchema,
  segmentOverrideRequestSchema,
  type SegmentOverrideResponse,
  segmentOverrideSchema,
} from '@goparcel/contracts';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Staff } from '../../../platform/authz/index.js';
import { pathId, staffActor } from '../application/queue-support.js';
import { RouteDistanceQueue } from '../application/route-distance-queue.js';

class ReviewItemListQueryDto extends createZodDto(reviewItemListQuerySchema) {}
class ReviewItemListDto extends createZodDto(reviewItemListSchema) {}
class ReviewItemDetailDto extends createZodDto(reviewItemDetailSchema) {}
class ReviewItemStatusDto extends createZodDto(reviewItemStatusSchema) {}
class ReviewDecisionRequestDto extends createZodDto(reviewDecisionRequestSchema) {}
class SegmentOverrideRequestDto extends createZodDto(segmentOverrideRequestSchema) {}
class SegmentOverrideDto extends createZodDto(segmentOverrideSchema) {}

@ApiTags('admin-review-items')
@Controller('api/v1/admin/review-items')
export class ReviewItemsController {
  constructor(private readonly queue: RouteDistanceQueue) {}

  @Get()
  @Staff('ROUTE_DISTANCE_DECIDE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listReviewItems',
    summary: 'Open review items, overdue first then oldest, with the trip facts',
  })
  @ApiOkResponse({ type: ReviewItemListDto })
  list(@Query() query: ReviewItemListQueryDto): Promise<ReviewItemListResponse> {
    return this.queue.list(query);
  }

  @Get(':id')
  @Staff('ROUTE_DISTANCE_DECIDE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getReviewItem',
    summary: 'A review item with its history and the trip stops',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ReviewItemDetailDto })
  detail(@Param('id') id: string): Promise<ReviewItemDetailResponse> {
    return this.queue.detail(pathId(id));
  }

  @Post(':id/start')
  @Staff('ROUTE_DISTANCE_DECIDE')
  @HttpCode(200)
  @ApiOperation({ operationId: 'startReviewItem', summary: 'Take an open review item' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ReviewItemStatusDto })
  start(@Param('id') id: string): Promise<ReviewItemStatusResponse> {
    return this.queue.start(pathId(id), staffActor());
  }

  @Post(':id/route-distance/accept-fallback')
  @Staff('ROUTE_DISTANCE_DECIDE')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'acceptRouteDistanceFallback',
    summary: 'Accept the straight-line fallback distances; the item closes',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ReviewItemStatusDto })
  acceptFallback(
    @Param('id') id: string,
    @Body() body: ReviewDecisionRequestDto,
  ): Promise<ReviewItemStatusResponse> {
    return this.queue.acceptFallback(pathId(id), body, staffActor());
  }

  @Post(':id/route-distance/override')
  @Staff('ROUTE_DISTANCE_DECIDE')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'overrideRouteSegmentDistance',
    summary: 'Set one segment distance; the item closes when no fallback segment is left',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: SegmentOverrideDto })
  override(
    @Param('id') id: string,
    @Body() body: SegmentOverrideRequestDto,
  ): Promise<SegmentOverrideResponse> {
    return this.queue.overrideSegment(pathId(id), body, staffActor());
  }

  @Post(':id/close')
  @Staff('ROUTE_DISTANCE_DECIDE')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'closeReviewItem',
    summary: 'Close a review item whose subject no longer needs a decision',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ReviewItemStatusDto })
  close(
    @Param('id') id: string,
    @Body() body: ReviewDecisionRequestDto,
  ): Promise<ReviewItemStatusResponse> {
    return this.queue.close(pathId(id), body, staffActor());
  }
}
