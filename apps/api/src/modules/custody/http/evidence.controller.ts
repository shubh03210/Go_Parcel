// Evidence photos of a delivery (custody spec §9.1, §9.2, §9.4, §14; arch §8.10; HAND-003, HAND-007; P6-06). User
// routes behind the access route guard; they serve SUSPENDED accounts (a handover photo is never blocked, BR-41).
//   POST /api/v1/deliveries/{id}/evidence                  party per §9.1; { stage, sha256, sizeBytes, contentType,
//        capturedAt } → 201 { evidenceId, uploadUrl, expiresAt }. `EVIDENCE_RATE_LIMIT` per delivery. VALIDATION_FAILED,
//        STATE_CONFLICT, NOT_FOUND
//   POST /api/v1/deliveries/{id}/evidence/{eid}/complete   the uploader → 200 { evidenceId, stage, status, uploadedAt };
//        422 CHECKSUM_MISMATCH (`reason`), NOT_FOUND
//   GET  /api/v1/deliveries/{id}/evidence                  party per §9.4 → { items } with signed URLs (≤ 5 min)
// Mutations need an Idempotency-Key (kernel).
import {
  EVIDENCE_RATE_LIMIT,
  type EvidenceList,
  evidenceListSchema,
  type EvidenceStored,
  evidenceStoredSchema,
  type EvidenceUpload,
  evidenceUploadRequestSchema,
  evidenceUploadSchema,
} from '@goparcel/contracts';
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Header,
  HttpCode,
  Injectable,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { User } from '../../../platform/authz/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { RateLimiter } from '../../../platform/rate-limit/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { AccountStatusGuard, ServesAccountStatus } from '../../access/contracts/index.js';
import { Evidence } from '../application/evidence.js';

class EvidenceUploadRequestDto extends createZodDto(evidenceUploadRequestSchema) {}
class EvidenceUploadDto extends createZodDto(evidenceUploadSchema) {}
class EvidenceStoredDto extends createZodDto(evidenceStoredSchema) {}
class EvidenceListDto extends createZodDto(evidenceListSchema) {}

function userId(): string {
  const actor = RequestContext.actor();
  if (actor?.type !== 'USER') throw new DomainError('UNAUTHENTICATED');
  return actor.id;
}

/** `evidence:delivery:<id>` (custody spec §9.2, §20; `EVIDENCE_RATE_LIMIT`), taken before the command. */
@Injectable()
export class EvidenceRateLimit implements CanActivate {
  constructor(private readonly rateLimiter: RateLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ params?: { id?: unknown } }>();
    const id = typeof req.params?.id === 'string' ? req.params.id : 'unknown';
    await this.rateLimiter.take(`evidence:delivery:${id.toLowerCase()}`, EVIDENCE_RATE_LIMIT);
    return true;
  }
}

@ApiTags('custody')
@Controller('api/v1/deliveries')
@UseGuards(AccountStatusGuard)
export class EvidenceController {
  constructor(private readonly evidence: Evidence) {}

  @Post(':id/evidence')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @UseGuards(EvidenceRateLimit)
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'requestEvidenceUpload',
    summary:
      'A signed, write-once upload URL for a packing, handover or exception photo (give its SHA-256; retry until expiresAt)',
  })
  @ApiCreatedResponse({ type: EvidenceUploadDto })
  async request(
    @Param('id') id: string,
    @Body() body: EvidenceUploadRequestDto,
  ): Promise<EvidenceUpload> {
    const grant = await this.evidence.requestUpload(userId(), id, {
      stage: body.stage,
      sha256: body.sha256,
      sizeBytes: body.sizeBytes,
      contentType: body.contentType,
      capturedAt: new Date(body.capturedAt),
    });
    return {
      evidenceId: grant.evidenceId,
      uploadUrl: grant.uploadUrl,
      expiresAt: grant.expiresAt.toISOString(),
    };
  }

  @Post(':id/evidence/:eid/complete')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'completeEvidenceUpload',
    summary:
      'The photo was uploaded: the server checks size, type and SHA-256 and stores it with the server time (422 CHECKSUM_MISMATCH → retry)',
  })
  @ApiOkResponse({ type: EvidenceStoredDto })
  async complete(@Param('id') id: string, @Param('eid') eid: string): Promise<EvidenceStored> {
    const stored = await this.evidence.complete(userId(), id, eid);
    return {
      evidenceId: stored.evidenceId,
      stage: stored.stage,
      status: stored.status,
      uploadedAt: stored.uploadedAt.toISOString(),
    };
  }

  @Get(':id/evidence')
  @User()
  @ServesAccountStatus('SUSPENDED')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listDeliveryEvidence',
    summary:
      'Photos of the delivery the viewer may see (sender: all; traveler: own handover photos), signed URLs of ≤ 5 min',
  })
  @ApiOkResponse({ type: EvidenceListDto })
  async list(@Param('id') id: string): Promise<EvidenceList> {
    const photos = await this.evidence.listForUser(userId(), id);
    return {
      items: photos.map((p) => ({
        evidenceId: p.evidenceId,
        stage: p.stage,
        status: p.status,
        capturedAt: p.capturedAt?.toISOString() ?? null,
        uploadedAt: p.uploadedAt?.toISOString() ?? null,
        integrityFailed: p.integrityFailed,
        url: p.url,
        urlExpiresAt: p.expiresAt.toISOString(),
      })),
    };
  }
}
