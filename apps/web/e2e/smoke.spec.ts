// Smoke suite (architecture §14.3 stage 8): the deployed web and API answer, the API is ready, the stage is
// alpha (§14.4), and the home page loads without errors or serious accessibility violations.
// WEB_URL and API_URL point at the stack under test (defaults: the local `pnpm dev` ports).
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const API_URL = process.env['API_URL'] ?? 'http://127.0.0.1:3000';

test.describe('smoke', () => {
  test('the API is up, ready and in alpha', async ({ request }) => {
    const health = await request.get(`${API_URL}/healthz`);
    expect(health.status()).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });

    // A free Render instance may still be waking up: retry readiness for up to a minute.
    await expect
      .poll(async () => (await request.get(`${API_URL}/readyz`)).status(), { timeout: 60_000 })
      .toBe(200);

    const meta = await request.get(`${API_URL}/api/v1/meta`);
    expect(await meta.json()).toEqual({ stage: 'alpha' });
    expect(meta.headers()['x-powered-by']).toBeUndefined();
  });

  test('the home page loads without errors or serious accessibility violations', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    const res = await page.goto('/');
    expect(res?.status()).toBe(200);
    await expect(page.locator('html')).toHaveAttribute('lang', /^(en|hi)/);
    await expect(page.locator('main')).toBeVisible();
    expect(res?.headers()['x-powered-by']).toBeUndefined();

    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    const serious = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => v.id)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
