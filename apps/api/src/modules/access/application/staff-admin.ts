// Staff commands owned by access (access spec §6.4, §3.7; PRD §3.5; arch §10.1):
// - `STAFF_CREATE` (SA, ⚠): an ACTIVE staff user with no roles (OP-13); audited in its transaction.
// - `STAFF_ROLE_GRANT`, `STAFF_ROLE_REVOKE` (SA, ✋): proposed through the kernel `approvals` (202 APPROVAL_REQUIRED)
//   and executed by their registered handlers in the approver's transaction: the grant row names proposer,
//   approver and approval; a revoke ends the grant and revokes every session of the person (`ADMIN`, §6.2).
// Lock order (§2.4, OP-4): approval (rank 0, the kernel) → idn_staff_user (0.5) → its grants → idn_session.
import {
  type Actor,
  APPROVAL_TTL_HOURS,
  normalizePhoneE164,
  STAFF_ROLES,
  type StaffRole,
} from '@goparcel/contracts';
import { Injectable, type OnModuleInit, Optional } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { z } from 'zod';
import { type ApprovalContext, Approvals } from '../../../platform/approvals/index.js';
import { Audit } from '../../../platform/audit/index.js';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import {
  activeGrants,
  activeHolders,
  insertGrant,
  insertStaffUser,
  revokeGrant,
  seniorAdminLock,
  staffById,
  staffProfile,
} from '../infrastructure/staff.sql.js';
import { Sessions } from './sessions.js';

const HOUR_MS = 60 * 60 * 1000;

/** Fewest active senior administrators a role removal may leave: two, so two-person commands stay possible. */
export const MIN_SENIOR_ADMINS = 2;

/** Approval payload `data` of both role commands: ids and codes only (schema §8.4). */
const rolePayload = z.object({ staffUserId: z.uuid(), role: z.enum(STAFF_ROLES) }).strict();
type RolePayload = z.infer<typeof rolePayload>;

export interface StaffProfile {
  readonly id: string;
  readonly name: string;
  readonly roles: readonly StaffRole[];
}

