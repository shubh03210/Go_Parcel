// Base components (P1-21) on the alpha-only preview page: accessibility, code entry, dialog and field states.
// Runs in the smoke suite locally and against staging (both alpha).
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('component preview', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/preview');
    await expect(page.getByRole('heading', { level: 1, name: 'Component preview' })).toBeVisible();
  });

  test('has no serious accessibility problems and no horizontal scroll at 320 px', async ({
    page,
  }) => {
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    const serious = axe.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    expect(serious).toEqual([]);
    await page.setViewportSize({ width: 320, height: 800 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });

  test('code entry: typing advances, Backspace goes back, paste fills all six', async ({
    page,
  }) => {
    const group = page.getByRole('group', { name: '6-digit code' }).first();
    const digit = (n: number) => group.getByRole('textbox', { name: `Digit ${n} of 6` });
    await digit(1).click();
    await page.keyboard.type('12');
    await expect(digit(3)).toBeFocused();
    await page.keyboard.press('Backspace');
    await expect(digit(2)).toBeFocused();
    await expect(digit(2)).toHaveValue('');
    await expect(digit(1)).toHaveValue('1');

    await digit(1).click();
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/plain', ' 48-31 07 ');
      document.activeElement?.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(page.getByTestId('code-done')).toHaveText('Code entered: 483107');
    await expect(digit(1)).toHaveAttribute('autocomplete', 'one-time-code');
  });

  test('code entry ignores letters', async ({ page }) => {
    const first = page
      .getByRole('group', { name: '6-digit code' })
      .first()
      .getByRole('textbox', { name: 'Digit 1 of 6' });
    await first.click();
    await page.keyboard.type('a');
    await expect(first).toHaveValue('');
  });

  test('dialog: opens, keeps focus inside, closes on Escape and returns focus', async ({
    page,
  }) => {
    const trigger = page.getByRole('button', { name: 'Cancel booking' });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Cancel this booking?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('A ₹10 cancellation fee applies.');
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('field errors and loading buttons are exposed to assistive tech', async ({ page }) => {
    const phone = page.getByRole('textbox', { name: 'Phone number' });
    await expect(phone).toHaveAttribute('aria-invalid', 'true');
    await expect(phone).toHaveAccessibleDescription(/Enter a 10-digit mobile number/);
    await expect(
      page.getByRole('textbox', { name: 'Full name' }).first(),
    ).toHaveAccessibleDescription('As on your ID');
    const busy = page.locator('button[aria-busy="true"]');
    await expect(busy).toHaveCount(1);
    await expect(busy).toBeDisabled();
    await expect(busy).toContainText('Please wait');
  });
});
