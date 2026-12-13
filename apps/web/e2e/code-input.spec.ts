// The OTP code input on its screens (P2-11; Design Brief §10, §12; App Flow §3.1 `/login/verify`, §11.1
// `/admin/login`): paste, Backspace, arrows, auto-submit once, wrong code → cleared with attempts left, a dead
// code (locked) → only "Resend code", the resend timer from `resendAfterSeconds`, a refused resend restarting
// the timer, and axe. The API is answered by Playwright (page.route), so the suite runs on the local stack and
// on staging alike; the real sign-in is in auth.spec.ts.
import { expect, test, type Page, type Route } from '@playwright/test';
import { seriousAxe } from './support/axe';
import { problem } from './support/session';

const ADMIN_URL = process.env['ADMIN_URL'];
const CHALLENGE = '00000000-0000-4000-8000-0000000000c1';

const sent = (resendAfterSeconds: number) => ({
  json: {
    challengeId: CHALLENGE,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    resendAfterSeconds,
  },
});

/** Signed out; POST /auth/otp answers with `resendAfterSeconds`; then /login → Send code → /login/verify. */
async function openVerify(
  page: Page,
  onVerify: (route: Route) => Promise<void>,
  resendAfterSeconds = 2,
): Promise<{ otpRequests: () => number }> {
  let otp = 0;
  await page.route('**/api/v1/auth/refresh', (route) =>
    route.fulfill(problem(401, 'UNAUTHENTICATED')),
  );
  await page.route('**/api/v1/auth/otp', (route) => {
    otp += 1;
    return route.fulfill(sent(resendAfterSeconds));
  });
  await page.route('**/api/v1/auth/otp/verify', onVerify);
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill('9876543210');
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page).toHaveURL(/\/login\/verify/);
  return { otpRequests: () => otp };
}

const group = (page: Page) => page.getByRole('group', { name: '6-digit code' });
const digit = (page: Page, n: number) =>
  group(page).getByRole('textbox', { name: `Digit ${n} of 6` });

