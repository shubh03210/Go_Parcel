// Playwright (TRD §7: mobile Chrome and WebKit profiles + axe). P1-18 ships the smoke suite that CI runs
// against a local stack on every pull request and against staging after each deploy. The journey suites
// (every PRD §5 journey in alpha mode) are added with the product phases.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  retries: process.env['CI'] === undefined ? 0 : 1,
  reporter: process.env['CI'] === undefined ? 'list' : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env['WEB_URL'] ?? 'http://127.0.0.1:3001',
    trace: 'retain-on-failure',
  },
  // WebKit joins with the first journey suites; the smoke suite runs on mobile Chrome only.
  projects: [{ name: 'mobile-chrome', use: { ...devices['Pixel 7'] } }],
});
