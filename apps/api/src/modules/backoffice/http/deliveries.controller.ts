// Staff delivery monitor `/admin/deliveries` (custody spec §13, §14, OP-33; App Flow §11.1; arch §13.4; PRD ADMIN-005,
// §3.5 "View delivery details" 👁; P6-09a). Admin host only; `@Staff('DELIVERY_VIEW')` (SUPPORT, OPS, FINANCE,
// SENIOR_ADMIN). Read-only; nothing here is cached. Evidence photos stay behind `POST …/evidence/{eid}/view` with a
// reason (`delivery-evidence.controller.ts`, §9.4); report text behind the support case (`SUPPORT_CASE_VIEW`).
//   GET /api/v1/admin/deliveries?view=today|overdue|pending-sync|claims|exceptions|early&cursor=&limit=
//       keyset page, oldest problem first; ids, statuses, times, flags and counts only. FORBIDDEN, VALIDATION_FAILED
//   GET /api/v1/admin/deliveries/{id}   timeline, review items, support cases; each read audited (`DELIVERY_VIEW`).
//       FORBIDDEN, NOT_FOUND
import {
  type DeliveryMonitorDetailResponse,
  deliveryMonitorDetailSchema,
  type DeliveryMonitorListResponse,
  deliveryMonitorListSchema,
  deliveryMonitorQuerySchema,
} from '@goparcel/contracts';
import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Staff } from '../../../platform/authz/index.js';
import { DeliveryMonitorReads } from '../application/delivery-monitor.js';
import { pathId, staffActor } from '../application/queue-support.js';

class DeliveryMonitorQueryDto extends createZodDto(deliveryMonitorQuerySchema) {}
class DeliveryMonitorListDto extends createZodDto(deliveryMonitorListSchema) {}
class DeliveryMonitorDetailDto extends createZodDto(deliveryMonitorDetailSchema) {}

@ApiTags('admin-deliveries')
@Controller('api/v1/admin/deliveries')
export class DeliveriesMonitorController {
  constructor(private readonly monitor: DeliveryMonitorReads) {}

  @Get()
  @Staff('DELIVERY_VIEW')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listMonitorDeliveries',
    summary:
      'Delivery monitor: today, overdue, pending sync, handover claims, exceptions and lockouts, early deliveries',
  })
  @ApiOkResponse({ type: DeliveryMonitorListDto })
  list(@Query() query: DeliveryMonitorQueryDto): Promise<DeliveryMonitorListResponse> {
    return this.monitor.list(query);
  }

  @Get(':id')
  @Staff('DELIVERY_VIEW')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getMonitorDelivery',
    summary:
      'A delivery with its custody timeline, review items and support cases; the read is audited',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: DeliveryMonitorDetailDto })
  detail(@Param('id') id: string): Promise<DeliveryMonitorDetailResponse> {
    return this.monitor.detail(pathId(id), staffActor());
  }
}
