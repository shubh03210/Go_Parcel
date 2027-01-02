// Handover, recipient and delivery-monitor screens (P6-09; App Flow §5.3–§5.6, §6.6–§6.8, §7, §11.1; custody spec
// §10, §12, §13, §21). T-E2E-CUS-04: the party screens — the traveler's cash tap before the code, a code typed offline
// shows "Saved — will verify when you're back online" and never a success before the server's answer; the sender's
// lockout → "Get new codes" (WhatsApp OTP) → their new code; packing photos taken with the in-page camera and uploaded
// (the upload state while the store is slow); the exception report, the photo list and the trip's handover list; the
// P7 buttons stay hidden (custody OP-19). T-E2E-CUS-05: the recipient page — OTP → delivery → codes → the traveler's
// code → delivered. T-E2E-CUS-03: the recipient page loads nothing from another origin, has no error-reporting SDK
// and sends the strict headers. T-E2E-CUS-06: the staff delivery monitor — views, "Load more", the audited detail.
// Sessions and API answers are mocked (support/session.ts, support/market.ts, support/handover.ts); the API side is in
// apps/api/test/custody.
import { expect, type Page, type Request, test } from '@playwright/test';
import { typeCode } from './support/auth';
import { seriousAxe } from './support/axe';
import { collectCspErrors } from './support/csp';
import {
  CODE_DISPLAY,
  type DeliveryView,
  deliveryView,
  HANDOVER_IDS,
  handoverResult,
  monitorDetail,
  monitorRow,
  RECIPIENT_TOKEN,
  recipientReady,
  stage,
} from './support/handover';
import { type ApiMock, IDS, inDays, mockApi } from './support/market';
import { mockStaffSession, mockUserSession, problem } from './support/session';

const ID = HANDOVER_IDS.delivery;
const PRICE = 18_900;
/** Buttons of P7 backends, hidden until then (custody OP-19). */
const P7_BUTTONS =
  /decline|refused|missed the handover|return plan|call|quick message|message|location/i;

/** GET /deliveries/:id answers `current` (a test changes it as the server would). */
function deliveryApi(api: ApiMock, start: DeliveryView): { set: (v: DeliveryView) => void } {
  let current = start;
  api.on('GET', '/deliveries/:id', () => ({ json: current }));
  return {
    set: (v) => {
      current = v;
    },
  };
}

async function userPage(page: Page): Promise<ApiMock> {
  await mockUserSession(page);
  return mockApi(page);
}

async function expectNoP7Buttons(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: P7_BUTTONS })).toHaveCount(0);
  await expect(page.getByRole('link', { name: P7_BUTTONS })).toHaveCount(0);
}

