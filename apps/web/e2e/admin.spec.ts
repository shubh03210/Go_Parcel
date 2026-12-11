// Staff console shell (P1-22) on the admin host: menu, dashboard, section pages, host isolation and the
// stricter CSP (architecture §9.4). Needs ADMIN_URL (CI: http://admin.localhost:3001); staging has no admin
// host yet, so the suite is skipped there.
import { expect, test, type Page } from '@playwright/test';
import { seriousAxe } from './support/axe';

const ADMIN_URL = process.env['ADMIN_URL'];
const DESKTOP = { width: 1280, height: 900 };

/** Console messages about blocked resources: any means the CSP broke something. */
function collectCspErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content.Security.Policy|Refused to/i.test(m.text()))
      errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

test.describe('staff console', () => {
  test.skip(ADMIN_URL === undefined, 'no admin host in this environment');

  test('desktop: sidebar menu, empty dashboard tiles, no CSP violations', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    const errors = collectCspErrors(page);
    const res = await page.goto(`${ADMIN_URL}/`);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
    await expect(page.getByTestId('simulation-banner')).toBeVisible();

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
    await expect(page.getByTestId('queue-kyc')).toContainText('No data yet');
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

  test('only console routes exist on the admin host, and the console is not on the app host', async ({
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
