// Money screens (P5-10; App Flow §2.2, §5.2, §6.9, §9; money spec §14, §22): the sender pays on the fake checkout
// and lands on the confirmed booking (T-E2E-MON-01); a failed payment offers "Try again", and the window-closed,
// unavailable and expired texts (T-E2E-MON-02); the dues banner → /money/dues → pay → banner gone (T-E2E-MON-03);
// adding then replacing a payout account with the code and the stub selfie, the 72 h notice only on replacement,
// name review and masked values only (T-E2E-MON-04). API answers are mocked (support/market.ts); the provider's pages
// are stand-ins on another origin (the checkout is a top-level navigation, OP-16). The API side is tested in
// apps/api/test (marketplace/payments, money/dues, money/beneficiaries).
import { expect, type Page, test } from '@playwright/test';
import type { components } from '@goparcel/api-client';
import { typeCode } from './support/auth';
import { seriousAxe } from './support/axe';
import { collectCspErrors } from './support/csp';
import { type ApiMock, type Booking, booking, IDS, inDays, mockApi } from './support/market';
import { FAKE_ME, mockUserSession, problem } from './support/session';

type S = components['schemas'];

/** The stand-in provider's origin (another host than the app, like a real hosted checkout). */
const PROVIDER = 'http://pay.e2e.test';
const PRICE = 18_900;

const awaiting = (over: Partial<Booking> = {}): Booking =>
  booking({
    status: 'ACCEPTED_AWAITING_PAYMENT',
    paymentMethod: 'ONLINE',
    paymentDueAt: inDays(0, 15),
    acceptedAt: inDays(0),
    allowedActions: ['CANCEL'],
    ...over,
  });

const confirmed = (): Booking =>
  booking({
    status: 'CONFIRMED',
    paymentMethod: 'ONLINE',
    confirmedAt: inDays(0),
    allowedActions: ['CANCEL'],
    payment: { latestAttempt: { status: 'SUCCEEDED', expiresAt: inDays(0, 15) }, refunds: [] },
  });

/** GET /bookings/:id answers `current`. */
function bookingApi(api: ApiMock, start: Booking): { set: (b: Booking) => void } {
  let current = start;
  api.on('GET', '/bookings/:id', () => ({ json: current }));
  return {
    set: (b) => {
      current = b;
    },
  };
}

/** Requests to the provider's origin, by resource type: only top-level documents are allowed (OP-16). */
function providerRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith(PROVIDER)) seen.push(r.resourceType());
  });
  return seen;
}

/**
 * The provider's hosted checkout: a page with Pay and Fail that return to `return_url` (as the fake provider app
 * does); `onPay` / `onFail` change what the API answers afterwards.
 */