async function paste(page: Page, text: string): Promise<void> {
  await page.evaluate((t) => {
    const data = new DataTransfer();
    data.setData('text/plain', t);
    document.activeElement?.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, text);
}

test.describe('code input on /login/verify', () => {
  test('paste fills all six and submits once; a wrong code clears the boxes with attempts left', async ({
    page,
  }) => {
    const codes: string[] = [];
    await openVerify(page, async (route) => {
      codes.push((route.request().postDataJSON() as { code: string }).code);
      await new Promise((r) => setTimeout(r, 300));
      await route.fulfill(problem(401, 'OTP_INVALID', { attemptsLeft: 4 }));
    });
    await expect(digit(page, 1)).toBeFocused();
    await expect(digit(page, 1)).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(digit(page, 1)).toHaveAttribute('inputmode', 'numeric');
    expect(await seriousAxe(page)).toEqual([]);

    await paste(page, ' 48-31 07 ');
    // Disabled while the code is checked; Enter or a second completion does not send it again.
    await expect(digit(page, 1)).toBeDisabled();
    await page.keyboard.press('Enter');

    await expect(group(page)).toHaveAccessibleDescription('Wrong code (4 left)');
    expect(codes).toEqual(['483107']);
    for (let n = 1; n <= 6; n++) await expect(digit(page, n)).toHaveValue('');
    await expect(digit(page, 1)).toBeFocused();
    await expect(digit(page, 1)).toHaveAttribute('aria-invalid', 'true');
    await expect(digit(page, 1)).toHaveAccessibleDescription('Wrong code (4 left)');
    expect(await seriousAxe(page)).toEqual([]);

    // Typing again clears the error; the sixth digit submits the new code.
    await page.keyboard.type('12345');
    await expect(group(page)).toHaveAccessibleDescription('');
    await page.keyboard.type('6');
    await expect(group(page)).toHaveAccessibleDescription('Wrong code (4 left)');
    expect(codes).toEqual(['483107', '123456']);
  });

  test('Backspace and arrows move between boxes; a later box sends focus to the first empty one', async ({
    page,
  }) => {
    await openVerify(page, (route) => route.fulfill(problem(401, 'OTP_INVALID')));
    await digit(page, 4).click();
    await expect(digit(page, 1)).toBeFocused();
    await page.keyboard.type('123');
    await expect(digit(page, 4)).toBeFocused();
    await page.keyboard.press('Backspace');
    await expect(digit(page, 3)).toBeFocused();
    await expect(digit(page, 3)).toHaveValue('');
    await page.keyboard.press('ArrowLeft');
    await expect(digit(page, 2)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(digit(page, 1)).toBeFocused();
    await page.keyboard.press('End');
    await expect(digit(page, 3)).toBeFocused();
    // Typing over a filled box replaces its digit.
    await digit(page, 2).click();
    await page.keyboard.type('9');
    await expect(digit(page, 1)).toHaveValue('1');
    await expect(digit(page, 2)).toHaveValue('9');
    await expect(digit(page, 3)).toBeFocused();
  });

  test('locked code: boxes off until a new code; the resend timer counts down, then resends', async ({
    page,
  }) => {
    const { otpRequests } = await openVerify(page, (route) =>
      route.fulfill(problem(401, 'OTP_LOCKED')),
    );
    const resend = page.getByTestId('resend');
    await expect(resend).toBeDisabled();
    await expect(resend).toHaveText(/^Resend code in [12] s$/);

    await expect(digit(page, 1)).toBeFocused();
    await page.keyboard.type('000000');
    await expect(group(page)).toHaveAccessibleDescription(
      'Too many wrong codes. Request a new code.',
    );
    await expect(digit(page, 1)).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Verify' })).toBeDisabled();

    await expect(resend).toHaveText('Resend code', { timeout: 5_000 });
    await expect(resend).toBeEnabled();
    expect(await seriousAxe(page)).toEqual([]);
    await resend.click();
    await expect(page.getByRole('status').filter({ hasText: 'A new code' })).toHaveText(
      'A new code is on its way.',
    );
    expect(otpRequests()).toBe(2);
    await expect(digit(page, 1)).toBeEnabled();
    await expect(digit(page, 1)).toBeFocused();
    await expect(group(page)).toHaveAccessibleDescription('');
    await expect(resend).toBeDisabled();
    await expect(resend).toHaveText(/^Resend code in [12] s$/);
  });

  test('expired and already-used codes also ask for a new code', async ({ page }) => {
    let answer = problem(401, 'OTP_EXPIRED');
    await openVerify(page, (route) => route.fulfill(answer), 0);
    await expect(digit(page, 1)).toBeFocused();
    await page.keyboard.type('111111');
    await expect(group(page)).toHaveAccessibleDescription('Code expired. Request a new code.');
    await expect(digit(page, 1)).toBeDisabled();
    await page.getByTestId('resend').click();
    await expect(digit(page, 1)).toBeFocused();
    answer = problem(409, 'OTP_ALREADY_USED');
    await page.keyboard.type('222222');
    await expect(group(page)).toHaveAccessibleDescription(
      'This code was already used. Request a new code.',
    );
    await expect(digit(page, 1)).toBeDisabled();
  });

  test('a refused resend (429 Retry-After) restarts the timer', async ({ page }) => {
    await openVerify(page, (route) => route.fulfill(problem(401, 'OTP_INVALID')), 0);
    await page.unroute('**/api/v1/auth/otp');
    await page.route('**/api/v1/auth/otp', (route) =>
      route.fulfill(problem(429, 'RATE_LIMITED', {}, { 'Retry-After': '120' })),
    );
    const resend = page.getByTestId('resend');
    await resend.click();
    await expect(group(page)).toHaveAccessibleDescription(
      'Too many attempts, try again in 2 minutes',
    );
    await expect(resend).toBeDisabled();
    await expect(resend).toHaveText(/^Resend code in 1[12]\d s$/);
  });
});

test.describe('code input on /admin/login', () => {
  test.skip(ADMIN_URL === undefined, 'no admin host in this environment');

  test('a wrong WhatsApp code is shown under the boxes, which clear and take focus', async ({
    page,
  }) => {
    await page.route('**/api/v1/admin/auth/refresh', (route) =>
      route.fulfill(problem(401, 'UNAUTHENTICATED')),
    );
    await page.route('**/api/v1/admin/auth/otp', (route) => route.fulfill(sent(30)));
    await page.route('**/api/v1/admin/auth/verify', (route) =>
      route.fulfill(problem(401, 'OTP_INVALID', { attemptsLeft: 2 })),
    );
    await page.goto(`${ADMIN_URL ?? ''}/login`);
    await page.getByLabel('Staff mobile number').fill('9876543210');
    await page.getByRole('button', { name: 'Send code' }).click();
    const staffGroup = page.getByRole('group', { name: 'WhatsApp code' });
    const first = staffGroup.getByRole('textbox', { name: 'Digit 1 of 6' });
    await expect(first).toBeFocused();

    // Sign in without a full code: the hint is under the boxes.
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(staffGroup).toHaveAccessibleDescription('Enter the 6-digit WhatsApp code');

    await first.click();
    await paste(page, '123 456');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(staffGroup).toHaveAccessibleDescription('Wrong code (2 left)');
    await expect(first).toHaveValue('');
    await expect(first).toBeFocused();
    expect(await seriousAxe(page)).toEqual([]);
  });
});
