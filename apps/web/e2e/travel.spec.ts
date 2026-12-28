// Travel Partner screens (P3-09; App Flow §6.1, §2.4; KYC-005, PD-19, network spec §8, OP-24): the onboarding
// checklist, my vehicles and adding a vehicle with its documents. API answers are mocked (support/market.ts); the
// API side is tested in apps/api/test/network/travelers.test.ts.
import { expect, test } from '@playwright/test';
import { seriousAxe } from './support/axe';
import {
  bodyOf,
  IDS,
  JPEG,
  mockApi,
  READY_SETTINGS,
  type TravelSettings,
  UPLOAD,
} from './support/market';
import { mockUserSession, problem } from './support/session';

const NO_PROFILE: TravelSettings = {
  exists: false,
  cashOptIn: false,
  rulesAcceptedAt: null,
  hasPublishedTrip: false,
  vehicles: [],
};

test.describe('Travel Partner screens', () => {
  test.beforeEach(async ({ page }) => {
    await mockUserSession(page);
  });

  test('checklist: the first visit creates the profile, "I understand" accepts the rules, then the first trip opens', async ({
    page,
  }) => {
    const api = await mockApi(page);
    let settings: TravelSettings = NO_PROFILE;
    api.on('GET', '/me/travel-settings', () => ({ json: settings }));
    api.on('PATCH', '/me/travel-settings', (req) => {
      const body = bodyOf<{ rulesAccepted?: boolean; cashOptIn?: boolean }>(req);
      settings = {
        ...settings,
        exists: true,
        ...(body.rulesAccepted === true ? { rulesAcceptedAt: '2026-12-28T10:00:00Z' } : {}),
        ...(body.cashOptIn === undefined ? {} : { cashOptIn: body.cashOptIn }),
      };
      return { json: settings };
    });

    await page.goto('/travel');
    await expect(page).toHaveURL(/\/travel\/onboarding$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Before your first trip');
    const steps = page.getByTestId('onboarding-steps');
    await expect(steps.getByRole('heading', { name: 'Rules for carrying parcels' })).toBeVisible();
    await expect.poll(() => api.calls('PATCH', '/me/travel-settings')).toEqual([{}]);
    await expect(page.getByText('Accept the rules to create your first trip.')).toBeVisible();
    await expect(steps.getByRole('link', { name: 'Start' })).toHaveAttribute(
      'href',
      '/kyc?returnTo=%2Ftravel%2Fonboarding',
    );
    await expect(steps.getByRole('link', { name: 'Add vehicle' })).toHaveAttribute(
      'href',
      '/travel/vehicles/new?returnTo=%2Ftravel%2Fonboarding',
    );
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('switch', { name: 'Accept cash bookings' }).click();
    await expect(page.getByRole('switch', { name: 'Accept cash bookings' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.getByRole('button', { name: 'I understand' }).click();
    await expect(page.getByRole('link', { name: 'Create your first trip' })).toHaveAttribute(
      'href',
      '/trips/new',
    );
    expect(api.calls('PATCH', '/me/travel-settings')).toEqual([
      {},
      { cashOptIn: true },
      { rulesAccepted: true },
    ]);
  });

  test('checklist: paused sign-ups (SWITCH-TRAVELER-ONBOARDING) are explained and the steps that need them are disabled', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('GET', '/me/travel-settings', { json: NO_PROFILE });
    api.on(
      'PATCH',
      '/me/travel-settings',
      problem(503, 'SERVICE_PAUSED', { switchKey: 'SWITCH-TRAVELER-ONBOARDING' }),
    );
    await page.goto('/travel/onboarding');
    await expect(
      page.getByText('New Travel Partner sign-ups are paused. Please try again later.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'I understand' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Add vehicle' })).toBeDisabled();
    await expect(page.getByRole('switch', { name: 'Accept cash bookings' })).toBeDisabled();
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('/travel/vehicles lists vehicles with their documents; empty state; the insurance notice from the trip wizard', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('GET', '/vehicles', { json: { items: [] } });
    await page.goto('/travel/vehicles');
    await expect(page.getByText('No vehicles yet')).toBeVisible();

    api.on('GET', '/vehicles', {
      json: {
        items: [
          {
            id: IDS.vehicle,
            registrationMasked: 'MP09AB••34',
            makeModel: 'Maruti Swift',
            colour: 'White',
            status: 'PENDING',
            verifiedAt: null,
            insuranceExpiresOn: null,
            documents: [
              {
                id: IDS.document,
                kind: 'DRIVING_LICENCE',
                status: 'VERIFIED',
                expiresOn: null,
                createdAt: '2026-12-20T00:00:00Z',
              },
              {
                id: '00000000-0000-4000-8000-0000000f0003',
                kind: 'INSURANCE',
                status: 'REJECTED',
                expiresOn: '2027-06-30',
                createdAt: '2026-12-20T00:00:00Z',
              },
            ],
          },
        ],
      },
    });
    await page.goto('/travel/vehicles?notice=VEHICLE_INSURANCE_EXPIRED');
    await expect(page.locator('main').getByRole('alert')).toContainText(
      'insurance of your car has expired',
    );
    await expect(page.getByRole('heading', { name: 'Maruti Swift' })).toBeVisible();
    await expect(page.getByText('MP09AB••34')).toBeVisible();
    await expect(page.getByText('Not uploaded')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Upload documents' })).toHaveAttribute(
      'href',
      `/travel/vehicles/new?vehicle=${IDS.vehicle}`,
    );
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('/travel/vehicles/new adds the vehicle, then uploads a document to the signed URL and completes it (KYC-005)', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('POST', '/vehicles', { status: 201, json: { vehicleId: IDS.vehicle } });
    api.on('POST', '/vehicles/:id/documents', {
      status: 201,
      json: { documentId: IDS.document, upload: UPLOAD },
    });
    api.on('POST', '/vehicles/:id/documents/:doc/complete', { json: { status: 'PENDING' } });
    await page.goto('/travel/vehicles/new?returnTo=%2Ftrips%2Fnew');

    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByLabel('Registration number')).toBeFocused();
    await page.getByLabel('Registration number').fill('mp 09 ab 1234');
    await page.getByLabel('Make and model').fill('Maruti Swift');
    await page.getByLabel('Colour').fill('White');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Car documents');
    expect(api.calls('POST', '/vehicles')).toEqual([
      { registration: 'MP 09 AB 1234', makeModel: 'Maruti Swift', colour: 'White' },
    ]);
    expect(await seriousAxe(page)).toEqual([]);

    const insurance = page
      .locator('form')
      .filter({ has: page.getByRole('heading', { name: 'Insurance' }) });
    await insurance.getByRole('button', { name: 'Upload' }).click();
    await expect(insurance.getByText('Enter the date the insurance is valid until')).toBeVisible();
    await insurance.getByLabel('Valid until').fill('2027-06-30');
    await insurance.getByLabel('Photo or PDF of the document').setInputFiles(JPEG);
    await insurance.getByRole('button', { name: 'Upload' }).click();
    await expect(insurance.getByText("Sent. We'll check it and let you know.")).toBeVisible();
    expect(api.calls('POST', '/vehicles/:id/documents')).toEqual([
      { kind: 'INSURANCE', contentType: 'image/jpeg', byteSize: 4, expiresOn: '2027-06-30' },
    ]);
    expect(api.calls('POST', '/vehicles/:id/documents/:doc/complete')).toEqual([
      { sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown as string },
    ]);
    await page.getByRole('button', { name: 'Finish later' }).click();
    await expect(page).toHaveURL(/\/trips\/new$/);
  });

  test('checklist: a ready profile is not created again and the first trip is open', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('GET', '/me/travel-settings', { json: READY_SETTINGS });
    await page.goto('/travel/onboarding');
    await expect(page.getByRole('link', { name: 'Create your first trip' })).toBeVisible();
    expect(api.calls('PATCH', '/me/travel-settings')).toEqual([]);
  });
});
