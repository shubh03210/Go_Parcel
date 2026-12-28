// Trip screens (P3-09; App Flow §6.2, §6.3; TRIP-001 … TRIP-005; network spec §4, §10.1): the wizard with the train
// schedule prefill, publish and its error routing (T-E2E-TRP-01, user half — the staff approval in /admin/tickets is
// P3-10), my trips, trip detail with cancel, delay and a new ticket. API answers are mocked (support/market.ts); the
// API side is tested in apps/api/test/network/trips.test.ts.
import { expect, type Page, test } from '@playwright/test';
import { seriousAxe } from './support/axe';
import {
  bodyOf,
  capacityFrom,
  IDS,
  inDays,
  istDay,
  JPEG,
  mockApi,
  type ApiMock,
  READY_SETTINGS,
  stopsFrom,
  type Trip,
  trip,
  UPLOAD,
} from './support/market';
import { mockUserSession, problem } from './support/session';

/** A stateful trip API: create, PATCH, ticket upload; `publish` answers what the test sets. */
async function tripApi(page: Page): Promise<{ api: ApiMock; current: () => Trip }> {
  const api = await mockApi(page);
  let saved = trip();
  api.on('GET', '/me/travel-settings', { json: READY_SETTINGS });
  api.on('POST', '/trips', (req) => {
    saved = trip({ mode: bodyOf<{ mode: Trip['mode'] }>(req).mode });
    return { status: 201, json: saved };
  });
  api.on('GET', '/trips/:id', () => ({ json: saved }));
  api.on('PATCH', '/trips/:id', (req) => {
    const body = bodyOf<Record<string, unknown>>(req);
    saved = {
      ...saved,
      ...(body['trainNumber'] === undefined ? {} : { trainNumber: body['trainNumber'] as string }),
      ...(body['travelDate'] === undefined ? {} : { travelDate: body['travelDate'] as string }),
      ...(body['stops'] === undefined ? {} : { stops: stopsFrom(body['stops'] as never) }),
      ...(body['coach'] === undefined ? {} : { coach: body['coach'] as string }),
      ...(body['seat'] === undefined ? {} : { seat: body['seat'] as string | null }),
      ...(body['pnr'] === undefined ? {} : { pnrSet: true }),
      ...(body['capacity'] === undefined
        ? {}
        : { capacity: capacityFrom(body['capacity'] as never) }),
      ...(body['cashEnabled'] === undefined ? {} : { cashEnabled: body['cashEnabled'] as boolean }),
    };
    return { json: saved };
  });
  api.on('POST', '/trips/:id/ticket', {
    status: 201,
    json: { proofId: IDS.proof, upload: UPLOAD },
  });
  api.on('POST', '/trips/:id/ticket/:proof/complete', () => {
    saved = {
      ...saved,
      ticket: { proofId: IDS.proof, status: 'PENDING', uploaded: true, rejectReason: null },
    };
    return { json: { ticketStatus: 'PENDING' } };
  });
  return { api, current: () => saved };
}

const SCHEDULE = () => ({
  available: true,
  droppedStations: 1,
  stops: [
    {
      placeId: IDS.indoreJn,
      stationCode: 'INDB',
      schedArrival: null,
      schedDeparture: inDays(2),
      haltMinutes: 0,
      cumDistanceM: 0,
    },
    {
      placeId: IDS.dewas,
      stationCode: 'DWX',
      schedArrival: inDays(2, 40),
      schedDeparture: inDays(2, 42),
      haltMinutes: 2,
      cumDistanceM: 38_000,
    },
    {
      placeId: IDS.bhopalJn,
      stationCode: 'BPL',
      schedArrival: inDays(2, 240),
      schedDeparture: null,
      haltMinutes: 0,
      cumDistanceM: 186_000,
    },
  ],
});

