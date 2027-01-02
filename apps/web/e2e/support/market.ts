// API answers for the trip, vehicle and parcel screens (P3-09), given by Playwright instead of the API (page.route),
// like support/session.ts: the suites then run the same on a local stack and on staging, without a verified
// identity, uploaded files or the train-data provider. The API side of every call is tested in apps/api/test.
import type { components } from '@goparcel/api-client';
import type { Page, Request, Route } from '@playwright/test';
import { problem } from './session';

type S = components['schemas'];
export type Trip = S['Trip'];
export type Shipment = S['Shipment'];
export type TravelSettings = S['TravelSettings'];

export const IDS = {
  indore: '00000000-0000-4000-8000-0000000c0001',
  bhopal: '00000000-0000-4000-8000-0000000c0002',
  indoreJn: '00000000-0000-4000-8000-0000000a0001',
  dewas: '00000000-0000-4000-8000-0000000a0002',
  bhopalJn: '00000000-0000-4000-8000-0000000a0003',
  indoreStand: '00000000-0000-4000-8000-0000000a0004',
  bhopalStand: '00000000-0000-4000-8000-0000000a0005',
  books: '00000000-0000-4000-8000-0000000b0001',
  clothes: '00000000-0000-4000-8000-0000000b0002',
  trip: '00000000-0000-4000-8000-0000000d0001',
  proof: '00000000-0000-4000-8000-0000000d0002',
  shipment: '00000000-0000-4000-8000-0000000e0001',
  vehicle: '00000000-0000-4000-8000-0000000f0001',
  document: '00000000-0000-4000-8000-0000000f0002',
  pickupStop: '00000000-0000-4000-8000-000000510001',
  deliveryStop: '00000000-0000-4000-8000-000000510002',
  booking: '00000000-0000-4000-8000-000000520001',
  traveler: '00000000-0000-4000-8000-000000530001',
} as const;

const DAY = 86_400_000;
/** An instant `days` from now at a whole minute (the screens show minutes). */
export const inDays = (days: number, plusMinutes = 0): string =>
  new Date(
    Math.floor((Date.now() + days * DAY) / 60_000) * 60_000 + plusMinutes * 60_000,
  ).toISOString();

/** The calendar day (YYYY-MM-DD) of an instant in India (IST, UTC+05:30), the zone the screens use for dates. */
export const istDay = (iso: string): string =>
  new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10);

export const CITIES: S['CityList'] = {
  items: [
    { id: IDS.bhopal, name: 'Bhopal', nameHi: null, state: 'Madhya Pradesh' },
    { id: IDS.indore, name: 'Indore', nameHi: null, state: 'Madhya Pradesh' },
  ],
};

const place = (
  id: string,
  type: S['Place']['type'],
  name: string,
  cityId: string,
  code: string | null = null,
): S['Place'] => ({
  id,
  type,
  name,
  nameHi: null,
  code,
  cityId,
  location: { lat: 22.7, lon: 75.8 },
});

export const PLACES: S['PlaceList'] = {
  items: [
    place(IDS.indoreJn, 'STATION', 'Indore Jn', IDS.indore, 'INDB'),
    place(IDS.dewas, 'STATION', 'Dewas', IDS.indore, 'DWX'),
    place(IDS.bhopalJn, 'STATION', 'Bhopal Jn', IDS.bhopal, 'BPL'),
    place(IDS.indoreStand, 'BUS_STAND', 'Sarwate Bus Stand', IDS.indore),
    place(IDS.bhopalStand, 'BUS_STAND', 'ISBT Bhopal', IDS.bhopal),
  ],
};

export const CATEGORIES: S['ShipmentCategories'] = {
  items: [
    { id: IDS.books, code: 'BOOKS', name: 'Books and documents', nameHi: null },
    { id: IDS.clothes, code: 'CLOTHES', name: 'Clothes', nameHi: null },
  ],
  prohibitedExamples: ['Cash and currency', 'Jewellery'],
  sizeClasses: [
    { sizeClass: 'S', lengthMm: 300, widthMm: 200, heightMm: 100, maxWeightG: 2000 },
    { sizeClass: 'M', lengthMm: 450, widthMm: 350, heightMm: 200, maxWeightG: 5000 },
    { sizeClass: 'L', lengthMm: 600, widthMm: 400, heightMm: 400, maxWeightG: 10000 },
  ],
};

