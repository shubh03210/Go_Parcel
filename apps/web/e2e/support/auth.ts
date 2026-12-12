// Real sign-in against the local stack. The API runs with the console messaging adapter (APP_ENV=local, as in
// .env.example), which prints `[console-messaging] ****<last4> AUTH code NNNNNN` instead of sending WhatsApp. CI
// writes the API output to logs/api.log and points API_LOG at it; the suites that need a code are skipped
// where API_LOG is not set (staging, where codes go to real WhatsApp numbers).
import { open, stat } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';

export const API_LOG = process.env['API_LOG'];

/** A random Indian mobile number (10 digits, starting with 9) for a fresh account. */
export function randomPhone(): string {
  let digits = '9';
  for (let i = 0; i < 9; i++) digits += String(Math.floor(Math.random() * 10));
  return digits;
}

/** Bytes in the API log so far: codes are read only from what is written after this point. */
export async function logMark(): Promise<number> {
  if (API_LOG === undefined) throw new Error('API_LOG is not set');
  return (await stat(API_LOG)).size;
}

async function readFrom(path: string, from: number): Promise<string> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.max(0, size - from));
    await file.read(buffer, 0, buffer.length, from);
    return buffer.toString('utf8');
  } finally {
    await file.close();
  }
}

/** The newest code sent to the number ending `last4` after `mark`. */
export async function codeFor(phone: string, mark: number): Promise<string> {
  if (API_LOG === undefined) throw new Error('API_LOG is not set');
  const pattern = new RegExp(
    `\\[console-messaging\\] \\*{0,8}${phone.slice(-4)} AUTH code (\\d{6})`,
    'g',
  );
  let code: string | undefined;
  await expect
    .poll(
      async () => {
        const matches = [...(await readFrom(API_LOG, mark)).matchAll(pattern)];
        code = matches.at(-1)?.[1];
        return code;
      },
      { message: `no code for …${phone.slice(-4)} in ${API_LOG}`, timeout: 10_000 },
    )
    .toBeDefined();
  return code ?? '';
}

/** Types a code into the 6-box code input (each box takes one digit and moves on). */
export async function typeCode(page: Page, code: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Digit 1 of 6' }).first().click();
  await page.keyboard.type(code);
}

/**
 * Logs in (or signs up) with `phone` from /login and waits for the page the app lands on. Returns the
 * user id from GET /api/v1/me.
 */
export async function logIn(page: Page, phone: string): Promise<string> {
  await page.goto('/login');
  await page.getByLabel('Mobile number').fill(phone);
  const mark = await logMark();
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page).toHaveURL(/\/login\/verify/);
  const code = await codeFor(phone, mark);
  const me = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/me') && r.request().method() === 'GET' && r.ok(),
  );
  await typeCode(page, code);
  return ((await (await me).json()) as { id: string }).id;
}

/** Fills the first-run profile (W3) and lands on Home. */
export async function completeProfile(page: Page, name = 'Asha'): Promise<void> {
  await expect(page).toHaveURL(/\/onboarding\/profile/);
  await page.getByLabel('First name').fill(name);
  await page.getByRole('radio', { name: 'Yes' }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/home/);
}
