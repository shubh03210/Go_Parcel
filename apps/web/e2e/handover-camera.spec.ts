// The in-page camera on the handover screens (P6-09; App Flow §5.3; custody spec §12.1, §12.2; D-16), part of
// T-E2E-CUS-04: Chromium's fake camera stands in for the phone's rear camera. Packing photos are taken in the page,
// queued on the phone and uploaded; the upload state shows while the store is slow, and "Packed ✓" only after both
// photos are stored. API answers are mocked (support/market.ts, support/handover.ts).
import { expect, type Request, test } from '@playwright/test';
import { seriousAxe } from './support/axe';
import { collectCspErrors } from './support/csp';
import { deliveryView, HANDOVER_IDS } from './support/handover';
import { inDays, mockApi } from './support/market';
import { mockUserSession } from './support/session';

const ID = HANDOVER_IDS.delivery;

test.use({
  permissions: ['camera'],
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

test.describe('handover camera (T-E2E-CUS-04)', () => {
  test('pack: contents photo → seal with the booking code → sealed photo → upload state → packed', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    await mockUserSession(page);
    const api = await mockApi(page);
    api.on('GET', '/deliveries/:id', { json: deliveryView({ role: 'SENDER' }) });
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