test.describe('handover screens (T-E2E-CUS-04)', () => {
  test('traveler pickup: cash first, then the code; offline it is saved, never a success before the answer', async ({
    page,
    context,
  }) => {
    const errors = collectCspErrors(page);
    const api = await userPage(page);
    const live = deliveryView({
      paymentMethod: 'CASH_PICKUP',
      cashConfirmation: { stage: 'PICKUP', amountPaise: PRICE, confirmedAt: null },
    });
    const delivery = deliveryApi(api, live);
    api.on('POST', '/deliveries/:id/cash-received', () => {
      const confirmedAt = inDays(0);
      delivery.set({
        ...live,
        cashConfirmation: { stage: 'PICKUP', amountPaise: PRICE, confirmedAt },
      });
      return { json: { deliveryId: ID, stage: 'PICKUP', amountPaise: PRICE, confirmedAt } };
    });
    api.on('POST', '/deliveries/:id/pickup', () => {
      delivery.set({
        ...live,
        status: 'IN_TRANSIT',
        cashConfirmation: { stage: 'PICKUP', amountPaise: PRICE, confirmedAt: inDays(0) },
        stages: live.stages.map((s) =>
          s.stage === 'PICKUP' ? { ...s, verifiedAt: inDays(0) } : s,
        ),
      });
      return { json: handoverResult('PICKUP', 'IN_TRANSIT') };
    });

    await page.goto(`/deliveries/${ID}/pickup`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pickup');
    await expect(page.getByText('Booking GP-7K3Q')).toBeVisible();
    await expect(page.getByText('Collect ₹189 in cash')).toBeVisible();
    // The code entry waits for the cash tap (OP-3).
    await expect(page.getByText('Confirm the cash first, then enter the code.')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Digit 1 of 6' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: "Enter Ravi's code" })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expectNoP7Buttons(page);
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Cash ₹189 received' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Did you receive ₹189 in cash?');
    await dialog.getByRole('button', { name: 'Cash ₹189 received' }).click();
    await expect(page.getByText('Cash ₹189 received ✓')).toBeVisible();
    expect(api.calls('POST', '/deliveries/:id/cash-received')).toEqual([{ stage: 'PICKUP' }]);

    // No network: the code is saved on the phone, nothing claims the pickup happened.
    await context.setOffline(true);
    await typeCode(page, '123456');
    await expect(page.getByTestId('saved-offline')).toContainText(
      "Saved — will verify when you're back online",
    );
    await expect(page.getByText('Picked up ✓')).toHaveCount(0);
    expect(api.calls('POST', '/deliveries/:id/pickup')).toHaveLength(0);

    // Back online: the outbox sends it with the device time; the page reads the server's answer.
    await context.setOffline(false);
    await expect(page.getByText('Picked up ✓')).toBeVisible({ timeout: 15_000 });
    const [sent] = api.calls('POST', '/deliveries/:id/pickup') as {
      code: string;
      claimedAt: string;
    }[];
    expect(sent?.code).toBe('123456');
    expect(typeof sent?.claimedAt).toBe('string');
    expect(errors).toEqual([]);
  });

  test('a wrong code says how many tries are left; the locked traveler is told to ask for new codes', async ({
    page,
  }) => {
    const api = await userPage(page);
    const live = deliveryView();
    const delivery = deliveryApi(api, live);
    let attempts = 0;
    api.on('POST', '/deliveries/:id/pickup', () => {
      attempts += 1;
      if (attempts === 1) return problem(422, 'CODE_INVALID', { attemptsLeft: 1 });
      delivery.set({
        ...live,
        stages: live.stages.map((s) =>
          s.stage === 'PICKUP' ? { ...s, locked: true, attemptsLeft: 0 } : s,
        ),
      });
      return problem(422, 'CODE_INVALID', { attemptsLeft: 0 });
    });

    await page.goto(`/deliveries/${ID}/pickup`);
    await typeCode(page, '111111');
    await expect(page.getByText('Wrong code (1 left)')).toBeVisible();
    await expect(page.getByText('Picked up ✓')).toHaveCount(0);
    await typeCode(page, '222222');
    await expect(page.getByText('Code entry locked').first()).toBeVisible();
    await expect(
      page.getByText('Too many wrong codes. Ask Ravi to get new codes, then try again.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Get new codes' })).toHaveCount(0);
  });

  test('sender pickup: locked → "Get new codes" with the WhatsApp code → tap to show the new code', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await userPage(page);
    const locked = deliveryView({
      role: 'SENDER',
      stages: [stage({ locked: true, attemptsLeft: 0 })],
    });
    const delivery = deliveryApi(api, locked);
    api.on('POST', '/deliveries/:id/codes/:stage/regenerate', (request: Request) => {
      const body = request.postDataJSON() as { otpId?: string };
      if (body.otpId === undefined)
        return {
          status: 202,
          json: { otpSent: true, otpId: HANDOVER_IDS.otp, resendAfterSeconds: 30 },
        };
      delivery.set({ ...locked, stages: [stage({ regenerationsLeft: 1 })] });
      return { json: { regeneratedCount: 1, regenerationsLeft: 1 } };
    });
    api.on('GET', '/deliveries/:id/codes/:stage', { json: CODE_DISPLAY('482913') });

    await page.goto(`/deliveries/${ID}/pickup`);
    await expect(page.getByText('Code entry locked')).toBeVisible();
    // The seat of the traveler (after the reveal) and the sender's note about inspection; no code is fetched yet.
    await expect(page.getByText('Meena may ask to see inside.', { exact: false })).toBeVisible();
    expect(api.calls('GET', '/deliveries/:id/codes/:stage')).toHaveLength(0);
    await expectNoP7Buttons(page);
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Get new codes' }).click();
    await expect(
      page.getByText('We sent a code to your WhatsApp.', { exact: false }),
    ).toBeVisible();
    await typeCode(page, '654321');
    await expect(page.getByRole('button', { name: 'Tap to show my code' })).toBeVisible();
    expect(api.calls('POST', '/deliveries/:id/codes/:stage/regenerate')).toEqual([
      {},
      { otpId: HANDOVER_IDS.otp, otpCode: '654321' },
    ]);

    await page.getByRole('button', { name: 'Tap to show my code' }).click();
    await expect(page.getByTestId('my-code')).toHaveText('482913');
    await expect(page.getByText('Never share your code by phone')).toBeVisible();
    await page.getByRole('button', { name: 'Hide code' }).click();
    await expect(page.getByTestId('my-code')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test.describe('with a camera', () => {
    test.use({
      permissions: ['camera'],
      launchOptions: {
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
      },
    });

    test('pack: contents photo → seal with the booking code → sealed photo → upload state → packed', async ({
      page,
    }) => {
      const errors = collectCspErrors(page);
      const api = await userPage(page);
      deliveryApi(api, deliveryView({ role: 'SENDER' }));
      const ids = [HANDOVER_IDS.evidence, HANDOVER_IDS.evidence2];
      let created = 0;
      api.on('POST', '/deliveries/:id/evidence', () => {
        const evidenceId = ids[created % 2] ?? HANDOVER_IDS.evidence;
        created += 1;
        return {
          status: 201,
          json: { evidenceId, uploadUrl: `/e2e-upload/${evidenceId}`, expiresAt: inDays(0, 10) },
        };
      });
      api.on('POST', '/deliveries/:id/evidence/:eid/complete', (request: Request) => ({
        json: {
          evidenceId: new URL(request.url()).pathname.split('/').at(-2),
          stage: 'PACK_CONTENTS',
          status: 'STORED',
          uploadedAt: inDays(0),
        },
      }));
      // The store answers slowly until the test lets it, to show the upload state.
      let release: () => void = () => undefined;
      const slow = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/e2e-upload/**', async (route) => {
        await slow;
        await route.fulfill({ status: 200, body: '' });
      });

      await page.goto(`/deliveries/${ID}/pack`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pack your parcel');
      await expect(page.getByText('Step 1 of 5')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Take photo' })).toBeEnabled({
        timeout: 10_000,
      });
      expect(await seriousAxe(page)).toEqual([]);
      await page.getByRole('button', { name: 'Take photo' }).click();
      await expect(page.getByRole('img', { name: 'The photo you just took' })).toBeVisible();
      await page.getByRole('button', { name: 'Use photo' }).click();

      await expect(page.getByTestId('booking-code')).toHaveText('GP-7K3Q');
      await page.getByRole('button', { name: 'Done, take sealed photo' }).click();
      await expect(
        page.getByText('Take a photo with GP-7K3Q clearly visible on the tape.'),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Take photo' })).toBeEnabled({
        timeout: 10_000,
      });
      await page.getByRole('button', { name: 'Take photo' }).click();
      await page.getByRole('button', { name: 'Use photo' }).click();

      const uploads = page.getByTestId('photo-uploads');
      await expect(uploads).toContainText('Uploading');
      await expect(uploads).toContainText(
        'Saved on this phone. It uploads by itself, even if you lose signal.',
      );
      await expect(page.getByText('Packed ✓')).toHaveCount(0);
      release();
      await expect(page.getByText('Packed ✓')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole('link', { name: 'Go to pickup' })).toHaveAttribute(
        'href',
        `/deliveries/${ID}/pickup`,
      );
      const sentStages = (api.calls('POST', '/deliveries/:id/evidence') as { stage: string }[]).map(
        (b) => b.stage,
      );
      expect(sentStages.sort()).toEqual(['PACK_CONTENTS', 'PACK_SEALED']);
      expect(errors).toEqual([]);
    });
  });

  test('exception report: cause and description → confirm → sent', async ({ page }) => {
    const api = await userPage(page);
    deliveryApi(
      api,
      deliveryView({
        status: 'IN_TRANSIT',
        stages: deliveryView().stages.map((s) =>
          s.stage === 'PICKUP' ? { ...s, verifiedAt: inDays(0, -60) } : s,
        ),
      }),
    );
    api.on('POST', '/deliveries/:id/exception-report', {
      status: 201,
      json: {
        deliveryId: ID,
        reportId: HANDOVER_IDS.report,
        status: 'EXCEPTION',
        cause: 'DAMAGE_REPORTED',
      },
    });

    await page.goto(`/deliveries/${ID}/report`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Report loss or damage');
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Submit report' }).click();
    await expect(page.getByText('Choose what happened')).toBeVisible();
    await page.getByRole('radio', { name: 'Parcel damaged' }).check();
    await page
      .getByLabel('What happened', { exact: true })
      .fill('The box was crushed under a suitcase.');
    await page.getByRole('button', { name: 'Submit report' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Send this report?');
    await dialog.getByRole('button', { name: 'Submit report' }).click();
    await expect(page.getByText('Report sent')).toBeVisible();
    expect(api.calls('POST', '/deliveries/:id/exception-report')).toEqual([
      { type: 'DAMAGE_REPORTED', description: 'The box was crushed under a suitcase.' },
    ]);
  });

  test('photos: stored photos from short-lived links, a pending one marked', async ({ page }) => {
    const errors = collectCspErrors(page);
    const api = await userPage(page);
    await page.route('**/e2e-files/**', (route) =>
      route.fulfill({ status: 200, contentType: 'image/jpeg', body: '' }),
    );
    api.on('GET', '/deliveries/:id/evidence', {
      json: {
        items: [
          {
            evidenceId: HANDOVER_IDS.evidence,
            stage: 'PACK_SEALED',
            status: 'STORED',
            capturedAt: inDays(0, -30),
            uploadedAt: inDays(0, -29),
            integrityFailed: false,
            url: '/e2e-files/sealed.jpg',
            urlExpiresAt: inDays(0, 5),
          },
          {
            evidenceId: HANDOVER_IDS.evidence2,
            stage: 'PICKUP',
            status: 'PENDING',
            capturedAt: inDays(0, -5),
            uploadedAt: null,
            integrityFailed: false,
            url: '/e2e-files/pickup.jpg',
            urlExpiresAt: inDays(0, 5),
          },
        ],
      },
    });

    await page.goto(`/deliveries/${ID}/evidence`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Photos');
    await expect(page.getByRole('img', { name: 'Sealed parcel' })).toHaveAttribute(
      'src',
      '/e2e-files/sealed.jpg',
    );
    await expect(page.getByText('Uploading')).toBeVisible();
    await expect(page.getByText('Photo links work for 5 minutes.')).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('trip handovers: by stop and time, badges, cash to collect, bus approach buttons', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await userPage(page);
    const row = {
      deliveryId: ID,
      bookingId: IDS.booking,
      shortCode: 'GP-7K3Q',
      deliveryStatus: 'PENDING_PICKUP' as const,
      paymentMethod: 'CASH_PICKUP' as const,
      cashAmountPaise: PRICE,
      sender: { firstName: 'Ravi' },
      stage: 'PICKUP' as const,
      round: 1,
      live: true,
      stopId: IDS.pickupStop,
      stopName: 'Sarwate Bus Stand',
      stopTime: inDays(0, 20),
      windowStartsAt: inDays(0, -40),
      syncDueAt: inDays(0, 120),
      approach30At: null,
      arrivedAt: null,
      verifiedAt: null,
      claimedAt: inDays(0, -1),
      badges: ['CLAIMED' as const],
    };
    api.on('GET', '/trips/:id/handovers', {
      json: {
        tripId: IDS.trip,
        tripMode: 'BUS',
        items: [
          row,
          {
            ...row,
            deliveryId: HANDOVER_IDS.delivery2,
            shortCode: 'GP-9XY2',
            paymentMethod: 'ONLINE',
            cashAmountPaise: null,
            stage: 'DELIVERY',
            live: false,
            stopId: IDS.deliveryStop,
            stopName: 'ISBT Bhopal',
            stopTime: inDays(0, 300),
            claimedAt: null,
            badges: [],
          },
        ],
      },
    });
    api.on('POST', '/deliveries/:id/approach', { json: { stage: 'PICKUP', kind: 'THIRTY_MIN' } });

    await page.goto(`/trips/${IDS.trip}/handovers`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText("Today's handovers");
    await expect(page.getByRole('heading', { level: 2 }).first()).toContainText(
      'Sarwate Bus Stand',
    );
    await expect(page.getByText('Pickup from Ravi')).toBeVisible();
    await expect(page.getByText('Handover noted')).toBeVisible();
    await expect(page.getByText('Collect ₹189 in cash')).toBeVisible();
    await expect(page.getByText('Delivery for Ravi')).toBeVisible();
    await expect(page.getByText('Later')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open pickup' })).toHaveAttribute(
      'href',
      `/deliveries/${ID}/pickup`,
    );
    await expect(page.getByRole('link', { name: 'Open delivery' })).toHaveCount(0);
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Send “30 min away”' }).click();
    await expect(page.getByText('“30 min away” sent')).toBeVisible();
    expect(api.calls('POST', '/deliveries/:id/approach')).toEqual([
      { stage: 'PICKUP', kind: 'THIRTY_MIN' },
    ]);
    await expectNoP7Buttons(page);
    expect(errors).toEqual([]);
  });

  test('handover pages send the strict headers with the camera for this origin only', async ({
    page,
  }) => {
    const api = await userPage(page);
    deliveryApi(api, deliveryView());
    const response = await page.goto(`/deliveries/${ID}/pickup`);
    const headers = response?.headers() ?? {};
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['permissions-policy']).toContain('camera=(self)');
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['content-security-policy']).toMatch(/connect-src 'self'/);
  });
});

test.describe('recipient page', () => {
  test('T-E2E-CUS-05: OTP → delivery and seat → tap to show the code → enter the traveler\u2019s code → delivered', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await mockApi(page);
    let view:
      ReturnType<typeof recipientReady> | { state: 'OTP_REQUIRED'; privacyNoticeVersion: string } =
      {
        state: 'OTP_REQUIRED',
        privacyNoticeVersion: '1.0',
      };
    api.on('GET', '/recipient/:token', () => ({ json: view }));
    api.on('POST', '/recipient/:token/otp', (request: Request) => {
      const body = request.postDataJSON() as { code?: string };
      if (body.code === undefined)
        return {
          status: 202,
          json: { sent: true, resendAfterSeconds: 30, maskedPhone: '••••1234' },
        };
      view = recipientReady({ codAmountPaise: PRICE });
      return { json: { state: 'READY' } };
    });
    api.on('GET', '/recipient/:token/codes', {
      json: CODE_DISPLAY('907153', { stage: 'DELIVERY' }),
    });
    api.on('POST', '/recipient/:token/deliver', () => {
      view = recipientReady({ status: 'DELIVERED', deliveredAt: inDays(0), codAmountPaise: PRICE });
      return { json: handoverResult('DELIVERY', 'DELIVERED') };
    });

    await page.goto(`/r/${RECIPIENT_TOKEN}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your parcel delivery');
    await expect(page.getByText('Before you continue')).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Read the recipient privacy notice' }),
    ).toBeVisible();
    // Nothing about the delivery before the OTP.
    await expect(page.getByText('Ravi')).toHaveCount(0);
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByText('Enter the code sent to your phone (••••1234)')).toBeVisible();
    await typeCode(page, '246810');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Parcel from Ravi');
    await expect(page.getByTestId('recipient-seat')).toHaveText('B2 · 34 · Lower');
    await expect(page.getByText('Pay on delivery')).toBeVisible();
    expect(api.calls('GET', '/recipient/:token/codes')).toHaveLength(0);
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Tap to show codes' }).click();
    await page.getByRole('button', { name: 'Tap to show my code' }).click();
    await expect(page.getByTestId('my-code')).toHaveText('907153');
    await expect(page.getByText('Never share your code by phone')).toBeVisible();
    await expectNoP7Buttons(page);

    await page.getByRole('button', { name: /^Enter the Travel Partner.s code$/ }).click();
    await typeCode(page, '135790');
    await expect(page.getByText('Delivered ✓')).toBeVisible();
    expect(api.calls('POST', '/recipient/:token/deliver')).toEqual([
      expect.objectContaining({ code: '135790' }),
    ]);
    expect(errors).toEqual([]);
  });

  test('an unknown or expired link shows the generic page', async ({ page }) => {
    const api = await mockApi(page);
    api.on('GET', '/recipient/:token', { json: { state: 'UNAVAILABLE' } });
    await page.goto(`/r/${RECIPIENT_TOKEN}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText("This link isn't available");
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('T-E2E-CUS-03: no third-party origin, no error-reporting SDK, strict headers on /r/*', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('GET', '/recipient/:token', {
      json: { state: 'OTP_REQUIRED', privacyNoticeVersion: '1.0' },
    });
    const origins = new Set<string>();
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (url.protocol === 'http:' || url.protocol === 'https:') origins.add(url.origin);
    });

    const response = await page.goto(`/r/${RECIPIENT_TOKEN}`);
    await expect(page.getByRole('button', { name: 'Send code' })).toBeVisible();
    const appOrigin = new URL(page.url()).origin;
    expect([...origins]).toEqual([appOrigin]);

    const headers = response?.headers() ?? {};
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['x-robots-tag']).toContain('noindex');
    expect(headers['permissions-policy']).toContain('camera=()');
    const csp = headers['content-security-policy'] ?? '';
    // Every source is this origin, a nonce, data:/blob: or none (no host of another origin, unless the object store).
    const sources = csp
      .split(';')
      .flatMap((d) => d.trim().split(/\s+/).slice(1))
      .filter(
        (s) =>
          !/^('self'|'none'|'strict-dynamic'|'unsafe-eval'|'nonce-[^']+'|data:|blob:)$/.test(s),
      );
    expect(sources.filter((s) => s !== process.env['STORAGE_ORIGIN'])).toEqual([]);

    // The HTML and every script the page loaded: no Sentry (or other error-reporting SDK).
    const html = (await response?.text()) ?? '';
    expect(html).not.toMatch(/sentry/i);
    const scripts = await page.evaluate(() =>
      Array.from(document.scripts, (s) => s.src).filter((src) => src !== ''),
    );
    for (const src of scripts) {
      expect(new URL(src).origin).toBe(appOrigin);
      const body = await (await page.request.get(src)).text();
      expect(body, src).not.toMatch(/sentry|ingest\.sentry|browser\.sentry-cdn/i);
    }
  });
});

test.describe('staff delivery monitor', () => {
  const ADMIN_URL = process.env['ADMIN_URL'] ?? '';
  test.skip(process.env['ADMIN_URL'] === undefined, 'no admin host in this environment');

  test('T-E2E-CUS-06: views, "Load more", the detail drawer', async ({ page }) => {
    const errors = collectCspErrors(page);
    await mockStaffSession(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    const api = await mockApi(page);
    const queries: string[] = [];
    const second = monitorRow({
      deliveryId: HANDOVER_IDS.delivery2,
      shortCode: 'GP-9XY2',
      status: 'EXCEPTION',
      flags: ['EXCEPTION'],
      paymentMethod: 'ONLINE',
    });
    api.on('GET', '/admin/deliveries', (request: Request) => {
      const url = new URL(request.url());
      queries.push(url.search);
      const view = url.searchParams.get('view') ?? 'today';
      const cursor = url.searchParams.get('cursor');
      const items = cursor === null ? [monitorRow()] : [second];
      return {
        json: { view, asOf: inDays(0), items, nextCursor: cursor === null ? 'page-2' : null },
      };
    });
    api.on('GET', '/admin/deliveries/:id', { json: monitorDetail() });

    await page.goto(`${ADMIN_URL}/deliveries`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Deliveries');
    await expect(page.getByRole('link', { name: 'Today' })).toHaveAttribute('aria-current', 'page');
    const first = page.getByRole('row', { name: /GP-7K3Q/ });
    await expect(first).toContainText('Sync overdue');
    await expect(first).toContainText('Claimed');
    await expect(first).toContainText('Cash on delivery');
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Load more' }).click();
    await expect(page.getByRole('row', { name: /GP-9XY2/ })).toContainText('Exception');
    await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
    expect(queries).toEqual(['?view=today', '?view=today&cursor=page-2']);

    await page.getByRole('link', { name: 'Overdue' }).click();
    await expect(page).toHaveURL(`${ADMIN_URL}/deliveries?view=overdue`);
    await expect.poll(() => queries.at(-1)).toBe('?view=overdue');

    await page
      .getByRole('row', { name: /GP-7K3Q/ })
      .getByRole('link')
      .click();
    await expect(page).toHaveURL(`${ADMIN_URL}/deliveries?view=overdue&id=${ID}`);
    const drawer = page.getByTestId('review-drawer');
    await expect(drawer).toContainText('Delivery GP-7K3Q');
    await expect(drawer).toContainText('Handover stages');
    await expect(drawer).toContainText('Pickup photo');
    // A photo opens only with a reason (BR-15).
    await expect(drawer.getByRole('button', { name: 'View photo' })).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