/** Steps 1–4 of a train trip, ending on step 5 (review). */
async function trainTripToReview(page: Page, api: ApiMock): Promise<void> {
  api.on('GET', '/trains/:number/schedule', { json: SCHEDULE() });
  await page.goto('/trips/new');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('How are you travelling?');
  await expect(page.getByText('Step 1 of 5')).toBeVisible();
  await page.getByRole('radio', { name: /Train/ }).check();
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page).toHaveURL(new RegExp(`/trips/${IDS.trip}/edit\\?step=route$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your route');
  await page.getByLabel('Train number').fill('12919');
  await page.getByLabel('Date the train starts').fill(istDay(inDays(2)));
  await page.getByRole('button', { name: 'Find train' }).click();
  const prefilled = page.getByTestId('schedule-stops');
  await expect(prefilled).toContainText('Indore Jn');
  await expect(prefilled).toContainText('Halt 2 min');
  await expect(prefilled).toContainText('186 km');
  await expect(page.getByText('1 stop of this train is not in our station list')).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Seat and ticket');
  await page.getByLabel('Coach').fill('s4');
  await page.getByLabel('Seat or berth').fill('32');
  await page.getByLabel('PNR').fill('1234567890');
  await page.getByLabel('Photo or PDF of your ticket').setInputFiles(JPEG);
  await page.getByRole('button', { name: 'Upload ticket' }).click();
  await expect(page.getByText('Ticket uploaded. Our team checks it.')).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Space for parcels');
  await page.getByLabel('Size S').fill('2');
  await page.getByLabel('Size M').fill('1');
  await page.getByLabel('Total weight (kg)').fill('8');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check and publish');
}

test.describe('trip screens', () => {
  test.beforeEach(async ({ page }) => {
    await mockUserSession(page);
  });

  test('T-E2E-TRP-01: train trip wizard — prefilled stops, seat, PNR and ticket, capacity, publish → PENDING_VERIFICATION', async ({
    page,
  }) => {
    const { api } = await tripApi(page);
    await trainTripToReview(page, api);
    expect(api.calls('POST', '/trips')).toEqual([{ mode: 'TRAIN' }]);
    const [route, seat, capacity] = api.calls('PATCH', '/trips/:id') as Record<string, unknown>[];
    expect(route).toMatchObject({ trainNumber: '12919', travelDate: istDay(inDays(2)) });
    expect((route?.['stops'] as unknown[]).length).toBe(3);
    expect(seat).toEqual({ coach: 'S4', seat: '32', seatPosition: null, pnr: '1234567890' });
    expect(capacity).toEqual({ capacity: { weightCapG: 8000, S: 2, M: 1 }, cashEnabled: true });
    // The review shows the PNR only as saved (D-07), and the halt with the short-halt badge.
    const main = page.locator('main');
    await expect(main).not.toContainText('1234567890');
    await expect(main).toContainText('Saved (hidden)');
    await expect(main).toContainText('Short halt');
    expect(await seriousAxe(page)).toEqual([]);

    api.on('POST', '/trips/:id/publish', {
      json: { status: 'PENDING_VERIFICATION', distanceReview: false },
    });
    await page.getByRole('button', { name: 'Publish' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
    await expect(page).toHaveURL(
      new RegExp(`/trips/${IDS.trip}\\?published=PENDING_VERIFICATION$`),
    );
    await expect(
      page.getByText("Trip submitted. We'll let you know when your ticket is verified."),
    ).toBeVisible();
  });

  test('T-E2E-TRP-01: publish errors route as App Flow §6.2 — TICKET_REQUIRED → step 3, TRIP_TOO_SOON → step 2, SERVICE_PAUSED stays', async ({
    page,
  }) => {
    const { api } = await tripApi(page);
    await trainTripToReview(page, api);
    const publish = async (): Promise<void> => {
      await page.getByRole('button', { name: 'Publish' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
    };

    api.on('POST', '/trips/:id/publish', problem(422, 'TICKET_REQUIRED'));
    await publish();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Seat and ticket');
    await expect(page.locator('main').getByRole('alert').first()).toHaveText(
      'Upload your ticket before you publish',
    );
    await page.goto(`/trips/${IDS.trip}/edit?step=review`);

    api.on('POST', '/trips/:id/publish', problem(422, 'TRIP_TOO_SOON'));
    await publish();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your route');
    await expect(page.getByText('This trip starts too soon to publish.')).toBeVisible();
    await page.goto(`/trips/${IDS.trip}/edit?step=review`);

    api.on(
      'POST',
      '/trips/:id/publish',
      problem(503, 'SERVICE_PAUSED', { switchKey: 'SWITCH-MODE-TRAIN' }),
    );
    await publish();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check and publish');
    await expect(page.getByText('Trips by Train are paused')).toBeVisible();

    api.on(
      'POST',
      '/trips/:id/publish',
      problem(403, 'KYC_REQUIRED', { kycStatus: 'NOT_STARTED' }),
    );
    await publish();
    await expect(page).toHaveURL(
      `/kyc?returnTo=${encodeURIComponent(`/trips/${IDS.trip}/edit?step=review`)}&resume=PUBLISH_TRIP&entityId=${IDS.trip}`,
    );
  });

  test('gates (App Flow §3.3): no checklist → /travel/onboarding; car without a vehicle → add vehicle', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('GET', '/me/travel-settings', { json: { ...READY_SETTINGS, rulesAcceptedAt: null } });
    await page.goto('/trips/new');
    await expect(page).toHaveURL(/\/travel\/onboarding$/);

    api.on('GET', '/me/travel-settings', { json: READY_SETTINGS });
    await page.goto('/trips/new');
    await page.getByRole('radio', { name: /Car/ }).check();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page).toHaveURL(/\/travel\/vehicles\/new\?returnTo=%2Ftrips%2Fnew$/);
    expect(api.calls('POST', '/trips')).toEqual([]);
  });

  test('bus trip: stops picked from the master list with arrival and halt', async ({ page }) => {
    const { api } = await tripApi(page);
    await page.goto('/trips/new');
    await page.getByRole('radio', { name: /Bus/ }).check();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your route');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByText('Choose a place').first()).toBeVisible();

    const start = page.locator('li').filter({ has: page.getByRole('heading', { name: 'Start' }) });
    await start.getByLabel('City').selectOption({ label: 'Indore' });
    await start.getByLabel('Bus stand').selectOption({ label: 'Sarwate Bus Stand' });
    await start.getByLabel('Departure time').fill('2027-01-10T06:30');
    const end = page.locator('li').filter({ has: page.getByRole('heading', { name: 'End' }) });
    await end.getByLabel('City').selectOption({ label: 'Bhopal' });
    await end.getByLabel('Bus stand').selectOption({ label: 'ISBT Bhopal' });
    await end.getByLabel('Arrival time').fill('2027-01-10T06:00');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(end.getByText('Must be later than the stop before')).toBeVisible();
    await end.getByLabel('Arrival time').fill('2027-01-10T10:30');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Seat and ticket');
    expect(api.calls('PATCH', '/trips/:id')).toEqual([
      {
        stops: [
          { placeId: IDS.indoreStand, schedArrival: '2027-01-10T01:00:00.000Z', haltMinutes: 5 },
          { placeId: IDS.bhopalStand, schedArrival: '2027-01-10T05:00:00.000Z', haltMinutes: 5 },
        ],
      },
    ]);
  });

  test('/trips lists my trips; the empty state offers Create trip', async ({ page }) => {
    const api = await mockApi(page);
    api.on('GET', '/trips', { json: { items: [], nextCursor: null } });
    await page.goto('/trips');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My trips');
    await expect(page.getByText('No trips yet')).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);

    api.on('GET', '/trips', {
      json: {
        items: [
          {
            id: IDS.trip,
            mode: 'TRAIN',
            status: 'PUBLISHED',
            originPlaceId: IDS.indoreJn,
            destinationPlaceId: IDS.bhopalJn,
            firstDepartureAt: inDays(2),
            lastArrivalAt: inDays(2, 240),
            createdAt: '2026-12-28T00:00:00Z',
          },
        ],
        nextCursor: null,
      },
    });
    await page.goto('/trips?notice=ROUTE_NOT_SUPPORTED');
    await expect(page.locator('main').getByRole('alert')).toHaveText(
      "We can't carry parcels on this route yet",
    );
    const card = page.getByRole('link', { name: /Indore Jn → Bhopal Jn/ });
    await expect(card).toContainText('Published');
    await expect(card).toHaveAttribute('href', `/trips/${IDS.trip}`);
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('/trips/:id: stops, seat without the PNR, capacity; cancel with a reason → /trips (TRIP-004)', async ({
    page,
  }) => {
    const api = await mockApi(page);
    const published = trip({
      status: 'PUBLISHED',
      trainNumber: '12919',
      coach: 'S4',
      seat: '32',
      pnrSet: true,
      firstDepartureAt: inDays(2),
      stops: stopsFrom([
        {
          placeId: IDS.indoreJn,
          schedArrival: inDays(2),
          schedDeparture: inDays(2),
          haltMinutes: 0,
        },
        {
          placeId: IDS.bhopalJn,
          schedArrival: inDays(2, 240),
          schedDeparture: inDays(2, 240),
          haltMinutes: 0,
        },
      ]).map((s, i) => ({ ...s, cumDistanceM: i * 186_000, distanceSource: 'SCHEDULE' as const })),
      capacity: capacityFrom({ S: 2, weightCapG: 8000 }),
      ticket: { proofId: IDS.proof, status: 'VERIFIED', uploaded: true, rejectReason: null },
    });
    api.on('GET', '/trips/:id', { json: published });
    api.on('POST', '/trips/:id/cancel', { json: { status: 'CANCELLED' } });
    api.on('GET', '/trips', { json: { items: [], nextCursor: null } });
    await page.goto(`/trips/${IDS.trip}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Train 12919');
    await expect(page.getByTestId('trip-stops')).toContainText('186 km · railway schedule');
    await expect(page.locator('main')).toContainText('Saved (hidden)');
    await expect(page.locator('main')).toContainText('0 of 2 used');
    await expect(page.getByRole('link', { name: 'Report delay' })).toHaveAttribute(
      'href',
      `/trips/${IDS.trip}/delay`,
    );
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Cancel trip' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Cancel trip' }).click();
    await expect(dialog.getByText('Choose a reason')).toBeVisible();
    await dialog.getByLabel('Reason').selectOption({ label: 'Other' });
    await dialog.getByRole('button', { name: 'Cancel trip' }).click();
    await expect(dialog.getByText('Tell us why').last()).toBeVisible();
    await dialog.getByLabel('Tell us why').fill('Exam moved');
    await dialog.getByRole('button', { name: 'Cancel trip' }).click();
    await expect(page).toHaveURL(/\/trips$/);
    expect(api.calls('POST', '/trips/:id/cancel')).toEqual([
      { reason: 'OTHER', note: 'Exam moved' },
    ]);
  });

  test('/trips/:id/delay sends minutes, the first stop and the reason (TRIP-005); /trips/:id/ticket uploads a new ticket', async ({
    page,
  }) => {
    const api = await mockApi(page);
    const rejected = trip({
      status: 'PUBLISHED',
      trainNumber: '12919',
      stops: stopsFrom([
        {
          placeId: IDS.indoreJn,
          schedArrival: inDays(2),
          schedDeparture: inDays(2),
          haltMinutes: 0,
        },
        {
          placeId: IDS.bhopalJn,
          schedArrival: inDays(2, 240),
          schedDeparture: inDays(2, 240),
          haltMinutes: 0,
        },
      ]),
      ticket: {
        proofId: IDS.proof,
        status: 'NEEDS_REUPLOAD',
        uploaded: true,
        rejectReason: 'UNREADABLE',
      },
    });
    api.on('GET', '/trips/:id', { json: rejected });
    api.on('POST', '/trips/:id/delay', { json: { stops: rejected.stops } });
    await page.goto(`/trips/${IDS.trip}/delay`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Report delay');
    await page.getByRole('button', { name: 'Send delay' }).click();
    await expect(page.getByText('Enter 1 to 1440 minutes').last()).toBeVisible();
    await page.getByLabel('Minutes late').fill('45');
    await page.getByRole('radio', { name: /Outside my control/ }).check();
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Send delay' }).click();
    await expect(page).toHaveURL(new RegExp(`/trips/${IDS.trip}$`));
    expect(api.calls('POST', '/trips/:id/delay')).toEqual([
      { delayMinutes: 45, fromSeq: 0, reason: 'OUTSIDE_CONTROL' },
    ]);

    await expect(page.getByRole('link', { name: 'Upload new ticket' })).toBeVisible();
    api.on('POST', '/trips/:id/ticket', {
      status: 201,
      json: { proofId: IDS.proof, upload: UPLOAD },
    });
    api.on('POST', '/trips/:id/ticket/:proof/complete', { json: { ticketStatus: 'PENDING' } });
    await page.goto(`/trips/${IDS.trip}/ticket`);
    await expect(page.getByText("We couldn't read the ticket")).toBeVisible();
    await page.getByLabel('Photo or PDF of your ticket').setInputFiles(JPEG);
    await page.getByRole('button', { name: 'Upload ticket' }).click();
    await expect(page).toHaveURL(new RegExp(`/trips/${IDS.trip}$`));
    expect(api.calls('POST', '/trips/:id/ticket')).toEqual([
      { contentType: 'image/jpeg', byteSize: 4 },
    ]);
  });
});
