// Staff console shell (P1-22) on the admin host: menu, dashboard, section pages, host isolation and the
// stricter CSP (architecture §9.4). Needs ADMIN_URL (CI: http://admin.localhost:3001); staging has no admin
// host yet, so the suite is skipped there. The staff session is mocked (support/session.ts): staff accounts
// are created only by the interactive seed (TOTP), so the sign-in screens run against mocked endpoints.
import { expect, test } from '@playwright/test';
import { seriousAxe } from './support/axe';
import { collectCspErrors } from './support/csp';
import { kycSummary, pendingTicket, reviewApi, reviewItem } from './support/review';
import { FAKE_STAFF, mockStaffSession, problem } from './support/session';

const ADMIN_URL = process.env['ADMIN_URL'];
const DESKTOP = { width: 1280, height: 900 };

test.describe('staff console', () => {
  test.skip(ADMIN_URL === undefined, 'no admin host in this environment');

  test('desktop: sidebar menu, dashboard tiles (review queue counts), no CSP violations', async ({
    page,
  }) => {
    await mockStaffSession(page);
    const api = await reviewApi(page);
    api.on('GET', '/admin/kyc/reviews', {
      json: { items: [kycSummary()], nextCursor: null, counts: { inReview: 4, overdue: 1 } },
    });
    api.on('GET', '/admin/tickets', {
      json: { items: [pendingTicket()], nextCursor: null, counts: { pending: 2 } },
    });
    api.on('GET', '/admin/review-items', {
      json: { items: [reviewItem()], nextCursor: null, counts: { open: 1, overdue: 0 } },
    });
    await page.setViewportSize(DESKTOP);
    const errors = collectCspErrors(page);
    const res = await page.goto(`${ADMIN_URL}/`);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
    await expect(page.getByTestId('simulation-banner')).toBeVisible();
    await expect(page.getByTestId('staff-name')).toHaveText(FAKE_STAFF.name);

    const menu = page.getByRole('navigation', { name: 'Console menu' }).first();
    await expect(menu).toBeVisible();
    for (const item of [
      'KYC review',
      'Disputes and appeals',
      'Emergency switches',
      'Pending approvals',
    ]) {
      await expect(menu.getByRole('link', { name: item })).toBeVisible();
    }
    await expect(menu.getByRole('link', { name: 'Dashboard' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // P3-10: the KYC, ticket and route-distance tiles show their counts; the others are not built yet.
    await expect(page.getByTestId('tile-count-kyc')).toHaveText('4');
    await expect(page.getByTestId('queue-kyc')).toContainText('1 overdue');
    await expect(page.getByTestId('tile-count-tickets')).toHaveText('2');
    await expect(page.getByTestId('queue-tickets')).toContainText('Oldest 5 h');
    await expect(page.getByTestId('tile-count-routes')).toHaveText('1');
    await expect(page.getByTestId('queue-routes')).toContainText('Oldest');
    await expect(page.getByTestId('queue-disputes')).toContainText('No data yet');
    await expect(page.locator('[data-testid^="queue-"]')).toHaveCount(11);

    // Client navigation through the rewrite keeps the visible URL and marks the new item.
    await menu.getByRole('link', { name: 'KYC review' }).click();
    await expect(page).toHaveURL(`${ADMIN_URL}/kyc`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('KYC review');
    await expect(menu.getByRole('link', { name: 'KYC review' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    expect(await seriousAxe(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('narrow screens fold the menu into a disclosure', async ({ page }) => {
    await mockStaffSession(page);
    const errors = collectCspErrors(page);
    await page.goto(`${ADMIN_URL}/switches`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Emergency switches');
    const menu = page.getByRole('navigation', { name: 'Console menu' }).last();
    await expect(menu).toBeHidden();
    await page.getByText('Console menu', { exact: true }).click();
    await expect(menu.getByRole('link', { name: 'Emergency switches' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    expect(errors).toEqual([]);
  });

  test('signed out: the console goes to staff sign-in (WhatsApp code + authenticator)', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    await page.route('**/api/v1/admin/auth/refresh', (route) =>
      route.fulfill(problem(401, 'UNAUTHENTICATED')),
    );
    await page.goto(`${ADMIN_URL ?? ''}/kyc`);
    await expect(page).toHaveURL(`${ADMIN_URL ?? ''}/login`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Staff sign-in');
    expect(await seriousAxe(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('first staff sign-in: codes, authenticator enrolment, then the console', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const secret = 'JBSWY3DPEHPK3PXP';
    const bodies: Record<string, unknown> = {};
    await page.route('**/api/v1/admin/auth/refresh', (route) =>
      route.fulfill(problem(401, 'UNAUTHENTICATED')),
    );
    await page.route('**/api/v1/admin/auth/otp', (route) => {
      bodies['otp'] = route.request().postDataJSON();
      return route.fulfill({
        json: {
          challengeId: '00000000-0000-4000-8000-0000000000c1',
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        },
      });
    });
    await page.route('**/api/v1/admin/auth/verify', (route) => {
      bodies['verify'] = route.request().postDataJSON();
      return route.fulfill({
        json: {
          result: 'TOTP_ENROLMENT_REQUIRED',
          stepToken: 'e2e-step',
          otpauthUri: `otpauth://totp/GoParcel:ops?secret=${secret}&issuer=GoParcel`,
        },
      });
    });
    await page.route('**/api/v1/admin/auth/totp-enrolment', async (route) => {
      bodies['enrol'] = route.request().postDataJSON();
      // From here on the console asks for the signed-in staff member (and the dashboard for its queues).
      await mockStaffSession(page);
      await reviewApi(page);
      return route.fulfill({
        json: {
          result: 'SESSION',
          accessToken: 'e2e-staff-token',
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
        },
      });
    });

    await page.goto(`${ADMIN_URL ?? ''}/login`);
    await page.getByLabel('Staff mobile number').fill('9876543210');
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.getByRole('textbox', { name: 'Digit 1 of 6' }).click();
    await page.keyboard.type('123456');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByTestId('totp-secret')).toHaveText(secret);
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByLabel('Authenticator code').fill('654321');
    await page.getByRole('button', { name: 'Confirm and sign in' }).click();

    await expect(page).toHaveURL(`${ADMIN_URL ?? ''}/`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
    await expect(page.getByTestId('staff-name')).toHaveText(FAKE_STAFF.name);
    expect(bodies).toEqual({
      otp: { phone: '+919876543210' },
      verify: { challengeId: '00000000-0000-4000-8000-0000000000c1', code: '123456' },
      enrol: { stepToken: 'e2e-step', totp: '654321' },
    });
    expect(errors).toEqual([]);
  });

  test('strict CSP with a fresh nonce, no-store and anti-framing headers', async ({ request }) => {
    const first = await request.get(`${ADMIN_URL}/`);
    const second = await request.get(`${ADMIN_URL}/`);
    const csp = first.headers()['content-security-policy'] ?? '';
    for (const directive of [
      "default-src 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "connect-src 'self'",
    ]) {
      expect(csp).toContain(directive);
    }
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]{24}' 'strict-dynamic'/);
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(second.headers()['content-security-policy']).not.toBe(csp);
    expect(first.headers()['cache-control']).toContain('no-store');
    expect(first.headers()['x-frame-options']).toBe('DENY');
    expect(first.headers()['referrer-policy']).toBe('no-referrer');

    // Every inline script Next renders carries the nonce.
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    const html = await first.text();
    const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const tag of scripts) expect(tag).toContain(`nonce="${nonce}"`);
  });

  test('T-SEC-02 (hosts): only console routes exist on the admin host, and the console is not on the app host', async ({
    page,
  }) => {
    expect((await page.goto(`${ADMIN_URL}/home`))?.status()).toBe(404);
    expect((await page.goto(`${ADMIN_URL}/no-such-queue`))?.status()).toBe(404);
    const redirected = await page.goto(`${ADMIN_URL}/admin/kyc`);
    expect(redirected?.url()).toBe(`${ADMIN_URL}/kyc`);
    expect((await page.goto('/admin'))?.status()).toBe(404);
    expect((await page.goto('/admin/kyc'))?.status()).toBe(404);
    const app = await page.request.get('/home');
    expect(app.headers()['content-security-policy']).toBeUndefined();
  });
});
