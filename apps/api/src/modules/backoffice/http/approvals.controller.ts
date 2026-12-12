// Backoffice approval endpoints, built early in P2-05 (access spec §11.2, OP-15; screens P9-07). Any signed-in staff
// member may call them (`@StaffSession()`): the kernel decides per approval whether the caller's roles permit its
// command, and refuses the proposer (403, audited as AUTHZ_DENIED). Approve and reject need an Idempotency-Key.
import {
  type Actor,
  type PendingApprovalList,
  pendingApprovalListSchema,
} from '@goparcel/contracts';
import { Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { StaffSession } from '../../../platform/authz/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { ApprovalQueue } from '../application/approval-queue.js';

class PendingApprovalListDto extends createZodDto(pendingApprovalListSchema) {}

function staffActor(): Actor {
  const actor = RequestContext.actor();
  if (actor?.type !== 'STAFF') throw new DomainError('UNAUTHENTICATED');
  return actor;
}

@ApiTags('admin-approvals')
@Controller('api/v1/admin/approvals')
export class ApprovalsController {
  constructor(private readonly queue: ApprovalQueue) {}

  @Get()
  @StaffSession()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listPendingApprovals',
    summary: 'Pending two-person approvals the caller may decide, oldest first',
  })
  @ApiOkResponse({ type: PendingApprovalListDto })
  async list(): Promise<PendingApprovalList> {
    return { items: await this.queue.list(staffActor()) };
  }

  @Post(':id/approve')
  @StaffSession()
  @HttpCode(204)
  @ApiOperation({
    operationId: 'approveApproval',
    summary: 'Approve and execute a pending approval (not by its proposer)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse({ description: 'Approved; the command was executed.' })
  async approve(@Param('id') id: string): Promise<void> {
    await this.queue.approve(id, staffActor());
  }

  @Post(':id/reject')
  @StaffSession()
  @HttpCode(204)
  @ApiOperation({
    operationId: 'rejectApproval',
    summary: 'Reject a pending approval (not by its proposer); nothing is executed',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse({ description: 'Rejected.' })
  async reject(@Param('id') id: string): Promise<void> {
    await this.queue.reject(id, staffActor());
  }
}
