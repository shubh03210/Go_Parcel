// Web shell (P1-20): navigation, banners, error pages, host routing, the /api/v1 proxy and the PWA manifest.
// Runs in the smoke suite against the local stack and against staging. Admin-host checks need ADMIN_URL
// (CI: http://admin.localhost:3001); staging has no admin host yet, so they are skipped there.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const ADMIN_URL = process.env['ADMIN_URL'];
const TABS = ['Home', 'Parcels', 'Trips', 'Bookings', 'More'];

async function seriousAxe(page: Page): Promise<string[]> {
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return axe.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => v.id);
}

async function noHorizontalScroll(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

test.describe('web shell', () => {
  test('mobile: header, SIMULATION banner and five bottom tabs, current tab marked', async ({
    page,
  }) => {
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
    expect(await meta.json()).toEqual({ stage: 'alpha' });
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

  test('admin host serves only the staff console', async ({ page }) => {
    test.skip(ADMIN_URL === undefined, 'no admin host in this environment');
    const res = await page.goto(`${ADMIN_URL}/`);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('GoParcel staff console');
    const user = await page.goto(`${ADMIN_URL}/home`);
    expect(user?.status()).toBe(404);
  });
});
