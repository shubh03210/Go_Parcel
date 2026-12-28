// API answers for the staff review queues (P3-10; backoffice spec §6 … §11), given by Playwright instead of the API
// like support/market.ts: the console suites then run without staff accounts (created only by the interactive seed
// with TOTP), KYC records in review or uploaded files. The API side is tested in apps/api/test/backoffice.
import type { components } from '@goparcel/api-client';
import type { Page } from '@playwright/test';
import { IDS, inDays, mockApi, type ApiMock } from './market';

type S = components['schemas'];

export const REVIEW_IDS = {
  kyc: '00000000-0000-4000-8000-0000000a1001',
  kycUser: '00000000-0000-4000-8000-0000000a1002',
  kycOther: '00000000-0000-4000-8000-0000000a1003',
  attempt: '00000000-0000-4000-8000-0000000a1004',
  owner: '00000000-0000-4000-8000-0000000a1005',
  item: '00000000-0000-4000-8000-0000000a1006',
  staff: '00000000-0000-4000-8000-00000000e2e2',
} as const;

const HOUR = 3_600_000;
const ago = (hours: number): string => new Date(Date.now() - hours * HOUR).toISOString();

export function pendingTicket(over: Partial<S['PendingTicket']> = {}): S['PendingTicket'] {
  return {
    proofId: IDS.proof,
    tripId: IDS.trip,
    mode: 'TRAIN',
    tripStatus: 'PENDING_VERIFICATION',
    trainNumber: '12920',
    travelDate: inDays(3).slice(0, 10),
    originPlaceId: IDS.indoreJn,
    destinationPlaceId: IDS.bhopalJn,
    ocrStatus: 'DONE',
    hints: {
      nameMatch: 'MATCH',
      dateMatch: true,
      numberMatch: true,
      routeMatch: false,
      confident: false,
    },
    submittedAt: ago(5),
    ageSeconds: 5 * 3600,
    ...over,
  };
}

export function ticketReview(over: Partial<S['TicketReview']> = {}): S['TicketReview'] {
  const facts: Partial<S['PendingTicket']> = pendingTicket();
  delete facts.ageSeconds;
  return {
    ...(facts as Omit<S['PendingTicket'], 'ageSeconds'>),
    travelerId: REVIEW_IDS.owner,
    ocr: {
      confidence: 0.71,
      name: 'ASHA VERMA',
      date: '31-12-2026',
      number: '12920',
      origin: 'INDB',
      destination: 'BPL',
    },
    downloadUrl: '/e2e-files/ticket.jpg',
    pnr: '4521987634',
    ...over,
  };
}

export function kycSummary(over: Partial<S['KycReviewSummary']> = {}): S['KycReviewSummary'] {
  return {
    kycRecordId: REVIEW_IDS.kyc,
    userId: REVIEW_IDS.kycUser,
    cause: 'INCONCLUSIVE',
    method: 'DIGILOCKER',
    faceScoreBp: 7400,
    docType: 'AADHAAR',
    docLast4: '1234',
    duplicateMatches: 1,
    inReviewSince: ago(26),
    slaDueAt: ago(2),
    overdue: true,
    ...over,
  };
}

export function kycDetail(over: Partial<S['KycReviewDetail']> = {}): S['KycReviewDetail'] {
  return {
    ...kycSummary(),
    status: 'IN_REVIEW',
    legalName: 'Asha Verma',
    dob: '1994-05-17',
    provider: 'stub',
    retriesUsed: 1,
    retriesLeft: 2,
    attempts: [
      {
        attemptId: REVIEW_IDS.attempt,
        status: 'INCONCLUSIVE',
        faceScoreBp: 7400,
        failureReason: null,
        createdAt: ago(26),
        completedAt: ago(26),
      },
    ],
    duplicates: [
      {
        kycRecordId: REVIEW_IDS.kycOther,
        signalType: 'DOCUMENT',
        status: 'REJECTED',
        docLast4: '1234',
        createdAt: ago(24 * 40),
      },
    ],
    documentImages: [],
    ...over,
  };
}

