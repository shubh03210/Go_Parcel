// The P6 exit on the screens (Plan P6-10; custody spec §21 "P6 exit" rows; App Flow §5.3–§5.6, §6.6–§6.8, §7, §9).
// T-E2E-CUS-01: a full simulated journey from packing to delivered on two phones — two browser contexts (sender,
// traveler) and a third for the recipient's link: the sender packs with the in-page camera → the traveler confirms the
// cash and types the sender's code with no network (saved, never a success) while the sender taps "Handed over —
// waiting for network" → back online the saved code is verified → both phones show "Picked up" → the traveler's
// handover photo → the recipient opens the WhatsApp link, enters the OTP, taps to show the codes and types the code
// the traveler's phone shows → "Delivered" on all three. T-E2E-CUS-02: a cash pickup whose commission (E8) takes the
// traveler's dues to CFG-DUES-BLOCK → the DUES banner → pay the dues link → the banner is gone.
//
// The three phones share one stateful stand-in of the API (JourneyApi below): it checks each code against the codes it
// issued, moves the delivery as the server does and answers every phone from the same state, so a phone only sees
// what another phone did through the "server". The real API side of both rows, with every module, sweeper and handler,
// is apps/api/test/custody/p6-exit.test.ts (T-E2E-CUS-01 API level, T-CSH-03): a journey against the live local stack
// would need a trip, a parcel and a confirmed booking created through the P3–P5 screens and a clock two hours before
// departure, which a smoke run cannot control.
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  type Request,
  test,
} from '@playwright/test';
import { devices } from '@playwright/test';
import type { components } from '@goparcel/api-client';
import { typeCode } from './support/auth';
import { seriousAxe } from './support/axe';
import { collectCspErrors } from './support/csp';
import {
  deliveryView,
  HANDOVER_IDS,
  RECIPIENT_TOKEN,
  recipientReady,
  stage,
} from './support/handover';
import { type ApiMock, IDS, inDays, mockApi } from './support/market';
import { FAKE_ME, mockUserSession, problem } from './support/session';

type S = components['schemas'];
type Role = 'SENDER' | 'TRAVELER';
type StageName = 'PICKUP' | 'DELIVERY';

const ID = HANDOVER_IDS.delivery;
const PRICE = 18_900;
const SENDER_ME: S['Me'] = {
  ...FAKE_ME,
  id: HANDOVER_IDS.sender,
  profile: { ...FAKE_ME.profile, displayFirstName: 'Ravi' },
};
const TRAVELER_ME: S['Me'] = {
  ...FAKE_ME,
  profile: { ...FAKE_ME.profile, displayFirstName: 'Meena' },
};

