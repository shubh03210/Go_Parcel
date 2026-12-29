// Marketplace screens (P4-09; App Flow §4, §5.1, §6.4, §6.5, §9; marketplace spec §13, §20): matches with sort and the
// request (T-E2E-MKT-01), open parcels, the offer and its acceptance (T-E2E-MKT-02), the §9 texts
// (T-E2E-MKT-03), the bookings list, the parcel's offers and the booking actions. API answers are mocked
// (support/market.ts); the API side is tested in apps/api/test/marketplace.
import { expect, type Page, test } from '@playwright/test';
import { seriousAxe } from './support/axe';
import {
  type ApiMock,
  type Booking,
  booking,
  IDS,
  inDays,
  matchList,
  matchResult,
  mockApi,
  openParcel,
  PARCEL_KEY,
  RESULT_KEY,
  shipment,
  trip,
} from './support/market';
import { mockUserSession, problem } from './support/session';

const OTHER_TRIP = '00000000-0000-4000-8000-0000000d0009';

const READY = () =>
  shipment({
    originCityId: IDS.indore,
    destinationCityId: IDS.bhopal,
    sizeClass: 'S',
    weightG: 1500,
    categoryId: IDS.books,
    description: 'Two books',
    declaredValuePaise: 80_000,
    windowStart: inDays(1),
    windowEnd: inDays(4),
    recipient: { isSender: true, name: null, phone: null, consent: true },
    paymentMethod: 'CASH_PICKUP',
  });

/** GET /bookings/:id answers `current`; commands replace it. */
function bookingApi(api: ApiMock, start: Booking): { set: (b: Booking) => void } {
  let current = start;
  api.on('GET', '/bookings/:id', () => ({ json: current }));
  return {
    set: (b) => {
      current = b;
    },
  };
}

async function confirmIn(page: Page, name: string): Promise<void> {
  await page.getByRole('dialog').getByRole('button', { name }).click();
}

