// Staff evidence routes `/admin/deliveries/{id}/evidence…` (custody spec §9.4, §9.6, §14, OP-13; HAND-007, BR-15;
// P6-06). Admin host only; reason required; commands need an Idempotency-Key. Nothing here is cached.
//   POST /api/v1/admin/deliveries/{id}/evidence/{eid}/view   `@Staff('EVIDENCE_VIEW')` (S, O, SA) { reasonCode, note? }
//        → { url (≤ 5 min), … }; each view logged in `cur_evidence_access`. FORBIDDEN, VALIDATION_FAILED, NOT_FOUND,
//        STATE_CONFLICT
//   POST /api/v1/admin/deliveries/{id}/evidence-export       `@Staff('EVIDENCE_EXPORT')` (O, SA) { reasonCode, note? }
//        → 201 { exportId, downloadUrl (≤ 5 min), … }. FORBIDDEN, VALIDATION_FAILED, NOT_FOUND, STATE_CONFLICT
import {
  type EvidenceExportResponse,
  evidenceExportRequestSchema,
  evidenceExportSchema,
  type EvidenceViewResponse,
  evidenceViewRequestSchema,
  evidenceViewSchema,
} from '@goparcel/contracts';
import { Body, Controller, Header, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Staff } from '../../../platform/authz/index.js';
import { EvidenceAccessCommands } from '../application/evidence-access.js';
import { pathId, staffActor } from '../application/queue-support.js';

class EvidenceViewRequestDto extends createZodDto(evidenceViewRequestSchema) {}
class EvidenceViewDto extends createZodDto(evidenceViewSchema) {}
class EvidenceExportRequestDto extends createZodDto(evidenceExportRequestSchema) {}
class EvidenceExportDto extends createZodDto(evidenceExportSchema) {}

@ApiTags('admin-evidence')
@Controller('api/v1/admin/deliveries')
export class DeliveryEvidenceController {
  constructor(private readonly commands: EvidenceAccessCommands) {}

  @Post(':id/evidence/:eid/view')
  @Staff('EVIDENCE_VIEW')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'viewEvidenceAsStaff',
    summary: 'A signed link (≤ 5 min) to one evidence photo, with a reason; the view is logged',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'eid', format: 'uuid' })
  @ApiOkResponse({ type: EvidenceViewDto })
  view(
    @Param('id') id: string,
    @Param('eid') eid: string,
    @Body() body: EvidenceViewRequestDto,
  ): Promise<EvidenceViewResponse> {
    return this.commands.view(pathId(id), pathId(eid), body, staffActor());
  }

  @Post(':id/evidence-export')
  @Staff('EVIDENCE_EXPORT')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'exportDeliveryEvidence',
    summary:
      'A signed evidence export (ZIP of the originals, manifest.json, detached Ed25519 manifest.sig, PUBLIC_KEY.txt), with a reason',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: EvidenceExportDto })
  export(
    @Param('id') id: string,
    @Body() body: EvidenceExportRequestDto,
  ): Promise<EvidenceExportResponse> {
    return this.commands.export(pathId(id), body, staffActor());
  }
}
