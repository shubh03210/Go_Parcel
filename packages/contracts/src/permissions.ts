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
