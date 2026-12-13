// Signed-in sessions answered by Playwright instead of the API (page.route), for suites that test the shell
// and the console chrome rather than sign-in: they then run the same on a local stack and on staging, and
// need no WhatsApp code. The real sign-in journeys are in auth.spec.ts.
import type { components } from '@goparcel/api-client';
import type { Page } from '@playwright/test';

type Me = components['schemas']['Me'];
type StaffMe = components['schemas']['StaffMe'];

const inAnHour = (): string => new Date(Date.now() + 3_600_000).toISOString();

export const FAKE_ME: Me = {
  id: '00000000-0000-4000-8000-00000000e2e1',
  status: 'ACTIVE',
  statusReason: null,
  restrictionReasons: [],
  phoneLast4: '4321',
  profile: {
    displayFirstName: 'Asha',
    lastNameInitial: null,
    nameFromKyc: false,
    email: null,
    emailVerified: false,
    emergencyContact: null,
    needsProfile: false,
  },
  preferences: { language: 'en', whatsappOptIn: true, marketingOptIn: false },
  kyc: { status: 'NOT_STARTED', retriesLeft: 3 },
  reconsent: [],
  hasEmergencyContact: false,
  deletionDueAt: null,
};

export const FAKE_STAFF: StaffMe = {
  id: '00000000-0000-4000-8000-00000000e2e2',
  name: 'Test Operator',
  roles: ['OPS'],
};

/** The refresh cookie "works" and GET /api/v1/me answers `me`. */
export async function mockUserSession(page: Page, me: Me = FAKE_ME): Promise<void> {
  await page.route('**/api/v1/auth/refresh', (route) =>
    route.fulfill({ json: { accessToken: 'e2e-user-token', expiresAt: inAnHour() } }),
  );
  await page.route('**/api/v1/me', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: me }) : route.fallback(),
  );
}

/** The staff refresh cookie "works" and GET /api/v1/admin/me answers `staff`. */
export async function mockStaffSession(page: Page, staff: StaffMe = FAKE_STAFF): Promise<void> {
  await page.route('**/api/v1/admin/auth/refresh', (route) =>
    route.fulfill({ json: { accessToken: 'e2e-staff-token', expiresAt: inAnHour() } }),
  );
  await page.route('**/api/v1/admin/me', (route) => route.fulfill({ json: staff }));
}

/** An RFC 9457 problem body as the API sends it, with optional safe extras and headers (Retry-After). */
export function problem(
  status: number,
  code: string,
  extra: Readonly<Record<string, unknown>> = {},
  headers: Readonly<Record<string, string>> = {},
): { status: number; contentType: string; body: string; headers: Record<string, string> } {
  return {
    status,
    contentType: 'application/problem+json',
    headers: { ...headers },
    body: JSON.stringify({
      type: 'about:blank',
      title: code,
      status,
      code,
      requestId: 'e2e',
      ...extra,
    }),
  };
}