test.use({
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

/** The one "server" the three phones talk to: issued codes, the delivery's state and every call it answered. */
class JourneyApi {
  /** Codes as issued at confirmation: the counterparty code (sender / recipient) and the traveler code per stage. */
  readonly codes: Record<StageName, { COUNTERPARTY: string; TRAVELER: string }> = {
    PICKUP: { COUNTERPARTY: '482913', TRAVELER: '615204' },
    DELIVERY: { COUNTERPARTY: '907153', TRAVELER: '135790' },
  };
  status: S['DeliveryView']['status'] = 'PENDING_PICKUP';
  verifiedAt: Record<StageName, string | null> = { PICKUP: null, DELIVERY: null };
  claimedAt: string | null = null;
  cashConfirmedAt: string | null = null;
  recipientVerified = false;
  readonly evidence = new Map<string, number>();
  readonly log: string[] = [];
  private evidenceSeq = 0;
  /** Upload grants not yet completed: evidence id → stage. */
  private readonly pendingStages = new Map<string, string>();

  view(role: Role): S['DeliveryView'] {
    const base = deliveryView({ role, tripMode: 'BUS', paymentMethod: 'CASH_PICKUP' });
    return {
      ...base,
      status: this.status,
      cashConfirmation: { stage: 'PICKUP', amountPaise: PRICE, confirmedAt: this.cashConfirmedAt },
      stages: [
        stage({ verifiedAt: this.verifiedAt.PICKUP, claimedAt: this.claimedAt }),
        stage({
          stage: 'DELIVERY',
          stopId: IDS.deliveryStop,
          stopName: 'ISBT Bhopal',
          stopTime: inDays(0, 300),
          windowStartsAt: inDays(0, 240),
          syncDueAt: inDays(0, 420),
          revealAt: inDays(0, 180),
          // The DELIVERY seat is revealed once the parcel is picked up (custody §8.1).
          revealed: this.verifiedAt.PICKUP !== null,
          verifiedAt: this.verifiedAt.DELIVERY,
        }),
      ],
      evidence: [...this.evidence].map(([s, count]) => ({
        stage: s as S['DeliveryView']['evidence'][number]['stage'],
        status: 'STORED' as const,
        count,
      })),
    };
  }

  /** A code submitted for `stage` by `by`: checked against the other side's code, as the server does. */
  verify(stageName: StageName, by: 'TRAVELER' | 'COUNTERPARTY', code: string) {
    const expected =
      by === 'TRAVELER' ? this.codes[stageName].COUNTERPARTY : this.codes[stageName].TRAVELER;
    if (stageName === 'PICKUP' && this.cashConfirmedAt === null)
      return problem(409, 'CASH_NOT_CONFIRMED');
    if (code !== expected) return problem(422, 'CODE_INVALID', { attemptsLeft: 4 });
    if (this.verifiedAt[stageName] === null) {
      this.verifiedAt[stageName] = inDays(0);
      this.status = stageName === 'PICKUP' ? 'IN_TRANSIT' : 'DELIVERED';
      this.log.push(`${stageName}:${by}`);
    }
    return {
      json: {
        bookingId: IDS.booking,
        deliveryId: ID,
        stage: stageName,
        verifiedAt: this.verifiedAt[stageName],
        status: this.status,
      },
    };
  }

  /** The party routes of one phone (a signed-in sender or traveler). */
  party(api: ApiMock, role: Role): void {
    api.on('GET', '/deliveries/:id', () => ({ json: this.view(role) }));
    api.on('GET', '/deliveries/:id/codes/:stage', (request: Request) => {
      const stageName = new URL(request.url()).pathname.split('/').at(-1) as StageName;
      const side = role === 'SENDER' ? 'COUNTERPARTY' : 'TRAVELER';
      if (stageName === 'DELIVERY' && this.verifiedAt.PICKUP === null)
        return problem(409, 'STATE_CONFLICT', { currentStatus: 'NOT_YET' });
      this.log.push(`show:${role}:${stageName}`);
      return {
        json: {
          code: this.codes[stageName][side],
          stage: stageName,
          attemptsLeft: 5,
          locked: false,
        },
      };
    });
    api.on('POST', '/deliveries/:id/cash-received', () => {
      this.cashConfirmedAt ??= inDays(0);
      return {
        json: {
          deliveryId: ID,
          stage: 'PICKUP',
          amountPaise: PRICE,
          confirmedAt: this.cashConfirmedAt,
        },
      };
    });
    api.on('POST', '/deliveries/:id/pickup', (request: Request) => {
      const { code } = request.postDataJSON() as { code: string };
      return this.verify('PICKUP', role === 'TRAVELER' ? 'TRAVELER' : 'COUNTERPARTY', code);
    });
    api.on('POST', '/deliveries/:id/deliver', (request: Request) => {
      const { code } = request.postDataJSON() as { code: string };
      return this.verify('DELIVERY', 'TRAVELER', code);
    });
    api.on('POST', '/deliveries/:id/handover-claim', (request: Request) => {
      const body = request.postDataJSON() as { stage: StageName; claimedAt?: string };
      this.claimedAt ??= body.claimedAt ?? inDays(0);
      this.log.push(`claim:${role}`);
      return {
        status: 201,
        json: {
          claimId: HANDOVER_IDS.report,
          deliveryId: ID,
          stage: body.stage,
          party: role,
          claimedAt: this.claimedAt,
        },
      };
    });
    api.on('POST', '/deliveries/:id/evidence', (request: Request) => {
      const body = request.postDataJSON() as { stage: string };
      this.evidenceSeq += 1;
      const evidenceId = `00000000-0000-4000-8000-0000005${String(50_000 + this.evidenceSeq)}`;
      this.log.push(`photo:${role}:${body.stage}`);
      this.pendingStages.set(evidenceId, body.stage);
      return {
        status: 201,
        json: { evidenceId, uploadUrl: `/e2e-upload/${evidenceId}`, expiresAt: inDays(0, 10) },
      };
    });
    api.on('POST', '/deliveries/:id/evidence/:eid/complete', (request: Request) => {
      const evidenceId = new URL(request.url()).pathname.split('/').at(-2) ?? '';
      const stageName = this.pendingStages.get(evidenceId) ?? 'PICKUP';
      this.evidence.set(stageName, (this.evidence.get(stageName) ?? 0) + 1);
      return { json: { evidenceId, stage: stageName, status: 'STORED', uploadedAt: inDays(0) } };
    });
  }

  /** The recipient link's routes (no account; the OTP opens a session on this phone). */
  recipient(api: ApiMock): void {
    api.on('GET', '/recipient/:token', () => ({
      json: this.recipientVerified
        ? recipientReady({
            status: this.status === 'DELIVERED' ? 'DELIVERED' : 'IN_TRANSIT',
            deliveredAt: this.verifiedAt.DELIVERY,
          })
        : { state: 'OTP_REQUIRED', privacyNoticeVersion: '1.0' },
    }));
    api.on('POST', '/recipient/:token/otp', (request: Request) => {
      const body = request.postDataJSON() as { code?: string };
      if (body.code === undefined)
        return {
          status: 202,
          json: { sent: true, resendAfterSeconds: 30, maskedPhone: '••••1234' },
        };
      this.recipientVerified = true;
      return { json: { state: 'READY' } };
    });
    api.on('GET', '/recipient/:token/codes', () => ({
      json: {
        code: this.codes.DELIVERY.COUNTERPARTY,
        stage: 'DELIVERY',
        attemptsLeft: 5,
        locked: false,
      },
    }));
    api.on('POST', '/recipient/:token/deliver', (request: Request) => {
      const { code } = request.postDataJSON() as { code: string };
      return this.verify('DELIVERY', 'COUNTERPARTY', code);
    });
  }
}

/** A phone: its own browser context (own storage, own IndexedDB outbox), camera allowed, service worker blocked. */
async function phone(browser: Browser, baseURL: string | undefined): Promise<BrowserContext> {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  return browser.newContext({
    viewport,
    userAgent,
    deviceScaleFactor,
    isMobile,
    hasTouch,
    ...(baseURL === undefined ? {} : { baseURL }),
    permissions: ['camera'],
    serviceWorkers: 'block',
  });
}

async function partyPage(
  context: BrowserContext,
  me: S['Me'],
  journey: JourneyApi,
  role: Role,
): Promise<Page> {
  const page = await context.newPage();
  await mockUserSession(page, me);
  journey.party(await mockApi(page), role);
  return page;
}

async function takePhoto(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: 'Take photo' })).toBeEnabled({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Take photo' }).click();
  await expect(page.getByRole('img', { name: 'The photo you just took' })).toBeVisible();
  await page.getByRole('button', { name: 'Use photo' }).click();
}

test.describe('P6 exit', () => {
  test('T-E2E-CUS-01: packing to delivered on two phones (and the recipient link), the traveler typing the code offline', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const journey = new JourneyApi();
    const senderPhone = await phone(browser, baseURL);
    const travelerPhone = await phone(browser, baseURL);
    const recipientPhone = await phone(browser, baseURL);
    try {
      const sender = await partyPage(senderPhone, SENDER_ME, journey, 'SENDER');
      const traveler = await partyPage(travelerPhone, TRAVELER_ME, journey, 'TRAVELER');
      const senderErrors = collectCspErrors(sender);
      const travelerErrors = collectCspErrors(traveler);

      // 1. The sender packs: contents photo → seal with the booking code → sealed photo → uploaded → packed.
      await sender.goto(`/deliveries/${ID}/pack`);
      await expect(sender.getByRole('heading', { level: 1 })).toHaveText('Pack your parcel');
      await takePhoto(sender);
      await expect(sender.getByTestId('booking-code')).toHaveText('GP-7K3Q');
      await sender.getByRole('button', { name: 'Done, take sealed photo' }).click();
      await takePhoto(sender);
      await expect(sender.getByText('Packed ✓')).toBeVisible({ timeout: 20_000 });
      expect([...journey.evidence.keys()].sort()).toEqual(['PACK_CONTENTS', 'PACK_SEALED']);

      // 2. At the seat (revealed): the sender taps to show their code; the traveler confirms the cash.
      await sender.getByRole('link', { name: 'Go to pickup' }).click();
      await expect(sender).toHaveURL(`/deliveries/${ID}/pickup`);
      await sender.getByRole('button', { name: 'Tap to show my code' }).click();
      const shown = (await sender.getByTestId('my-code').textContent()) ?? '';
      expect(shown).toBe(journey.codes.PICKUP.COUNTERPARTY);
      expect(await seriousAxe(sender)).toEqual([]);

      await traveler.goto(`/deliveries/${ID}/pickup`);
      await expect(traveler.getByRole('heading', { level: 1 })).toHaveText('Pickup');
      await traveler.getByRole('button', { name: 'Cash ₹189 received' }).click();
      await traveler
        .getByRole('dialog')
        .getByRole('button', { name: 'Cash ₹189 received' })
        .click();
      await expect(traveler.getByText('Cash ₹189 received ✓')).toBeVisible();

      // 3. The traveler's phone loses the network and types the code the sender's phone shows: saved, no success.
      let offline = false;
      await traveler.route('**/api/v1/deliveries/*/pickup', (route) =>
        offline ? route.abort('internetdisconnected') : route.fallback(),
      );
      offline = true;
      await travelerPhone.setOffline(true);
      await typeCode(traveler, shown);
      await expect(traveler.getByTestId('saved-offline')).toContainText(
        "Saved — will verify when you're back online",
      );
      await expect(traveler.getByText('Picked up ✓')).toHaveCount(0);
      expect(journey.status).toBe('PENDING_PICKUP');
      //    The sender notes the handover (a claim, not custody).
      await sender.getByRole('button', { name: 'Handed over — waiting for network' }).click();
      await expect(
        sender.getByText('Handover noted. It is confirmed once the code is verified.'),
      ).toBeVisible();
      expect(journey.status).toBe('PENDING_PICKUP');

      // 4. Back online: the saved entry is sent with its device time and verified by the "server".
      offline = false;
      await travelerPhone.setOffline(false);
      await expect(traveler.getByText('Picked up ✓')).toBeVisible({ timeout: 15_000 });
      expect(journey.log).toContain('PICKUP:TRAVELER');
      expect(journey.status).toBe('IN_TRANSIT');
      await sender.reload();
      await expect(sender.getByText('Picked up ✓')).toBeVisible();

      //    The traveler's handover photo.
      await traveler.getByRole('button', { name: 'Take handover photo' }).click();
      await takePhoto(traveler);
      await expect(traveler.getByText('Photo uploaded ✓', { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      expect(journey.evidence.get('PICKUP')).toBe(1);

      // 5. The recipient opens the WhatsApp link on their phone: OTP first, then the delivery and the codes.
      const recipient = await recipientPhone.newPage();
      journey.recipient(await mockApi(recipient));
      await recipient.goto(`/r/${RECIPIENT_TOKEN}`);
      await recipient.getByRole('button', { name: 'Send code' }).click();
      await typeCode(recipient, '246810');
      await expect(recipient.getByRole('heading', { level: 1 })).toHaveText('Parcel from Ravi');

      // 6. At the delivery stop: the traveler shows their code; the recipient types it on the link → delivered.
      await traveler.goto(`/deliveries/${ID}/deliver`);
      await expect(traveler.getByRole('heading', { level: 1 })).toHaveText('Delivery');
      await traveler.getByRole('button', { name: 'Show my code' }).click();
      await traveler.getByRole('button', { name: 'Tap to show my code' }).click();
      const travelerCode = (await traveler.getByTestId('my-code').textContent()) ?? '';
      expect(travelerCode).toBe(journey.codes.DELIVERY.TRAVELER);

      await recipient.getByRole('button', { name: 'Tap to show codes' }).click();
      await recipient.getByRole('button', { name: /^Enter the Travel Partner.s code$/ }).click();
      await typeCode(recipient, travelerCode);
      await expect(recipient.getByText('Delivered ✓')).toBeVisible();
      expect(journey.status).toBe('DELIVERED');
      expect(journey.log).toContain('DELIVERY:COUNTERPARTY');
      expect(await seriousAxe(recipient)).toEqual([]);

      //    Both phones read the same truth.
      await traveler.reload();
      await expect(traveler.getByText('Delivered ✓')).toBeVisible();
      await sender.goto(`/deliveries/${ID}/evidence`);
      await expect(sender.getByRole('heading', { level: 1 })).toHaveText('Photos');
      expect(senderErrors).toEqual([]);
      expect(travelerErrors).toEqual([]);
    } finally {
      await senderPhone.close();
      await travelerPhone.close();
      await recipientPhone.close();
    }
  });

  test('T-E2E-CUS-02: a cash pickup whose commission takes the dues to the block → the DUES banner → pay the dues link → banner gone', async ({
    page,
  }) => {
    const PROVIDER = 'http://pay.e2e.test';
    const journey = new JourneyApi();
    let me: S['Me'] = TRAVELER_ME;
    await mockUserSession(page, me);
    const api = await mockApi(page);
    journey.party(api, 'TRAVELER');
    await page.route('**/api/v1/me', (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: me }) : route.fallback(),
    );
    // Earlier unpaid cash commissions (₹978.63) + this booking's commission and GST (₹26.37) = ₹1,005 ≥ ₹1,000.
    const item = (
      id: string,
      amountPaise: number,
      createdAt: string,
    ): S['DuesSummary']['items'][number] => ({
      id,
      role: 'TRAVELER',
      source: 'CASH_COMMISSION',
      bookingId: IDS.booking,
      amountPaise,
      outstandingPaise: amountPaise,
      createdAt,
      writtenOff: false,
    });
    const owed: S['DuesSummary'] = {
      totalPaise: 100_500,
      senderPaise: 0,
      travelerPaise: 100_500,
      writtenOffPaise: 0,
      oldestUnpaidAt: inDays(-5),
      openLink: null,
      items: [
        item('00000000-0000-4000-8000-000000550011', 97_863, inDays(-5)),
        item('00000000-0000-4000-8000-000000550012', 2_637, inDays(0)),
      ],
    };
    let dues = owed;
    let back = '';
    api.on('GET', '/me/dues', () => ({ json: dues }));
    api.on('POST', '/me/dues/payment-link', () => ({
      status: 201,
      json: {
        linkId: '00000000-0000-4000-8000-000000560011',
        amountPaise: dues.totalPaise,
        expiresAt: inDays(1),
        url: `${PROVIDER}/links/link_1`,
      },
    }));
    await page.route(`${PROVIDER}/**`, async (route) => {
      if (route.request().method() === 'POST') {
        // Paid: the dues are cleared and money.dues-policy lifts the DUES restriction (money spec §10.5, §11).
        dues = { ...owed, totalPaise: 0, travelerPaise: 0, items: [], oldestUnpaidAt: null };
        me = TRAVELER_ME;
        await route.fulfill({ status: 303, headers: { location: back } });
        return;
      }
      await route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="en"><head><title>Fake payment link</title></head><body><h1>Fake payment link</h1><form method="post"><button type="submit">Pay</button></form></body></html>',
      });
    });

    // The cash pickup: cash first, then the sender's code.
    await page.goto(`/deliveries/${ID}/pickup`);
    await page.getByRole('button', { name: 'Cash ₹189 received' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cash ₹189 received' }).click();
    await expect(page.getByText('Cash ₹189 received ✓')).toBeVisible();
    await typeCode(page, journey.codes.PICKUP.COUNTERPARTY);
    await expect(page.getByText('Picked up ✓')).toBeVisible();
    // The server posted E8; the traveler's dues reached CFG-DUES-BLOCK and money.dues-policy restricted the account.
    me = {
      ...TRAVELER_ME,
      status: 'RESTRICTED',
      statusReason: 'DUES',
      restrictionReasons: ['DUES'],
    };

    await page.goto('/home');
    await expect(page.getByTestId('restriction-banner')).toHaveText(
      'Clear your dues of ₹1,005 to continue',
    );
    await page.getByRole('link', { name: 'Pay dues' }).first().click();
    await expect(page).toHaveURL('/money/dues');
    back = page.url();
    await expect(page.getByTestId('dues-total')).toHaveText('₹1,005');
    await expect(page.getByText('Commission on a cash booking').first()).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Pay ₹1,005' }).click();
    await expect(page.getByRole('heading', { name: 'Fake payment link' })).toBeVisible();
    await page.getByRole('button', { name: 'Pay' }).click();
    await expect(page).toHaveURL('/money/dues');
    await expect(page.getByText('You have no dues to pay')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('restriction-banner')).toHaveCount(0);
  });
});
