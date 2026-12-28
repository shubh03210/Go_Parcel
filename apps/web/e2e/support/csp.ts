// Console messages about blocked resources on the admin host (stricter CSP, architecture §9.4): any means the
// policy broke something. Page errors are collected too.
import type { Page } from '@playwright/test';

export function collectCspErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content.Security.Policy|Refused to/i.test(m.text()))
      errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}