test.describe('marketplace screens', () => {
  test.beforeEach(async ({ page }) => {
    await mockUserSession(page);
  });

  test('T-E2E-MKT-01 sender: publish → matches (sort by price) → request with the short-halt checkbox → booking REQUESTED', async ({
    page,
  }) => {
    const api = await mockApi(page);
    let parcel = READY();
    api.on('GET', '/shipments/:id', () => ({ json: parcel }));
    api.on('GET', '/shipments/:id/estimate', { json: { available: false, reason: 'NOT_PRICED' } });
    api.on('POST', '/shipments/:id/publish', () => {
      parcel = { ...parcel, status: 'OPEN', published: true, publishedAt: inDays(0) };
      return { json: { status: 'OPEN' } };
    });
    const early = matchResult({ pricePaise: 24_900 });
    const cheap = matchResult({
      resultKey: `${OTHER_TRIP}.${IDS.pickupStop}.${IDS.deliveryStop}`,
      tripId: OTHER_TRIP,
      traveler: { ...matchResult().traveler, firstName: 'Kiran' },
      pricePaise: 14_900,
      shortHalt: true,
      pickupStop: { ...matchResult().pickupStop, haltMinutes: 2 },
      etaAt: inDays(2, 300),
    });
    api.on('GET', '/shipments/:id/matches', (req) => {
      const url = new URL(req.url());
      if (url.searchParams.get('resultKey') === cheap.resultKey) {
        return { json: matchList([cheap], { requestsUsed: 1 }) };
      }
      return {
        json: matchList(
          url.searchParams.get('sort') === 'price' ? [cheap, early] : [early, cheap],
          {
            requestsUsed: 1,
            offersCount: 2,
          },
        ),
      };
    });

    await page.goto(`/parcels/${IDS.shipment}/declaration`);
    await page.getByLabel('I confirm this declaration').check();
    await page.getByLabel('Your full name').fill('Asha Verma');
    await page.getByRole('button', { name: 'Sign & publish' }).click();
    await confirmIn(page, 'Sign & publish');

    await expect(page).toHaveURL(new RegExp(`/parcels/${IDS.shipment}/matches\\?published=1$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Matching trips');
    await expect(page.getByText('Requests used 1 of 3')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Offers (2)' })).toHaveAttribute(
      'href',
      `/parcels/${IDS.shipment}/offers`,
    );
    const cards = page.getByTestId('match-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText('₹249');
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Price, lowest first' }).click();
    await expect(page.getByRole('button', { name: 'Price, lowest first' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(cards.first()).toContainText('₹149');
    await expect(cards.first()).toContainText('Kiran K.');
    await expect(cards.first()).toContainText('Short halt');
    await cards.first().click();

    await expect(page).toHaveURL(`/parcels/${IDS.shipment}/matches/${cheap.resultKey}`);
    await expect(
      page.getByText('The vehicle stops here only 2 minutes.', { exact: false }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Request ₹149' }).click();
    await expect(page.getByText('Please confirm you understand the short halt')).toBeVisible();
    await page.getByLabel('I understand the train stops here only 2 minutes').check();
    expect(await seriousAxe(page)).toEqual([]);

    const requested = booking({
      trip: { ...booking().trip, id: OTHER_TRIP, shortHalt: true },
      counterpart: { ...booking().counterpart, firstName: 'Kiran' },
      shortHaltAck: true,
      pricePaise: 14_900,
    });
    bookingApi(api, requested);
    api.on('POST', '/bookings', { status: 201, json: requested });
    await page.getByRole('button', { name: 'Request ₹149' }).click();
    await confirmIn(page, 'Send request');

    await expect(page).toHaveURL(`/bookings/${IDS.booking}`);
    expect(api.calls('POST', '/bookings').at(-1)).toEqual({
      shipmentId: IDS.shipment,
      tripId: OTHER_TRIP,
      pickupStopId: IDS.pickupStop,
      deliveryStopId: IDS.deliveryStop,
      expectedPricePaise: 14_900,
      shortHaltAck: true,
    });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booking GP-7K3Q9');
    await expect(page.getByText('Requested', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Waiting for Kiran K\. · expires in \d+:\d{2}/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Withdraw request' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Accept' })).toHaveCount(0);
    expect(await seriousAxe(page)).toEqual([]);
  });

  test('T-E2E-MKT-02 traveler: open parcels → offer → the sender accepts the offer (cash) → CONFIRMED on both screens', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('GET', '/trips/:id/open-parcels', {
      json: { tripStatus: 'PUBLISHED', items: [openParcel()], nextCursor: null },
    });
    await page.goto(`/trips/${IDS.trip}/open-parcels`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Matching parcels');
    const card = page.getByTestId('open-parcel-card');
    await expect(card).toContainText('You earn ₹150');
    await expect(card).toContainText('Up to ₹1,000');
    await expect(card).toContainText('Cash at pickup');
    await expect(card).toContainText('Meera K.');
    expect(await seriousAxe(page)).toEqual([]);
    await card.click();

    await expect(page).toHaveURL(`/trips/${IDS.trip}/open-parcels/${PARCEL_KEY}`);
    await expect(page.getByText('Two books')).toBeVisible();
    const offered = booking({
      status: 'OFFERED',
      initiator: 'TRAVELER',
      viewerRole: 'TRAVELER',
      allowedActions: ['WITHDRAW'],
      timeline: [{ status: 'OFFERED', cause: 'OFFERED', at: inDays(0) }],
    });
    const state = bookingApi(api, offered);
    api.on('POST', '/trips/:id/offers', { status: 201, json: offered });
    await page.getByRole('button', { name: 'Send offer' }).click();
    await confirmIn(page, 'Send offer');
    await expect(page).toHaveURL(`/bookings/${IDS.booking}`);
    expect(api.calls('POST', '/trips/:id/offers').at(-1)).toEqual({
      shipmentId: IDS.shipment,
      pickupStopId: IDS.pickupStop,
      deliveryStopId: IDS.deliveryStop,
    });
    await expect(page.getByText(/Waiting for the sender · expires in/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Withdraw offer' })).toBeVisible();

    // The sender's screen: Accept offer (cash) → CONFIRMED.
    const senderView = booking({
      status: 'OFFERED',
      initiator: 'TRAVELER',
      viewerRole: 'SENDER',
      allowedActions: ['ACCEPT', 'REJECT'],
    });
    state.set(senderView);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Accept offer' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    const confirmed = {
      ...senderView,
      status: 'CONFIRMED' as const,
      acceptedAt: inDays(0),
      confirmedAt: inDays(0),
      allowedActions: [],
      timeline: [
        ...senderView.timeline,
        { status: 'CONFIRMED' as const, cause: 'ACCEPTED', at: inDays(0) },
      ],
    };
    api.on('POST', '/bookings/:id/accept', { json: confirmed });
    await page.getByRole('button', { name: 'Accept offer' }).click();
    await confirmIn(page, 'Accept offer');
    await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Booking confirmed.', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Accept offer' })).toHaveCount(0);
    expect(api.calls('POST', '/bookings/:id/accept').at(-1)).toEqual({});

    // The Travel Partner's screen.
    const travelerView: Booking = { ...confirmed, viewerRole: 'TRAVELER', earningPaise: 15_000 };
    delete travelerView.pricePaise;
    state.set(travelerView);
    await page.reload();
    await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Booking confirmed.', { exact: false })).toBeVisible();
    await expect(page.getByText('₹150')).toBeVisible();
  });

  test('T-E2E-MKT-03 App Flow §9 texts: MAX_REQUESTS_REACHED, ALREADY_BOOKED (both roles), JOURNEY_TOO_SOON', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('GET', '/shipments/:id/matches', { json: matchList([matchResult()]) });
    api.on('POST', '/bookings', problem(409, 'MAX_REQUESTS_REACHED', { max: 3 }));
    await page.goto(`/parcels/${IDS.shipment}/matches/${RESULT_KEY}`);
    await page.getByRole('button', { name: 'Request ₹189' }).click();
    await confirmIn(page, 'Send request');
    await expect(
      page.getByRole('alert').filter({ hasText: 'You can have 3 requests at a time' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to parcel' })).toHaveAttribute(
      'href',
      `/parcels/${IDS.shipment}`,
    );

    // The Travel Partner accepts a request another Travel Partner already won.
    const state = bookingApi(api, booking({ viewerRole: 'TRAVELER' }));
    api.on('POST', '/bookings/:id/accept', problem(409, 'ALREADY_BOOKED'));
    await page.goto(`/bookings/${IDS.booking}`);
    await page.getByRole('button', { name: 'Accept', exact: true }).click();
    await confirmIn(page, 'Accept');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Another Travel Partner was just accepted' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'See matching parcels' })).toHaveAttribute(
      'href',
      `/trips/${IDS.trip}/open-parcels`,
    );

    api.on('POST', '/bookings/:id/accept', problem(409, 'JOURNEY_TOO_SOON'));
    await page.getByRole('button', { name: 'Accept', exact: true }).click();
    await confirmIn(page, 'Accept');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Too close to departure' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to trip' })).toHaveAttribute(
      'href',
      `/trips/${IDS.trip}`,
    );

    // The sender accepts an offer on a parcel that is already booked.
    state.set(
      booking({
        status: 'OFFERED',
        initiator: 'TRAVELER',
        viewerRole: 'SENDER',
        allowedActions: ['ACCEPT', 'REJECT'],
      }),
    );
    api.on('POST', '/bookings/:id/accept', problem(409, 'ALREADY_BOOKED'));
    await page.reload();
    await page.getByRole('button', { name: 'Accept offer' }).click();
    await confirmIn(page, 'Accept offer');
    await expect(
      page.getByRole('alert').filter({ hasText: 'This parcel is already booked' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to parcel' })).toHaveAttribute(
      'href',
      `/parcels/${IDS.shipment}`,
    );
  });

  test('/bookings: role and status chips filter GET /bookings; a card opens the booking', async ({
    page,
  }) => {
    const api = await mockApi(page);
    const queries: URLSearchParams[] = [];
    api.on('GET', '/bookings', (req) => {
      const q = new URL(req.url()).searchParams;
      queries.push(q);
      const role = q.get('role');
      return {
        json: {
          items: role === 'TRAVELER' ? [] : [booking()],
          nextCursor: null,
        },
      };
    });
    await page.goto('/bookings');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Bookings');
    await expect(page.getByRole('link', { name: /Indore → Bhopal/ })).toContainText('GP-7K3Q9');
    expect(await seriousAxe(page)).toEqual([]);
    expect(queries.at(-1)?.get('role')).toBeNull();
    expect(queries.at(-1)?.get('status')).toBe(
      'REQUESTED,OFFERED,ACCEPTED_AWAITING_PAYMENT,CONFIRMED,IN_FULFILMENT',
    );
    await page.getByRole('button', { name: 'As Travel Partner' }).click();
    await expect(page.getByText('No bookings match this filter')).toBeVisible();
    expect(queries.at(-1)?.get('role')).toBe('TRAVELER');
    await page.getByRole('button', { name: 'All' }).click();
    await page.getByRole('button', { name: 'Past' }).click();
    await expect(page.getByRole('button', { name: 'Past' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(queries.at(-1)?.get('status')).toContain('CANCELLED_BY_SENDER');
    bookingApi(api, booking());
    await page.getByRole('link', { name: /Indore → Bhopal/ }).click();
    await expect(page).toHaveURL(`/bookings/${IDS.booking}`);
  });

  test('/parcels/:id/offers lists the live offers; the parcel page links to matches and offers and lists live bookings', async ({
    page,
  }) => {
    const api = await mockApi(page);
    const offer = booking({
      status: 'OFFERED',
      initiator: 'TRAVELER',
      allowedActions: ['ACCEPT', 'REJECT'],
    });
    api.on('GET', '/bookings', (req) => {
      const q = new URL(req.url()).searchParams;
      expect(q.get('shipmentId')).toBe(IDS.shipment);
      expect(q.get('role')).toBe('SENDER');
      return { json: { items: [offer], nextCursor: null } };
    });
    await page.goto(`/parcels/${IDS.shipment}/offers`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Offers from Travel Partners');
    await expect(page.getByRole('link', { name: /Indore → Bhopal/ })).toContainText('Offer');
    expect(await seriousAxe(page)).toEqual([]);

    api.on('GET', '/shipments/:id', {
      json: { ...READY(), status: 'OPEN', published: true, publishedAt: inDays(0) },
    });
    await page.goto(`/parcels/${IDS.shipment}`);
    await expect(page.getByRole('link', { name: 'See matching trips' })).toHaveAttribute(
      'href',
      `/parcels/${IDS.shipment}/matches`,
    );
    await expect(page.getByRole('link', { name: 'See offers' })).toHaveAttribute(
      'href',
      `/parcels/${IDS.shipment}/offers`,
    );
    await expect(page.getByRole('region', { name: 'Requests and offers' })).toContainText(
      'GP-7K3Q9',
    );
  });

  test('booking actions: withdraw a request ⟳; reject → /trips/:id; decline → offers; withdraw while awaiting payment warns about the mark', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('GET', '/trips/:id', { json: trip({ status: 'PUBLISHED' }) });
    const state = bookingApi(api, booking());
    api.on('POST', '/bookings/:id/withdraw', {
      json: booking({
        status: 'CANCELLED_BY_SENDER',
        cancelReason: 'SENDER_WITHDREW',
        allowedActions: [],
      }),
    });
    await page.goto(`/bookings/${IDS.booking}`);
    await page.getByRole('button', { name: 'Withdraw request' }).click();
    await confirmIn(page, 'Withdraw');
    await expect(page.getByText('The sender withdrew')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Find another trip' })).toHaveAttribute(
      'href',
      `/parcels/${IDS.shipment}/matches`,
    );

    state.set(booking({ viewerRole: 'TRAVELER' }));
    api.on('POST', '/bookings/:id/reject', { json: booking({ status: 'REJECTED' }) });
    await page.reload();
    await page.getByRole('button', { name: 'Reject' }).click();
    await confirmIn(page, 'Reject');
    await expect(page).toHaveURL(`/trips/${IDS.trip}`);

    state.set(
      booking({
        status: 'OFFERED',
        initiator: 'TRAVELER',
        allowedActions: ['ACCEPT', 'REJECT'],
      }),
    );
    await page.goto(`/bookings/${IDS.booking}`);
    await page.getByRole('button', { name: 'Decline' }).click();
    await confirmIn(page, 'Decline');
    await expect(page).toHaveURL(`/parcels/${IDS.shipment}/offers`);

    state.set(
      booking({
        status: 'ACCEPTED_AWAITING_PAYMENT',
        viewerRole: 'TRAVELER',
        paymentMethod: 'ONLINE',
        paymentDueAt: inDays(0, 15),
        allowedActions: ['CANCEL'],
      }),
    );
    api.on('POST', '/bookings/:id/cancel', {
      json: booking({ status: 'CANCELLED_BY_TRAVELER', viewerRole: 'TRAVELER' }),
    });
    await page.goto(`/bookings/${IDS.booking}`);
    await expect(page.getByText('Waiting for payment')).toBeVisible();
    await page.getByRole('button', { name: 'Withdraw' }).click();
    await expect(page.getByRole('dialog')).toContainText('reliability mark');
    await confirmIn(page, 'Withdraw');
    await expect(page).toHaveURL(`/trips/${IDS.trip}`);
  });

  test('ops attention: "GoParcel support is handling this booking" with Help', async ({ page }) => {
    const api = await mockApi(page);
    bookingApi(
      api,
      booking({ status: 'CONFIRMED', opsAttention: 'CUSTODY_RESOLUTION', allowedActions: [] }),
    );
    await page.goto(`/bookings/${IDS.booking}`);
    await expect(page.getByText('GoParcel support is handling this booking')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Help', exact: true })).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
  });
});
