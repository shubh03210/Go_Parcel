// Staff commands owned by access (access spec §6.4, §11.2; PRD §3.5). `@Staff(command)` takes the permitted roles
// from the contracts permission map; a refusal is audited as AUTHZ_DENIED. Every route needs an Idempotency-Key.
// The two-person commands answer `202 APPROVAL_REQUIRED` (problem+json with `approvalId`); they execute when a
// second senior administrator approves (`POST /api/v1/admin/approvals/{id}/approve`, backoffice).
import {
  type Actor,
  type StaffCreated,
  staffCreatedSchema,
  staffCreateRequestSchema,
  STAFF_ROLES,
  type StaffRole,
  staffRoleGrantRequestSchema,
  staffRoleRevokeRequestSchema,
  approvalRequiredSchema,
} from '@goparcel/contracts';
import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { Staff } from '../../../platform/authz/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { RequestContext } from '../../../platform/request/index.js';
import { StaffAdmin } from '../application/staff-admin.js';

class StaffCreateRequestDto extends createZodDto(staffCreateRequestSchema) {}
class StaffCreatedDto extends createZodDto(staffCreatedSchema) {}
class StaffRoleGrantRequestDto extends createZodDto(staffRoleGrantRequestSchema) {}
class StaffRoleRevokeRequestDto extends createZodDto(staffRoleRevokeRequestSchema) {}
class ApprovalRequiredDto extends createZodDto(approvalRequiredSchema) {}

function staffActor(): Actor {
  const actor = RequestContext.actor();
  if (actor?.type !== 'STAFF') throw new DomainError('UNAUTHENTICATED');
  return actor;
}

/** The stored approval: `202 APPROVAL_REQUIRED` (architecture §9.1; platform spec §7.2). */
function approvalRequired(approvalId: string): never {
  throw new DomainError('APPROVAL_REQUIRED', { approvalId });
}

@ApiTags('admin-staff')
@Controller('api/v1/admin/staff')
export class StaffController {
  constructor(private readonly admin: StaffAdmin) {}

  @Post()
  @Staff('STAFF_CREATE')
  @HttpCode(201)
  @ApiOperation({
    operationId: 'createStaffUser',
    summary: 'Create a staff account with no roles (senior administrator)',
  })
  @ApiCreatedResponse({ type: StaffCreatedDto })
  async create(@Body() body: StaffCreateRequestDto): Promise<StaffCreated> {
    return this.admin.create(body, staffActor());
  }

  @Post(':id/role-grants')
  @Staff('STAFF_ROLE_GRANT')
  @ApiOperation({
    operationId: 'proposeStaffRoleGrant',
    summary: 'Propose a role grant; a second senior administrator approves it',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiAcceptedResponse({ type: ApprovalRequiredDto })
  async grant(@Param('id') id: string, @Body() body: StaffRoleGrantRequestDto): Promise<never> {
    const { approvalId } = await this.admin.proposeGrant(
      id.toLowerCase(),
      body.role,
      body.reason,
      staffActor(),
    );
    return approvalRequired(approvalId);
  }

  @Post(':id/role-grants/:role/revoke')
  @Staff('STAFF_ROLE_REVOKE')
  @ApiOperation({
    operationId: 'proposeStaffRoleRevoke',
    summary: "Propose removing a role; on approval the person's sessions are revoked",
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'role', enum: STAFF_ROLES })
  @ApiAcceptedResponse({ type: ApprovalRequiredDto })
  async revoke(
    @Param('id') id: string,
    @Param('role') role: string,
    @Body() body: StaffRoleRevokeRequestDto,
  ): Promise<never> {
    if (!(STAFF_ROLES as readonly string[]).includes(role)) throw new DomainError('NOT_FOUND');
    const { approvalId } = await this.admin.proposeRevoke(
      id.toLowerCase(),
      role as StaffRole,
      body.reason,
      staffActor(),
    );
    return approvalRequired(approvalId);
  }
}