export const READY_SETTINGS: TravelSettings = {
  exists: true,
  cashOptIn: true,
  rulesAcceptedAt: '2026-12-01T00:00:00Z',
  hasPublishedTrip: false,
  vehicles: [],
};

export function trip(over: Partial<Trip> = {}): Trip {
  return {
    id: IDS.trip,
    mode: 'TRAIN',
    status: 'DRAFT',
    trainNumber: null,
    travelDate: null,
    vehicleId: null,
    coach: null,
    seat: null,
    seatPosition: null,
    pnrSet: false,
    cashEnabled: true,
    distanceReview: false,
    firstDepartureAt: null,
    lastArrivalAt: null,
    publishedAt: null,
    cancelledAt: null,
    cancelReason: null,
    stops: [],
    capacity: null,
    ticket: null,
    createdAt: '2026-12-28T00:00:00Z',
    updatedAt: '2026-12-28T00:00:00Z',
    ...over,
  };
}

/** Saved stops of the trip from a PATCH body (the API's own answer, simplified). */
export function stopsFrom(input: readonly S['TripStopInput'][], shortHaltBelow = 5): Trip['stops'] {
  return input.map((s, seq) => ({
    id: `00000000-0000-4000-8000-0000005${String(seq).padStart(7, '0')}`,
    seq,
    placeId: s.placeId,
    schedArrival: s.schedArrival ?? null,
    schedDeparture: s.schedDeparture ?? s.schedArrival ?? null,
    estArrival: null,
    estDeparture: null,
    haltMinutes: s.haltMinutes ?? null,
    shortHalt: (s.haltMinutes ?? 99) < shortHaltBelow,
    cumDistanceM: null,
    distanceSource: null,
  }));
}

export function capacityFrom(input: S['TripCapacityInput']): Trip['capacity'] {
  return {
    S: { total: input.S ?? 0, used: 0 },
    M: { total: input.M ?? 0, used: 0 },
    L: { total: input.L ?? 0, used: 0 },
    weightCapG: input.weightCapG,
    weightUsedG: 0,
  };
}

export function shipment(over: Partial<Shipment> = {}): Shipment {
  return {
    id: IDS.shipment,
    status: 'DRAFT',
    originCityId: null,
    destinationCityId: null,
    sizeClass: null,
    weightG: null,
    categoryId: null,
    description: null,
    declaredValuePaise: null,
    fragile: false,
    windowStart: null,
    windowEnd: null,
    recipient: { isSender: false, name: null, phone: null, consent: false },
    paymentMethod: null,
    published: false,
    publishedAt: null,
    expiresAt: null,
    cancelledAt: null,
    declarationSignedAt: null,
    createdAt: '2026-12-28T00:00:00Z',
    updatedAt: '2026-12-28T00:00:00Z',
    ...over,
  };
}

/** Applies a draft request to a parcel as the API stores it. */
export function applyDraft(s: Shipment, body: S['ShipmentDraftRequest']): Shipment {
  const r = body.recipient;
  return {
    ...s,
    ...(body.originCityId === undefined ? {} : { originCityId: body.originCityId }),
    ...(body.destinationCityId === undefined ? {} : { destinationCityId: body.destinationCityId }),
    ...(body.sizeClass === undefined ? {} : { sizeClass: body.sizeClass }),
    ...(body.weightG === undefined ? {} : { weightG: body.weightG }),
    ...(body.categoryId === undefined ? {} : { categoryId: body.categoryId }),
    ...(body.description === undefined ? {} : { description: body.description }),
    ...(body.declaredValuePaise === undefined
      ? {}
      : { declaredValuePaise: body.declaredValuePaise }),
    ...(body.fragile === undefined ? {} : { fragile: body.fragile }),
    ...(body.windowStart === undefined ? {} : { windowStart: body.windowStart }),
    ...(body.windowEnd === undefined ? {} : { windowEnd: body.windowEnd }),
    ...(body.paymentMethod === undefined ? {} : { paymentMethod: body.paymentMethod }),
    ...(r === undefined || r === null
      ? {}
      : {
          recipient:
            r.isSender === true
              ? { isSender: true, name: null, phone: null, consent: true }
              : {
                  isSender: false,
                  name: r.name ?? s.recipient.name,
                  phone: r.phone ?? s.recipient.phone,
                  consent: r.consent ?? false,
                },
        }),
  };
}