@Injectable()
export class StaffAdmin implements OnModuleInit {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly audit: Audit,
    private readonly sessions: Sessions,
    @Optional() private readonly approvals?: Approvals,
  ) {}

  onModuleInit(): void {
    // The two-person role commands run only as executed approvals (platform spec §7.2; access spec §6.4).
    this.approvals?.register('STAFF_ROLE_GRANT', (payload, context) =>
      this.executeGrant(rolePayload.parse(payload), context),
    );
    this.approvals?.register('STAFF_ROLE_REVOKE', (payload, context) =>
      this.executeRevoke(rolePayload.parse(payload), context),
    );
  }

  /** `GET /admin/me`: name and active roles, read from the database (not the token). */
  async profile(staffUserId: string): Promise<StaffProfile> {
    const [row] = await this.db.query(staffProfile, staffUserId);
    if (row === undefined) throw new DomainError('UNAUTHENTICATED');
    return { id: staffUserId, name: row.name, roles: row.roles.filter(isStaffRole) };
  }

  /** `STAFF_CREATE` (OP-13). A number that already has a staff account → `STATE_CONFLICT`. */
  async create(
    input: { readonly name: string; readonly phone: string; readonly reason: string },
    actor: Actor,
  ): Promise<{ staffUserId: string }> {
    const phone = normalizePhoneE164(input.phone);
    return this.db.tx(async () => {
      const now = this.clock.now();
      const staffUserId = uuidv7({ msecs: now.getTime() });
      const [created] = await this.db.query(
        insertStaffUser,
        staffUserId,
        now,
        input.name.trim(),
        await this.crypto.encrypt(
          Buffer.from(phone, 'utf8'),
          `idn_staff_user.phone_enc:${staffUserId}`,
        ),
        this.crypto.blindIndex('PHONE', phone),
        null,
      );
      if (created === undefined) throw new DomainError('STATE_CONFLICT');
      await this.audit.record({
        action: 'STAFF_CREATE',
        entityType: 'idn_staff_user',
        entityId: staffUserId,
        reasonCode: input.reason,
        actor,
        before: null,
        after: { staffUserId, status: 'ACTIVE', roles: [], phoneLast4: phone.slice(-4) },
      });
      return { staffUserId };
    });
  }

  /** Proposes `STAFF_ROLE_GRANT`; the caller answers `202 APPROVAL_REQUIRED` with the id. */
  async proposeGrant(
    staffUserId: string,
    role: StaffRole,
    reason: string,
    actor: Actor,
  ): Promise<{ approvalId: string }> {
    const roles = await this.currentRoles(staffUserId, { requireActive: true });
    if (roles.includes(role)) throw new DomainError('STATE_CONFLICT');
    return this.propose('STAFF_ROLE_GRANT', { staffUserId, role }, reason, actor);
  }

  /** Proposes `STAFF_ROLE_REVOKE`; the person must hold the role (`NOT_FOUND` otherwise). */
  async proposeRevoke(
    staffUserId: string,
    role: StaffRole,
    reason: string,
    actor: Actor,
  ): Promise<{ approvalId: string }> {
    const roles = await this.currentRoles(staffUserId, { requireActive: false });
    if (!roles.includes(role)) throw new DomainError('NOT_FOUND');
    if (role === 'SENIOR_ADMIN') await this.requireSeniorAdminsLeft();
    return this.propose('STAFF_ROLE_REVOKE', { staffUserId, role }, reason, actor);
  }

  private async propose(
    action: 'STAFF_ROLE_GRANT' | 'STAFF_ROLE_REVOKE',
    data: RolePayload,
    reason: string,
    actor: Actor,
  ): Promise<{ approvalId: string }> {
    if (this.approvals === undefined)
      throw new Error('staff role commands need the kernel approvals');
    return this.approvals.propose({
      action,
      targetType: 'idn_staff_user',
      targetId: data.staffUserId,
      payload: data,
      reasonCode: reason,
      proposer: actor,
      expiresAt: new Date(this.clock.now().getTime() + APPROVAL_TTL_HOURS * HOUR_MS),
    });
  }

  /** The approved grant (in the approver's transaction, after the kernel locked the approval). */
  private async executeGrant(data: RolePayload, context: ApprovalContext): Promise<void> {
    const before = await this.lockForChange(data.staffUserId, { requireActive: true });
    if (before.includes(data.role)) throw new DomainError('STATE_CONFLICT');
    const now = this.clock.now();
    await this.db.execute(
      insertGrant,
      uuidv7({ msecs: now.getTime() }),
      now,
      data.staffUserId,
      data.role,
      context.proposedBy,
      context.approvedBy,
      context.approvalId,
    );
    await this.audit.record({
      action: 'STAFF_ROLE_GRANT',
      entityType: 'idn_staff_user',
      entityId: data.staffUserId,
      reasonCode: context.reasonCode,
      actor: approverOf(context),
      before: { roles: before },
      after: {
        roles: [...before, data.role].sort(),
        grantedBy: context.proposedBy,
        approvedBy: context.approvedBy,
        approvalId: context.approvalId,
      },
    });
  }

  /** The approved removal: ends the grant and revokes every session of the person (`ADMIN`). */
  private async executeRevoke(data: RolePayload, context: ApprovalContext): Promise<void> {
    const before = await this.lockForChange(data.staffUserId, { requireActive: false });
    if (data.role === 'SENIOR_ADMIN') await this.requireSeniorAdminsLeft();
    const now = this.clock.now();
    const ended = await this.db.query(
      revokeGrant,
      data.staffUserId,
      data.role,
      now,
      context.proposedBy,
    );
    if (ended.length === 0) throw new DomainError('NOT_FOUND');
    const revokedSessions = await this.sessions.revokeAll(
      { type: 'STAFF', id: data.staffUserId },
      'ADMIN',
    );
    await this.audit.record({
      action: 'STAFF_ROLE_REVOKE',
      entityType: 'idn_staff_user',
      entityId: data.staffUserId,
      reasonCode: context.reasonCode,
      actor: approverOf(context),
      before: { roles: before },
      after: {
        roles: before.filter((r) => r !== data.role),
        revokedBy: context.proposedBy,
        approvedBy: context.approvedBy,
        approvalId: context.approvalId,
        revokedSessions,
      },
    });
  }

  /** Locks the staff user and their grants (ranks 0.5, 0.6) and returns the active roles. */
  private async lockForChange(
    staffUserId: string,
    options: { readonly requireActive: boolean },
  ): Promise<StaffRole[]> {
    await this.db.lockSet([
      { table: 'idn_staff_user', keys: [staffUserId] },
      { table: 'idn_staff_role_grant', keys: [staffUserId] },
    ]);
    return this.currentRoles(staffUserId, options);
  }

  private async currentRoles(
    staffUserId: string,
    options: { readonly requireActive: boolean },
  ): Promise<StaffRole[]> {
    if (!isUuid(staffUserId)) throw new DomainError('NOT_FOUND');
    const [staff] = await this.db.query(staffById, staffUserId);
    if (staff === undefined) throw new DomainError('NOT_FOUND');
    if (options.requireActive && staff.status !== 'ACTIVE') {
      throw new DomainError('STATE_CONFLICT', { currentStatus: staff.status });
    }
    return (await this.db.query(activeGrants, staffUserId)).map((g) => g.role).filter(isStaffRole);
  }

  /**
   * A senior-administrator removal must leave at least MIN_SENIOR_ADMINS active ones, or nobody could approve a
   * two-person command again (and the seed refuses to run while one exists). Serialised by an advisory lock.
   */
  private async requireSeniorAdminsLeft(): Promise<void> {
    await this.db.tx(async () => {
      await this.db.query(seniorAdminLock);
      const [row] = await this.db.query(activeHolders, 'SENIOR_ADMIN');
      if ((row?.n ?? 0) - 1 < MIN_SENIOR_ADMINS) {
        throw new DomainError('STATE_CONFLICT', { currentStatus: 'LAST_SENIOR_ADMINS' });
      }
    });
  }
}

/** The executing approver; roles were checked by the kernel (platform spec §7.2). */
function approverOf(context: ApprovalContext): Actor {
  return { type: 'STAFF', id: context.approvedBy };
}

function isStaffRole(value: string): value is StaffRole {
  return (STAFF_ROLES as readonly string[]).includes(value);
}
