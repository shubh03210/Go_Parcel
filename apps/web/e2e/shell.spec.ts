// Web shell (P1-20): navigation, banners, error pages, host routing, the /api/v1 proxy and the PWA manifest.
// Runs in the smoke suite against the local stack and against staging. The admin host is in admin.spec.ts.
// Signed-in pages get a mocked session (support/session.ts); the real sign-in is in auth.spec.ts.
import { expect, test, type Page } from '@playwright/test';
import { seriousAxe } from './support/axe';
import { mockApi } from './support/market';
import { mockUserSession, problem } from './support/session';

const TABS = ['Home', 'Parcels', 'Trips', 'Bookings', 'More'];

async function noHorizontalScroll(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

test.describe('web shell', () => {
  test.beforeEach(async ({ page }) => {
    await mockUserSession(page);
  });

  test('mobile: header, SIMULATION banner and five bottom tabs, current tab marked', async ({
    page,
  }) => {
    // /parcels and /trips now load real lists (P3-09); answer them so the mocked session is not signed out.
    const api = await mockApi(page);
    api.on('GET', '/shipments', { json: { items: [], nextCursor: null } });
    await page.goto('/parcels');
    await expect(page.getByRole('link', { name: 'GoParcel home' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Notifications' })).toBeVisible();
    await expect(page.getByTestId('simulation-banner')).toHaveText(
      /SIMULATION — no real parcels or money/,
    );
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const tab of TABS) await expect(nav.getByRole('link', { name: tab })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Parcels' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My parcels');
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('desktop: the sidebar replaces the bottom tabs from 768 px', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    const api = await mockApi(page);
    api.on('GET', '/trips', { json: { items: [], nextCursor: null } });
    await page.goto('/trips');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav).toHaveCount(1);
    await expect(nav.getByRole('link', { name: 'Trips' })).toHaveAttribute('aria-current', 'page');
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('works at 320 px without horizontal scrolling (Design Brief §12)', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    for (const path of ['/', '/home', '/more']) {
      await page.goto(path);
      expect(await noHorizontalScroll(page), path).toBe(true);
    }
  });

  test('offline banner appears when the connection drops', async ({ page, context }) => {
    await page.goto('/home');
    await expect(page.getByTestId('offline-banner')).toHaveCount(0);
    await context.setOffline(true);
    await expect(page.getByTestId('offline-banner')).toHaveText("You're offline");
    await context.setOffline(false);
    await expect(page.getByTestId('offline-banner')).toHaveCount(0);
  });

  test('signed out: app pages go to log-in with a return path (App Flow §3.1)', async ({
    page,
  }) => {
    await page.route('**/api/v1/auth/refresh', (route) =>
      route.fulfill(problem(401, 'UNAUTHENTICATED')),
    );
    await page.goto('/parcels');
    await expect(page).toHaveURL(/\/login\?returnTo=%2Fparcels$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByLabel('Mobile number')).toBeVisible();
    await expect(page.getByRole('link', { name: 'I changed my number' })).toHaveAttribute(
      'href',
      '/recover',
    );
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByLabel('Mobile number').fill('12345');
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByText('Enter a 10-digit mobile number')).toBeVisible();
  });

  test('legal pages and the recovery page are public', async ({ page }) => {
    for (const [path, title] of [
      ['/legal/terms', 'Terms of Service'],
      ['/legal/privacy', 'Privacy Notice'],
      ['/recover', 'I changed my number'],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }), path).toHaveText(title);
      expect(await seriousAxe(page), path).toEqual([]);
    }
  });

  test('More and settings pages for a signed-in user', async ({ page }) => {
    await page.goto('/more');
    await expect(page.getByText('Asha')).toBeVisible();
    await page.getByRole('link', { name: 'Profile & settings' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByLabel('First name')).toHaveValue('Asha');
    expect(await seriousAxe(page)).toEqual([]);
    await page.goto('/settings/privacy');
    await expect(page.getByText('Coming soon')).toBeVisible();
  });

  test('/settings/travel: Accept cash bookings off by default; turning it on calls PATCH /me/travel-settings; a paused onboarding is explained (P3-05)', async ({
    page,
  }) => {
    const settings = {
      exists: false,
      cashOptIn: false,
      rulesAcceptedAt: null,
      hasPublishedTrip: false,
      vehicles: [],
    };
    let paused = true;
    await page.route('**/api/v1/me/travel-settings', async (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: settings });
      if (paused) return route.fulfill(problem(409, 'SERVICE_PAUSED'));
      const body = route.request().postDataJSON() as { cashOptIn?: boolean };
      return route.fulfill({
        json: { ...settings, exists: true, cashOptIn: body.cashOptIn ?? false },
      });
    });
    await page.goto('/settings');
    await page.getByRole('link', { name: 'Travel Partner' }).click();
    await expect(page).toHaveURL(/\/settings\/travel$/);
    const cash = page.getByRole('switch', { name: 'Accept cash bookings' });
    await expect(cash).toHaveAttribute('aria-checked', 'false');
    expect(await seriousAxe(page)).toEqual([]);
    await cash.click();
    await expect(page.getByText(/New Travel Partner sign-ups are paused/)).toBeVisible();
    await expect(cash).toHaveAttribute('aria-checked', 'false');
    paused = false;
    await cash.click();
    await expect(cash).toHaveAttribute('aria-checked', 'true');
  });

  test('unknown routes and /admin on the app host are 404 pages', async ({ page }) => {
    for (const path of ['/no-such-page', '/admin']) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
    }
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('the same-origin /api/v1 proxy reaches the API (architecture §9.4)', async ({
    request,
    baseURL,
  }) => {
    const meta = await request.get(`${baseURL}/api/v1/meta`);
    expect(meta.status()).toBe(200);
    expect(await meta.json()).toEqual({ stage: 'alpha', messagingIncident: false });
    expect(meta.headers()['x-request-id']).toMatch(/.+/);
    // Staff endpoints are not reachable from the app host.
    expect((await request.get(`${baseURL}/api/v1/admin/anything`)).status()).toBe(404);
  });

  test('PWA manifest and icons (DD-1, architecture §13.1)', async ({ request, baseURL }) => {
    const res = await request.get(`${baseURL}/manifest.webmanifest`);
    expect(res.status()).toBe(200);
    const manifest = (await res.json()) as {
      theme_color: string;
      icons: { src: string; purpose?: string }[];
    };
    expect(manifest.theme_color.toLowerCase()).toBe('#00605b');
    expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    for (const icon of manifest.icons) {
      expect((await request.get(`${baseURL}${icon.src}`)).status(), icon.src).toBe(200);
    }
    const sw = await request.get(`${baseURL}/serwist/sw.js`);
    expect(sw.status()).toBe(200);
  });
});