// --- marketplace (P4-09) -------------------------------------------------------------------------------------

export type MatchResult = S['MatchResult'];
export type OpenParcel = S['OpenParcel'];
export type Booking = S['Booking'];

const matchStop = (
  stopId: string,
  placeId: string,
  name: string,
  cityId: string,
  at: string,
  halt: number,
) => ({
  stopId,
  placeId,
  placeName: name,
  cityId,
  schedArrival: at,
  schedDeparture: at,
  estArrival: null,
  estDeparture: null,
  haltMinutes: halt,
});

/** The leg Indore Jn (+2 days) → Bhopal Jn (4 h later) of the test trip; `halt` minutes at the pickup stop. */
export const LEG = (halt = 10) => ({
  pickupStop: matchStop(IDS.pickupStop, IDS.indoreJn, 'Indore Jn', IDS.indore, inDays(2), halt),
  deliveryStop: matchStop(
    IDS.deliveryStop,
    IDS.bhopalJn,
    'Bhopal Jn',
    IDS.bhopal,
    inDays(2, 240),
    10,
  ),
});

export const RESULT_KEY = `${IDS.trip}.${IDS.pickupStop}.${IDS.deliveryStop}`;
export const PARCEL_KEY = `${IDS.shipment}.${IDS.pickupStop}.${IDS.deliveryStop}`;

const party = (firstName: string) => ({
  firstName,
  lastNameInitial: 'K',
  kycVerified: true,
  ratingAvg: 4.6,
  ratingCount: 12,
  reliabilityMarks: 0,
});

export function matchResult(over: Partial<MatchResult> = {}): MatchResult {
  return {
    resultKey: RESULT_KEY,
    tripId: IDS.trip,
    mode: 'TRAIN',
    traveler: { ...party('Ravi'), completedCount: 7 },
    ...LEG(),
    shortHalt: false,
    pricePaise: 18_900,
    etaAt: inDays(2, 240),
    liveBooking: null,
    ...over,
  };
}

export function matchList(
  items: MatchResult[],
  over: Partial<S['MatchList']> = {},
): S['MatchList'] {
  return {
    shipmentStatus: 'OPEN',
    items,
    pausedModes: [],
    requestsUsed: 0,
    requestsMax: 3,
    offersCount: 0,
    nextCursor: null,
    ...over,
  };
}

export function openParcel(over: Partial<OpenParcel> = {}): OpenParcel {
  return {
    resultKey: PARCEL_KEY,
    shipmentId: IDS.shipment,
    sizeClass: 'S',
    weightG: 1500,
    categoryName: 'Books and documents',
    description: 'Two books',
    fragile: false,
    originCityId: IDS.indore,
    destinationCityId: IDS.bhopal,
    ...LEG(),
    windowStart: inDays(1),
    windowEnd: inDays(4),
    declaredValueBand: 'UP_TO_1000',
    paymentMethod: 'CASH_PICKUP',
    shortHalt: false,
    sender: party('Meera'),
    earningPaise: 15_000,
    etaAt: inDays(2, 240),
    liveBooking: null,
    ...over,
  };
}