export function vehicleDocument(
  over: Partial<S['PendingVehicleDocument']> = {},
): S['PendingVehicleDocument'] {
  return {
    documentId: IDS.document,
    vehicleId: IDS.vehicle,
    ownerId: REVIEW_IDS.owner,
    kind: 'DRIVING_LICENCE',
    submittedAt: ago(3),
    ...over,
  };
}

export function vehicleReview(
  over: Partial<S['VehicleDocumentReview']> = {},
): S['VehicleDocumentReview'] {
  return {
    ...vehicleDocument(),
    status: 'PENDING',
    expiresOn: '2031-04-30',
    vehicleStatus: 'PENDING',
    makeModel: 'Maruti Swift',
    colour: 'White',
    registration: 'MP09AB1234',
    number: 'MP0920190012345',
    nameOnDocument: 'ASHA V',
    nameComparison: 'MISMATCH',
    downloadUrl: '/e2e-files/licence.jpg',
    ...over,
  };
}

const FACTS: S['RouteReviewFacts'] = {
  tripId: IDS.trip,
  mode: 'BUS',
  tripStatus: 'PUBLISHED',
  distanceReview: true,
  originCityId: IDS.indore,
  destinationCityId: IDS.bhopal,
  stopCount: 3,
  firstDepartureAt: inDays(2),
  fallbackSegments: [
    {
      fromSeq: 0,
      toSeq: 1,
      fromPlaceId: IDS.indoreStand,
      toPlaceId: IDS.dewas,
      distanceM: 34_000,
    },
    {
      fromSeq: 1,
      toSeq: 2,
      fromPlaceId: IDS.dewas,
      toPlaceId: IDS.bhopalStand,
      distanceM: 152_000,
    },
  ],
};

export function reviewItem(over: Partial<S['ReviewItemSummary']> = {}): S['ReviewItemSummary'] {
  return {
    id: REVIEW_IDS.item,
    type: 'ROUTE_DISTANCE_FALLBACK',
    status: 'OPEN',
    tripId: IDS.trip,
    slaDueAt: new Date(Date.now() + 4 * HOUR).toISOString(),
    overdue: false,
    createdAt: ago(1),
    facts: FACTS,
    ...over,
  };
}

export function reviewItemDetail(
  item: S['ReviewItemSummary'] = reviewItem(),
): S['ReviewItemDetail'] {
  return {
    item: { ...item, decision: null, decidedByStaffId: null, decidedAt: null },
    stateEvents: [
      {
        fromStatus: null,
        toStatus: 'OPEN',
        cause: 'DISTANCE_FALLBACK',
        actorType: 'SYSTEM',
        actorId: null,
        createdAt: item.createdAt,
      },
    ],
    stops: [
      {
        seq: 0,
        placeId: IDS.indoreStand,
        cityId: IDS.indore,
        cumDistanceM: 0,
        distanceSource: null,
      },
      {
        seq: 1,
        placeId: IDS.dewas,
        cityId: IDS.indore,
        cumDistanceM: 34_000,
        distanceSource: 'CITY_PAIR_FALLBACK',
      },
      {
        seq: 2,
        placeId: IDS.bhopalStand,
        cityId: IDS.bhopal,
        cumDistanceM: 186_000,
        distanceSource: 'CITY_PAIR_FALLBACK',
      },
    ],
  };
}

/**
 * The /api/v1/* router of support/market.ts with every review queue empty by default (the dashboard tiles read
 * them); the staff session calls fall through to `mockStaffSession`. Image links point at /e2e-files/.
 */
export async function reviewApi(page: Page): Promise<ApiMock> {
  const api = await mockApi(page);
  api.on('GET', '/admin/tickets', {
    json: { items: [], nextCursor: null, counts: { pending: 0 } },
  });
  api.on('GET', '/admin/kyc/reviews', {
    json: { items: [], nextCursor: null, counts: { inReview: 0, overdue: 0 } },
  });
  api.on('GET', '/admin/vehicle-documents', { json: { items: [], nextCursor: null } });
  api.on('GET', '/admin/review-items', {
    json: { items: [], nextCursor: null, counts: { open: 0, overdue: 0 } },
  });
  await page.route('**/e2e-files/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/jpeg', body: '' }),
  );
  return api;
}