async function fakeCheckout(page: Page, on: { pay: () => void; fail: () => void }): Promise<void> {
  await page.route(`${PROVIDER}/**`, async (route) => {
    const url = new URL(route.request().url());
    const back = url.searchParams.get('return_url') ?? '/';
    const action = /\/(pay|fail)$/.exec(url.pathname)?.[1];
    if (action !== undefined) {
      if (action === 'pay') on.pay();
      else on.fail();
      await route.fulfill({ status: 303, headers: { location: back } });
      return;
    }
    const q = `?return_url=${encodeURIComponent(back)}`;
    await route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><title>Fake checkout</title></head><body><h1>Fake payment provider</h1><a href="${url.pathname}/pay${q}">Pay</a> <a href="${url.pathname}/fail${q}">Fail</a></body></html>`,
    });
  });
}

const checkoutAnswer = (page: Page): S['Checkout'] => {
  const back = new URL(`/bookings/${IDS.booking}/pay/status`, page.url()).href;
  return {
    attemptId: '00000000-0000-4000-8000-000000540001',
    status: 'PENDING',
    amountPaise: PRICE,
    expiresAt: inDays(0, 15),
    checkout: {
      kind: 'REDIRECT',
      url: `${PROVIDER}/checkout/order_1?return_url=${encodeURIComponent(back)}`,
    },
  };
};

test.describe('money screens', () => {
  test('T-E2E-MON-01 sender: booking → Pay ₹189 now → fake checkout Pay → "Confirming" → CONFIRMED booking; the provider only as a top-level page', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const toProvider = providerRequests(page);
    await mockUserSession(page);
    const api = await mockApi(page);
    const state = bookingApi(api, awaiting());
    api.on('POST', '/bookings/:id/payments', () => ({ json: checkoutAnswer(page), status: 201 }));
    await fakeCheckout(page, {
      pay: () => {
        state.set(confirmed());
      },
      fail: () => undefined,
    });

    await page.goto(`/bookings/${IDS.booking}`);
    await page.getByRole('link', { name: 'Pay ₹189 now' }).click();
    await expect(page).toHaveURL(`/bookings/${IDS.booking}/pay`);
    await expect(page.getByRole('heading', { name: 'Pay for your booking' })).toBeVisible();
    await expect(page.getByText('GP-7K3Q9')).toBeVisible();
    await expect(page.getByTestId('pay-countdown')).toHaveText(/^1[45]:\d\d$/);
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Pay ₹189' }).click();
    await expect(page.getByRole('heading', { name: 'Fake payment provider' })).toBeVisible();
    expect(api.calls('POST', '/bookings/:id/payments')).toHaveLength(1);
    await page.getByRole('link', { name: 'Pay', exact: true }).click();
    await expect(page).toHaveURL(`/bookings/${IDS.booking}?paid=1`);
    await expect(page.getByText(/Payment received\. Your booking is confirmed/)).toBeVisible();
    expect(toProvider.every((type) => type === 'document')).toBe(true);
    expect(toProvider.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test('T-E2E-MON-01 the return alone never confirms: the status page waits while the attempt is pending', async ({
    page,
  }) => {
    await mockUserSession(page);
    const api = await mockApi(page);
    const state = bookingApi(
      api,
      awaiting({
        payment: { latestAttempt: { status: 'PENDING', expiresAt: inDays(0, 15) }, refunds: [] },
      }),
    );
    await page.goto(`/bookings/${IDS.booking}/pay/status`);
    await expect(page.getByText('Confirming your payment…')).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    state.set(confirmed());
    await expect(page).toHaveURL(`/bookings/${IDS.booking}?paid=1`, { timeout: 10_000 });
  });

  test('T-E2E-MON-02 Fail → "Try again" → pay screen; window closed, unavailable and expired texts', async ({
    page,
  }) => {
    await mockUserSession(page);
    const api = await mockApi(page);
    const state = bookingApi(api, awaiting());
    api.on('POST', '/bookings/:id/payments', () => ({ json: checkoutAnswer(page), status: 201 }));
    await fakeCheckout(page, {
      pay: () => undefined,
      fail: () => {
        state.set(
          awaiting({
            payment: { latestAttempt: { status: 'FAILED', expiresAt: inDays(0, 15) }, refunds: [] },
          }),
        );
      },
    });

    await page.goto(`/bookings/${IDS.booking}/pay`);
    await page.getByRole('button', { name: 'Pay ₹189' }).click();
    await page.getByRole('link', { name: 'Fail' }).click();
    await expect(page).toHaveURL(`/bookings/${IDS.booking}/pay/status`);
    await expect(
      page.getByText("The payment didn't go through. Nothing was confirmed."),
    ).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByRole('link', { name: 'Try again' }).click();
    await expect(page).toHaveURL(`/bookings/${IDS.booking}/pay`);

    // PAYMENT_UNAVAILABLE: the retry text, still on the pay screen.
    api.on(
      'POST',
      '/bookings/:id/payments',
      problem(503, 'PAYMENT_UNAVAILABLE', { retryAfterSeconds: 30 }),
    );
    await page.getByRole('button', { name: 'Pay ₹189' }).click();
    await expect(
      page.getByText(
        "Payments aren't available right now. Nothing was charged — try again in a moment",
      ),
    ).toBeVisible();

    // PAYMENT_WINDOW_CLOSED: "Payment time ran out" and the way to the parcel's matches.
    api.on('POST', '/bookings/:id/payments', problem(409, 'PAYMENT_WINDOW_CLOSED'));
    await page.getByRole('button', { name: 'Pay ₹189' }).click();
    await expect(page.getByText('Payment time ran out')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Find another trip' })).toHaveAttribute(
      'href',
      `/parcels/${IDS.shipment}/matches`,
    );

    // The deadline passed: the booking was released; any payment is refunded automatically.
    state.set(booking({ status: 'PAYMENT_EXPIRED', paymentMethod: 'ONLINE', allowedActions: [] }));
    await page.goto(`/bookings/${IDS.booking}/pay/status`);
    await expect(
      page.getByText('Time ran out. Any amount taken is refunded automatically.'),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Find another trip' })).toBeVisible();

    // Not awaiting payment: the pay screen sends the sender back to the booking.
    await page.goto(`/bookings/${IDS.booking}/pay`);
    await expect(page).toHaveURL(`/bookings/${IDS.booking}`);
  });

  test('T-E2E-MON-03 dues banner → /money/dues → Pay → back "Payment received — updating" → banner gone', async ({
    page,
  }) => {
    const toProvider = providerRequests(page);
    let me: S['Me'] = { ...FAKE_ME, status: 'RESTRICTED', restrictionReasons: ['DUES'] };
    await mockUserSession(page, me);
    const api = await mockApi(page);
    await page.route('**/api/v1/me', (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: me }) : route.fallback(),
    );
    const owed: S['DuesSummary'] = {
      totalPaise: 120_000,
      senderPaise: 20_000,
      travelerPaise: 100_000,
      writtenOffPaise: 0,
      oldestUnpaidAt: inDays(-12),
      openLink: null,
      items: [
        {
          id: '00000000-0000-4000-8000-000000550001',
          role: 'TRAVELER',
          source: 'CASH_COMMISSION',
          bookingId: IDS.booking,
          amountPaise: 100_000,
          outstandingPaise: 100_000,
          createdAt: inDays(-12),
          writtenOff: false,
        },
        {
          id: '00000000-0000-4000-8000-000000550002',
          role: 'SENDER',
          source: 'CANCELLATION_FEE',
          bookingId: null,
          amountPaise: 30_000,
          outstandingPaise: 20_000,
          createdAt: inDays(-2),
          writtenOff: false,
        },
      ],
    };
    let dues = owed;
    let back = '';
    api.on('GET', '/me/dues', () => ({ json: dues }));
    api.on('POST', '/me/dues/payment-link', () => ({
      status: 201,
      json: {
        linkId: '00000000-0000-4000-8000-000000560001',
        amountPaise: 120_000,
        expiresAt: inDays(1),
        url: `${PROVIDER}/links/link_1`,
      },
    }));
    await page.route(`${PROVIDER}/**`, async (route) => {
      if (route.request().method() === 'POST') {
        // Paid: the dues are cleared and the DUES restriction lifts (money spec §10.5, §11).
        dues = {
          ...owed,
          totalPaise: 0,
          senderPaise: 0,
          travelerPaise: 0,
          items: [],
          oldestUnpaidAt: null,
        };
        me = { ...FAKE_ME };
        await route.fulfill({ status: 303, headers: { location: back } });
        return;
      }
      await route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="en"><head><title>Fake payment link</title></head><body><h1>Fake payment link</h1><form method="post"><button type="submit">Pay</button></form></body></html>',
      });
    });

    await page.goto('/home');
    const banner = page.getByTestId('restriction-banner');
    await expect(banner).toHaveText('Clear your dues of ₹1,200 to continue');
    await page.getByRole('link', { name: 'Pay dues' }).first().click();
    await expect(page).toHaveURL('/money/dues');
    back = page.url();
    await expect(page.getByTestId('dues-total')).toHaveText('₹1,200');
    await expect(page.getByText('As a Travel Partner').first()).toBeVisible();
    await expect(page.getByText('Commission on a cash booking')).toBeVisible();
    await expect(page.getByText('12 days old')).toBeVisible();
    await expect(page.getByText('₹200 of ₹300 left')).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Pay ₹1,200' }).click();
    await expect(page.getByRole('heading', { name: 'Fake payment link' })).toBeVisible();
    await page.getByRole('button', { name: 'Pay' }).click();
    await expect(page).toHaveURL('/money/dues');
    await expect(page.getByText('Payment received — updating')).toBeVisible();
    await expect(page.getByText('You have no dues to pay')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('restriction-banner')).toHaveCount(0);
    expect(toProvider.every((type) => type === 'document')).toBe(true);
  });

  test('T-E2E-MON-04 add a UPI ID (code + stub selfie, no hold notice), then replace it with a bank account (72 h notice); masked values only', async ({
    page,
  }) => {
    const me: S['Me'] = { ...FAKE_ME, kyc: { status: 'VERIFIED', retriesLeft: 3 } };
    await mockUserSession(page, me);
    const api = await mockApi(page);
    let view: S['Beneficiaries'] = { current: null, pending: null, holdUntil: null };
    api.on('GET', '/me/beneficiaries', () => ({ json: view }));
    const started = (n: number, masked: string): S['BeneficiaryStarted'] => ({
      beneficiaryId: `00000000-0000-4000-8000-00000057000${String(n)}`,
      masked,
      otp: {
        challengeId: `00000000-0000-4000-8000-00000058000${String(n)}`,
        resendAfterSeconds: 30,
      },
      rematch: {
        attemptId: `00000000-0000-4000-8000-00000059000${String(n)}`,
        provider: { url: `/kyc/selfie?attemptId=00000000-0000-4000-8000-00000059000${String(n)}` },
      },
    });
    api.on('POST', '/me/beneficiaries', { status: 201, json: started(1, 'as****@okaxis') });
    api.on('POST', '/kyc/rematch/:id/stub-result', {
      json: { providerSessionRef: 'stub-rematch-1' },
    });
    const verifiedAt = inDays(0);
    api.on('POST', '/me/beneficiaries/:id/verify', {
      json: {
        status: 'VERIFIED',
        beneficiaryId: started(1, '').beneficiaryId,
        masked: 'as****@okaxis',
        verifiedAt,
        holdUntil: null,
      },
    });

    // First account: no replacement notice, no hold.
    await page.goto('/money/payout-account?returnTo=%2Fbookings');
    await expect(page.getByRole('heading', { name: 'Payout account' })).toBeVisible();
    await expect(page.getByTestId('replace-notice')).toHaveCount(0);
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByLabel('UPI ID', { exact: true }).fill('not-a-upi');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Enter a UPI ID like name@okbank')).toBeVisible();
    await page.getByLabel('UPI ID', { exact: true }).fill('asha@okaxis');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('ending 4321')).toBeVisible();
    expect(api.calls('POST', '/me/beneficiaries')).toEqual([{ kind: 'UPI', upiId: 'asha@okaxis' }]);
    await typeCode(page, '123456');
    await expect(
      page.getByText('SIMULATION — the selfie check is simulated in this test version'),
    ).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Selfie matches' }).click();
    await expect(page.getByText('Your payout account is ready')).toBeVisible();
    expect(api.calls('POST', '/kyc/rematch/:id/stub-result')).toEqual([{ outcome: 'MATCH' }]);
    expect(api.calls('POST', '/me/beneficiaries/:id/verify')).toEqual([
      {
        challengeId: started(1, '').otp.challengeId,
        code: '123456',
        rematchProviderRef: 'stub-rematch-1',
      },
    ]);
    await expect(page.getByText('Payouts go to as****@okaxis.')).toBeVisible();
    await expect(page.getByTestId('payout-hold')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Done' })).toHaveAttribute('href', '/bookings');

    // Replacement: the 72 h notice before and the hold after; the full account number never comes back on screen.
    view = {
      current: {
        id: started(1, '').beneficiaryId,
        kind: 'UPI',
        masked: 'as****@okaxis',
        verifiedAt,
      },
      pending: null,
      holdUntil: null,
    };
    const holdUntil = inDays(3);
    api.on('POST', '/me/beneficiaries', { status: 201, json: started(2, 'XXXXXXXX0001') });
    api.on('POST', '/me/beneficiaries/:id/verify', {
      json: {
        status: 'VERIFIED',
        beneficiaryId: started(2, '').beneficiaryId,
        masked: 'XXXXXXXX0001',
        verifiedAt,
        holdUntil,
      },
    });
    await page.goto('/money/payout-account');
    await expect(page.getByTestId('payout-current')).toHaveText('UPI · as****@okaxis');
    await expect(page.getByTestId('replace-notice')).toHaveText(
      'Changing your payout account pauses payouts for 72 hours, for your safety.',
    );
    await page.getByRole('radio', { name: 'Bank account' }).check();
    await page.getByLabel('Account number').fill('123456780001');
    await page.getByLabel('IFSC').fill('sbin0001234');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('ending 4321')).toBeVisible();
    expect(api.calls('POST', '/me/beneficiaries').at(-1)).toEqual({
      kind: 'BANK',
      accountNumber: '123456780001',
      ifsc: 'SBIN0001234',
    });
    await typeCode(page, '654321');
    await page.getByRole('button', { name: 'Selfie matches' }).click();
    await expect(page.getByText('Payouts go to XXXXXXXX0001.')).toBeVisible();
    await expect(page.getByTestId('payout-hold')).toContainText(
      'For your safety, payouts to this account start on',
    );
    await expect(page.locator('body')).not.toContainText('123456780001');

    view = {
      current: {
        id: started(2, '').beneficiaryId,
        kind: 'BANK',
        masked: 'XXXXXXXX0001',
        verifiedAt,
      },
      pending: null,
      holdUntil,
    };
    await page.goto('/money/payout-account');
    await expect(page.getByTestId('payout-current')).toHaveText('Bank account · XXXXXXXX0001');
    await expect(page.getByTestId('payout-hold')).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('T-E2E-MON-04 wrong code → the code step again; selfie mismatch → start again; name mismatch → in review; KYC first', async ({
    page,
  }) => {
    let me: S['Me'] = { ...FAKE_ME, kyc: { status: 'VERIFIED', retriesLeft: 3 } };
    await mockUserSession(page, me);
    const api = await mockApi(page);
    await page.route('**/api/v1/me', (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: me }) : route.fallback(),
    );
    let view: S['Beneficiaries'] = { current: null, pending: null, holdUntil: null };
    api.on('GET', '/me/beneficiaries', () => ({ json: view }));
    const started: S['BeneficiaryStarted'] = {
      beneficiaryId: '00000000-0000-4000-8000-000000570009',
      masked: 'as****@okaxis',
      otp: { challengeId: '00000000-0000-4000-8000-000000580009', resendAfterSeconds: 30 },
      rematch: {
        attemptId: '00000000-0000-4000-8000-000000590009',
        provider: { url: '/kyc/selfie?attemptId=00000000-0000-4000-8000-000000590009' },
      },
    };
    api.on('POST', '/me/beneficiaries', { status: 201, json: started });
    api.on('POST', '/kyc/rematch/:id/stub-result', {
      json: { providerSessionRef: 'stub-rematch-9' },
    });

    const begin = async (): Promise<void> => {
      await page.goto('/money/payout-account');
      await page.getByLabel('UPI ID', { exact: true }).fill('asha@okaxis');
      await page.getByRole('button', { name: 'Continue' }).click();
    };

    // Wrong code: back to the code step with "Wrong code (N left)"; the right code then verifies (in review: 202).
    api.on(
      'POST',
      '/me/beneficiaries/:id/verify',
      problem(401, 'OTP_INVALID', { attemptsLeft: 4 }),
    );
    await begin();
    await typeCode(page, '111111');
    await page.getByRole('button', { name: 'Selfie matches' }).click();
    await expect(page.getByText('Wrong code (4 left)')).toBeVisible();
    api.on('POST', '/me/beneficiaries/:id/verify', {
      status: 202,
      json: {
        status: 'IN_REVIEW',
        beneficiaryId: started.beneficiaryId,
        masked: started.masked,
        verifiedAt: null,
        holdUntil: null,
      },
    });
    await typeCode(page, '222222');
    await expect(page.getByText("We're checking your account")).toBeVisible();
    // The selfie result was reused with the second code (one stub call).
    expect(api.calls('POST', '/kyc/rematch/:id/stub-result')).toHaveLength(1);
    expect(api.calls('POST', '/me/beneficiaries/:id/verify').at(-1)).toMatchObject({
      code: '222222',
      rematchProviderRef: 'stub-rematch-9',
    });
    expect(await seriousAxe(page)).toEqual([]);

    // In review shows on the page afterwards.
    view = {
      current: null,
      pending: {
        id: started.beneficiaryId,
        kind: 'UPI',
        masked: started.masked,
        status: 'IN_REVIEW',
      },
      holdUntil: null,
    };
    await page.goto('/money/payout-account');
    await expect(
      page.getByText(/We're checking the name on your new account \(as\*\*\*\*@okaxis\)/),
    ).toBeVisible();

    // Selfie mismatch: "We couldn't confirm it's you" and Start again.
    view = { current: null, pending: null, holdUntil: null };
    api.on('POST', '/me/beneficiaries/:id/verify', problem(403, 'SELFIE_MISMATCH'));
    await begin();
    await typeCode(page, '333333');
    await page.getByRole('button', { name: "Selfie doesn't match" }).click();
    await expect(page.getByText("We couldn't confirm it's you")).toBeVisible();
    expect(api.calls('POST', '/kyc/rematch/:id/stub-result').at(-1)).toEqual({
      outcome: 'NO_MATCH',
    });
    await page.getByRole('button', { name: 'Start again' }).click();
    await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();

    // The account cannot be verified: §9 text with the reason.
    api.on(
      'POST',
      '/me/beneficiaries/:id/verify',
      problem(409, 'BENEFICIARY_INVALID', { reason: 'ACCOUNT_CLOSED' }),
    );
    await page.getByLabel('UPI ID', { exact: true }).fill('asha@okaxis');
    await page.getByRole('button', { name: 'Continue' }).click();
    await typeCode(page, '444444');
    await page.getByRole('button', { name: 'Selfie matches' }).click();
    await expect(
      page.getByText(
        "We couldn't verify this account This account is closed. Add another account.",
      ),
    ).toBeVisible();

    // Identity not verified: verify first, then come back here.
    me = { ...FAKE_ME, kyc: { status: 'NOT_STARTED', retriesLeft: 3 } };
    await page.goto('/money/payout-account');
    await expect(page.getByRole('link', { name: 'Verify identity' })).toHaveAttribute(
      'href',
      `/kyc?returnTo=${encodeURIComponent('/money/payout-account')}`,
    );
  });
});