/** A booking as one party sees it (§13.2); REQUESTED by the sender, seen by the sender, unless overridden. */
export function booking(over: Partial<Booking> = {}): Booking {
  const viewer = over.viewerRole ?? 'SENDER';
  return {
    id: IDS.booking,
    shortCode: 'GP-7K3Q9',
    status: 'REQUESTED',
    cancelReason: null,
    initiator: 'SENDER',
    viewerRole: viewer,
    deliveryId: null,
    paymentMethod: 'CASH_PICKUP',
    requestExpiresAt: inDays(1),
    paymentDueAt: null,
    acceptedAt: null,
    confirmedAt: null,
    opsAttention: null,
    shortHaltAck: false,
    payment: { latestAttempt: null, refunds: [] },
    parcel: {
      id: IDS.shipment,
      sizeClass: 'S',
      weightG: 1500,
      categoryName: 'Books and documents',
      description: 'Two books',
      fragile: false,
      declaredValuePaise: 80_000,
      originCityId: IDS.indore,
      destinationCityId: IDS.bhopal,
      windowStart: inDays(1),
      windowEnd: inDays(4),
    },
    trip: { id: IDS.trip, mode: 'TRAIN', ...LEG(), shortHalt: false },
    ...(viewer === 'SENDER' ? { pricePaise: 18_900 } : { earningPaise: 15_000 }),
    counterpart:
      viewer === 'SENDER'
        ? {
            firstName: 'Ravi',
            lastNameInitial: 'K',
            kycVerified: true,
            ratingAvg: 4.6,
            ratingCount: 12,
          }
        : {
            firstName: 'Meera',
            lastNameInitial: 'K',
            kycVerified: true,
            ratingAvg: null,
            ratingCount: 0,
          },
    timeline: [{ status: 'REQUESTED', cause: 'REQUESTED', at: inDays(0) }],
    allowedActions: viewer === 'SENDER' ? ['WITHDRAW'] : ['ACCEPT', 'REJECT'],
    ...over,
  };
}

type Answer =
  | { json: unknown; status?: number }
  | ReturnType<typeof problem>
  | ((request: Request) => { json: unknown; status?: number } | ReturnType<typeof problem>);

export interface ApiMock {
  /** Answers `method path` (a path under /api/v1, `:id` matches one segment); the latest registration wins. */
  on: (method: string, path: string, answer: Answer) => void;
  /** Bodies of the calls made, by `method path` as registered. */
  calls: (method: string, path: string) => unknown[];
}

/** Session calls left to the session mocks (support/session.ts): user and staff refresh and "me". */
const SESSION_PATHS = new Set([
  '/api/v1/auth/refresh',
  '/api/v1/me',
  '/api/v1/admin/auth/refresh',
  '/api/v1/admin/me',
]);

/**
 * One router for /api/v1/* registered after `mockUserSession` or `mockStaffSession` (so it wins); refresh and
 * GET /me (user or staff) fall through to the session mock. Master data and categories are answered by default. Unknown calls answer 404.
 */
export async function mockApi(page: Page): Promise<ApiMock> {
  const table: { method: string; path: string; re: RegExp; answer: Answer }[] = [];
  const seen = new Map<string, unknown[]>();
  const on: ApiMock['on'] = (method, path, answer) => {
    const re = new RegExp(`^/api/v1${path.replace(/:[a-z]+/gi, '[^/]+')}$`);
    table.unshift({ method, path, re, answer });
  };
  on('GET', '/cities', { json: CITIES });
  on('GET', '/places', { json: PLACES });
  on('GET', '/shipment-categories', { json: CATEGORIES });
  // The booking lists on the parcel and trip pages (P4-09): none unless a test says otherwise.
  on('GET', '/bookings', { json: { items: [], nextCursor: null } });

  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (SESSION_PATHS.has(url.pathname)) {
      await route.fallback();
      return;
    }
    const hit = table.find((r) => r.method === request.method() && r.re.test(url.pathname));
    if (hit === undefined) {
      await route.fulfill(problem(404, 'NOT_FOUND'));
      return;
    }
    const key = `${hit.method} ${hit.path}`;
    const body = request.postData();
    seen.set(key, [...(seen.get(key) ?? []), body === null ? null : (JSON.parse(body) as unknown)]);
    const answer = typeof hit.answer === 'function' ? hit.answer(request) : hit.answer;
    if ('json' in answer) await route.fulfill({ status: answer.status ?? 200, json: answer.json });
    else await route.fulfill(answer);
  });
  // Signed upload URLs point here (support for tickets and vehicle documents).
  await page.route('**/e2e-upload/**', (route) => route.fulfill({ status: 200, body: '' }));
  return { on, calls: (method, path) => seen.get(`${method} ${path}`) ?? [] };
}

export const UPLOAD = { url: '/e2e-upload/object', method: 'PUT' as const, headers: {} };

/** A small JPEG-typed file for the file inputs. */
export const JPEG = {
  name: 'ticket.jpg',
  mimeType: 'image/jpeg',
  buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
};

/** The JSON body of a mocked request, typed by the caller (the client already checked it against the schema). */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body type
export const bodyOf = <T>(request: Request): T => JSON.parse(request.postData() ?? '{}') as T;
