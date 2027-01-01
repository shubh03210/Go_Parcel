// Staff roles and the permission map (PRD §3.5; architecture §10.1; platform spec §7.2, §7.4). Encoded once
// here; guards, approvals and (from P2) the generated authorisation-matrix test read it. Each module adds
// its staff commands with its own task, in the same pull request as the PRD row they implement.
export const STAFF_ROLES = ['SUPPORT', 'OPS', 'FINANCE', 'SENIOR_ADMIN'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/**
 * How a permitted role may run a command (PRD §3.5 legend): `AUDITED` = ⚠ allowed with reason code and audit;
 * `TWO_PERSON` = ✋ needs a second approver (proposer ≠ approver), both holding a permitted role.
 */
export type CommandMode = 'AUDITED' | 'TWO_PERSON';

export interface StaffCommand {
  readonly roles: readonly StaffRole[];
  readonly mode: CommandMode;
  /** The PRD §3.5 row it implements. */
  readonly prd: string;
}

export const STAFF_COMMANDS = {
  // Kernel commands (platform spec §6.4). Endpoints are backoffice (ADMIN-007).
  SWITCH_PAUSE: {
    roles: ['SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Pause via emergency switch (PD-40)',
  },
  SWITCH_RESUME: {
    roles: ['SENIOR_ADMIN'],
    mode: 'TWO_PERSON',
    prd: 'Resume via emergency switch (PD-40)',
  },
  // Access staff commands (access spec §6.4, P2-05). Endpoints under /api/v1/admin/staff (access spec §11.2).
  STAFF_CREATE: {
    roles: ['SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Create staff accounts (no roles)',
  },
  STAFF_ROLE_GRANT: {
    roles: ['SENIOR_ADMIN'],
    mode: 'TWO_PERSON',
    prd: 'Grant staff roles',
  },
  STAFF_ROLE_REVOKE: {
    roles: ['SENIOR_ADMIN'],
    mode: 'TWO_PERSON',
    prd: 'Grant staff roles',
  },
  // Account commands of access (access spec §6.4, §9.4, P2-08); the staff endpoints are backoffice (P8-04a, P9-07b).
  USER_SUSPEND: {
    roles: ['OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Restrict / suspend account',
  },
  USER_REINSTATE: {
    roles: ['SENIOR_ADMIN'],
    mode: 'TWO_PERSON',
    prd: 'Reinstate suspended account',
  },
  // Restriction commands of access (access spec §6.4, §10, P2-08a); the staff endpoints are backoffice (P9-07b).
  USER_RESTRICT: {
    roles: ['OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Restrict / suspend account',
  },
  USER_LIFT_RESTRICTION: {
    roles: ['OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Lift a restriction (`RELIABILITY`, `RISK`, `STAFF`; never `DUES`, PD-58)',
  },
  // Backoffice review queues (backoffice spec §10, P3-10a; App Flow §11.2). Read routes of a queue use the queue's
  // decide command for the role check and write no audit row (backoffice OP-13, platform spec §7.4).
  KYC_REVIEW_DECIDE: {
    roles: ['OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'KYC approve / reject (manual)',
  },
  TICKET_REVIEW_DECIDE: {
    roles: ['OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Ticket approve / reject / ask for a new upload',
  },
  ROUTE_DISTANCE_DECIDE: {
    roles: ['OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Route distance: accept fallback / override segment distance',
  },
  VEHICLE_REVIEW_DECIDE: {
    roles: ['OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Vehicle documents approve / reject (manual)',
  },
  // Payout holds of money (money spec §8.2, OP-8; P5-06): the contract checks the role and audits; the finance
  // console endpoints are P9-05.
  PAYOUT_HOLD_PLACE: {
    roles: ['OPS', 'FINANCE', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Place / release payout hold',
  },
  PAYOUT_HOLD_RELEASE: {
    roles: ['OPS', 'FINANCE', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Place / release payout hold',
  },
  // Dues write-off of money (money spec §10.8, OP-8, OP-21; PD-35, P5-07): FINANCE proposes, FINANCE or SA approves
  // (a different person); the handler posts E26 / E21. The finance console endpoints are P9-05.
  DUES_WRITE_OFF: {
    roles: ['FINANCE', 'SENIOR_ADMIN'],
    mode: 'TWO_PERSON',
    prd: 'Ledger adjustment',
  },
  // Reconciliation and reserve of money (money spec §13, OP-8; P5-09). Resolving a reconciliation item is FINANCE
  // with a reason code, audited (PRD §3.5 "Resolve reconciliation item", v2.17); funding and topping up the
  // compensation reserve (E22, OQ-17) are two-person ledger adjustments. The finance console endpoints are P9-05.
  RECONCILIATION_RESOLVE: {
    roles: ['FINANCE'],
    mode: 'AUDITED',
    prd: 'Resolve reconciliation item',
  },
  RESERVE_FUND: {
    roles: ['FINANCE', 'SENIOR_ADMIN'],
    mode: 'TWO_PERSON',
    prd: 'Ledger adjustment',
  },
  RESERVE_TOP_UP: {
    roles: ['FINANCE', 'SENIOR_ADMIN'],
    mode: 'TWO_PERSON',
    prd: 'Ledger adjustment',
  },
  // Evidence of custody (custody spec §9.4, §9.6, §20, OP-13; P6-06; HAND-007, BR-15). Endpoints are backoffice
  // (`/admin/deliveries/{id}/evidence…`); custody writes `cur_evidence_access` for each photo reached.
  EVIDENCE_VIEW: {
    roles: ['SUPPORT', 'OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'View evidence photos',
  },
  EVIDENCE_EXPORT: {
    roles: ['OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'Export evidence (signed)',
  },
  // Support cases (custody spec §11.3, OP-17, OP-29; backoffice spec §2.4; P6-07; PRD §3.5 "View support cases"): the
  // read-only staff list and detail (`GET /admin/support-cases[/{id}]`); the detail decrypts the messages and is
  // audited. Commands (start, reply, resolve, close) are P9-07.
  SUPPORT_CASE_VIEW: {
    roles: ['SUPPORT', 'OPS', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'View support cases',
  },
  // Delivery monitor (custody spec §13, OP-33; P6-09a; PRD §3.5 "View delivery details" 👁 S, O, F, SA):
  // `GET /admin/deliveries[/{id}]`. Rows carry ids, statuses, times and counts only; the detail read is audited.
  DELIVERY_VIEW: {
    roles: ['SUPPORT', 'OPS', 'FINANCE', 'SENIOR_ADMIN'],
    mode: 'AUDITED',
    prd: 'View delivery details',
  },
} as const satisfies Record<string, StaffCommand>;

export type StaffCommandName = keyof typeof STAFF_COMMANDS;

/** Two-person commands: their names are the approval actions (`approvals.register(name, handler)`). */
export type ApprovalAction = {
  [K in StaffCommandName]: (typeof STAFF_COMMANDS)[K]['mode'] extends 'TWO_PERSON' ? K : never;
}[StaffCommandName];

export function isApprovalAction(name: string): name is ApprovalAction {
  return (
    Object.hasOwn(STAFF_COMMANDS, name) &&
    STAFF_COMMANDS[name as StaffCommandName].mode === 'TWO_PERSON'
  );
}

export function roleMayRun(roles: readonly StaffRole[], command: StaffCommandName): boolean {
  const allowed: readonly StaffRole[] = STAFF_COMMANDS[command].roles;
  return roles.some((r) => allowed.includes(r));
}

/**
 * `adm_pending_approval.status` (schema §8.4; access spec §3.7, §6.5). The kernel's EXECUTED is stored as APPROVED
 * with `executed_at`.
 */
export const APPROVAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED'] as const;
export type ApprovalStatusName = (typeof APPROVAL_STATUSES)[number];

/** Lifetime of a pending two-person approval (access spec OP-15) [PROPOSED]. */
export const APPROVAL_TTL_HOURS = 24;

/**
 * Reason code of a staff command (PRD §3.5 rule 3, "reason code"): an UPPER_SNAKE_CASE code chosen in the console,
 * never free text, because it is stored in the approval and the audit log, which hold no personal data
 * (schema §8.4).
 */
export const STAFF_REASON_CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
