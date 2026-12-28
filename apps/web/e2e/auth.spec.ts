// Sign-in, profile, KYC (alpha stub), sessions and account status against the real local stack (P2-10).
// Codes are read from the console messaging adapter's output (support/auth.ts), so the suite needs API_LOG
// and is skipped on staging. Test IDs: access spec §17 (T-SES-05, T-PRF-03, T-RST-09, T-SEC-02 proxy part;
// the API parts of T-SEC-01 and T-SEC-02 are in apps/api/test/access/security.test.ts).
import { expect, test } from '@playwright/test';
import {
  API_LOG,
  codeFor,
  completeProfile,
  logIn,
  logMark,
  randomPhone,
  typeCode,
} from './support/auth';
import { seriousAxe } from './support/axe';
import { restrict } from './support/db';

const ADMIN_URL = process.env['ADMIN_URL'];

test.describe('sign-in and account (local stack)', () => {
  test.skip(API_LOG === undefined, 'needs the console messaging adapter output (API_LOG)');

  // The local-stack rehearsal of the P2 exit journey (T-E2E-01 itself runs on staging with real WhatsApp).
  test('sign-up → profile → KYC (stub) → log out of all devices', async ({ page, browser }) => {
    const phone = randomPhone();

    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByLabel('Mobile number').fill(phone);
    const mark = await logMark();
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page).toHaveURL(/\/login\/verify/);
    await expect(page.getByText(`ending ${phone.slice(-4)}`)).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    await typeCode(page, await codeFor(phone, mark));

    // A new account goes to the first-run profile (App Flow §3.1).
    await expect(page).toHaveURL(/\/onboarding\/profile/);
    await expect(page.getByRole('heading', { name: 'Set up your profile' })).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    await completeProfile(page, 'Asha');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Asha');

    // KYC from the Travel tab, with the alpha stub panel.
    await page.getByRole('tab', { name: 'Travel' }).click();
    await page.getByTestId('travel-steps').getByRole('link', { name: 'Start' }).click();
    await expect(page).toHaveURL(/\/kyc\?/);
    await expect(page.getByRole('button', { name: 'Start verification' })).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Start verification' }).click();
    await expect(page).toHaveURL(/\/kyc\/verify\?attemptId=/);
    await expect(page.getByText(/SIMULATION — identity checks are simulated/)).toBeVisible();
    await page.getByRole('button', { name: 'Pass' }).click();
    await expect(page).toHaveURL(/\/kyc\/status/);
    await expect(page.getByTestId('kyc-status')).toContainText('Verified');
    expect(await seriousAxe(page)).toEqual([]);

    // A second device signed in to the same account.
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await logIn(otherPage, phone);
    await expect(otherPage).toHaveURL(/\/home/);

    await page.goto('/settings/sessions');
    await expect(page.getByRole('button', { name: 'Log out of all devices' })).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Log out of all devices' }).click();
    await page.getByRole('button', { name: 'Yes, log out everywhere' }).click();
    await expect(page).toHaveURL(/\/login/);

    // Every session ended: the other device's next start cannot refresh and goes to log-in.
    await otherPage.reload();
    await expect(otherPage).toHaveURL(/\/login/);
    await other.close();

    // And this device too.
    await page.goto('/home');
    await expect(page).toHaveURL(/\/login\?returnTo=%2Fhome/);
  });

  test('T-PRF-03: Home shows both modes; Travel lists the onboarding steps', async ({ page }) => {
    await logIn(page, randomPhone());
    await completeProfile(page);
    const tabs = page.getByRole('tablist');
    await expect(tabs.getByRole('tab', { name: 'Send' })).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.getByRole('tab', { name: 'Travel' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Send a parcel' })).toHaveAttribute(
      'href',
      '/parcels/new',
    );

    await tabs.getByRole('tab', { name: 'Travel' }).click();
    await expect(page).toHaveURL(/\/home\?tab=travel/);
    const steps = page.getByTestId('travel-steps');
    for (const step of [
      'Verify your identity',
      'Car documents',
      'Payout account',
      'Accept cash bookings',
      'Rules for carrying parcels',
    ]) {
      await expect(steps).toContainText(step);
    }
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('T-SES-05: two tabs refreshing at the same time both stay signed in', async ({
    page,
    context,
  }) => {
    await logIn(page, randomPhone());
    await completeProfile(page);

    // Two new tabs start with no access token, so both refresh with the same cookie at once. The Web Locks
    // API serialises them: the second uses the cookie the first one rotated, and reuse detection (which
    // would end the whole session) never fires.
    const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
    const refreshes: number[] = [];
    for (const tab of [a, b]) {
      tab.on('response', (r) => {
        if (r.url().endsWith('/api/v1/auth/refresh')) refreshes.push(r.status());
      });
    }
    await Promise.all([a.goto('/home'), b.goto('/home')]);
    for (const tab of [a, b]) {
      await expect(tab.getByRole('tab', { name: 'Send' })).toBeVisible();
      await expect(tab).toHaveURL(/\/home/);
    }
    expect(refreshes).toEqual([200, 200]);

    // The session family is still alive for the first tab too.
    await page.reload();
    await expect(page.getByRole('tab', { name: 'Send' })).toBeVisible();
    await expect(page).toHaveURL(/\/home/);
  });

  test('T-RST-09: DUES and RISK — the banner shows dues first; the status page lists DUES then RISK', async ({
    page,
  }) => {
    const userId = await logIn(page, randomPhone());
    await completeProfile(page);
    // RISK is opened first: the order on screen comes from the reasons, not from the database.
    await restrict(userId, ['RISK', 'DUES']);

    await page.reload();
    const banner = page.getByTestId('restriction-banner');
    await expect(banner).toHaveText('Clear your dues to continue');
    await expect(page.getByRole('link', { name: 'Pay dues' }).first()).toBeVisible();

    await page.goto('/account/status');
    const reasons = page.getByTestId('restriction-reasons').locator('li');
    await expect(reasons).toHaveCount(2);
    expect(await reasons.evaluateAll((items) => items.map((i) => i.dataset['reason']))).toEqual([
      'DUES',
      'RISK',
    ]);
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('T-OTP-09 (screen): a wrong code says so and keeps the step', async ({ page }) => {
    const phone = randomPhone();
    await page.goto('/login');
    await page.getByLabel('Mobile number').fill(phone);
    const mark = await logMark();
    await page.getByRole('button', { name: 'Send code' }).click();
    const code = await codeFor(phone, mark);
    const wrong = code === '000000' ? '111111' : '000000';
    await typeCode(page, wrong);
    await expect(page.getByRole('group', { name: '6-digit code' })).toHaveAccessibleDescription(
      /^Wrong code/,
    );
    await expect(page).toHaveURL(/\/login\/verify/);
  });

  test('T-SEC-02 (proxy): the refresh cookie is host-only and path-scoped; each host proxies only its API', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    test.skip(ADMIN_URL === undefined, 'no admin host in this environment');
    const appHost = new URL(baseURL ?? '').hostname;

    const verified = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/otp/verify'));
    await logIn(page, randomPhone());
    const setCookie = (await (await verified).headerValue('set-cookie')) ?? '';
    expect(setCookie).toContain('gp_rt=');
    expect(setCookie).not.toMatch(/domain=/i);
    expect(setCookie).toMatch(/path=\/api\/v1\/auth\/refresh/i);

    const rt = (await context.cookies()).find((c) => c.name === 'gp_rt');
    expect(rt).toMatchObject({
      domain: appHost,
      path: '/api/v1/auth/refresh',
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
    });
    expect(
      (await context.cookies(`${ADMIN_URL ?? ''}/api/v1/auth/refresh`)).map((c) => c.name),
    ).not.toContain('gp_rt');

    // User endpoints are not proxied on the admin host, staff endpoints not on the app host…
    expect((await request.post(`${ADMIN_URL ?? ''}/api/v1/auth/otp`, { data: {} })).status()).toBe(
      404,
    );
    for (const path of [
      '/api/v1/admin/auth/otp',
      '/api/v1/admin/auth/refresh',
      '/api/v1/admin/staff',
    ]) {
      expect((await request.post(`${baseURL ?? ''}${path}`, { data: {} })).status()).toBe(404);
    }
    expect((await request.get(`${baseURL ?? ''}/api/v1/admin/me`)).status()).toBe(404);
    expect((await request.get(`${baseURL ?? ''}/api/v1/admin/approvals`)).status()).toBe(404);
    expect((await request.get(`${ADMIN_URL ?? ''}/api/v1/me`)).status()).toBe(404);
    // …and each host's own endpoints reach the API (a problem from the API, not the 404 page).
    const staff = await request.post(`${ADMIN_URL ?? ''}/api/v1/admin/auth/otp`, { data: {} });
    expect(staff.status()).toBe(400);
    expect(staff.headers()['content-type']).toContain('application/problem+json');
  });
});
