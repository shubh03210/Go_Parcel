// API answers for the handover, recipient and delivery-monitor screens (P6-09), like support/market.ts: the suites
// then run the same on a local stack and on staging, without real codes, WhatsApp or the object store. The API side of
// every call is tested in apps/api/test/custody.
import type { components } from '@goparcel/api-client';
import { IDS, inDays } from './market';

type S = components['schemas'];
export type DeliveryView = S['DeliveryView'];
export type DeliveryStage = DeliveryView['stages'][number];
export type RecipientView = S['RecipientView'];
export type MonitorRow = S['DeliveryMonitorRow'];

export const HANDOVER_IDS = {
  delivery: '00000000-0000-4000-8000-000000540001',
  delivery2: '00000000-0000-4000-8000-000000540002',
  evidence: '00000000-0000-4000-8000-000000550001',
  evidence2: '00000000-0000-4000-8000-000000550002',
  otp: '00000000-0000-4000-8000-000000560001',
  report: '00000000-0000-4000-8000-000000570001',
  sender: '00000000-0000-4000-8000-000000580001',
} as const;

/** A recipient link token (the only value ever allowed in a URL, custody spec §10.1). */
export const RECIPIENT_TOKEN = 'e2eRecipientToken_0123456789abcdefghijklmn';

export function stage(over: Partial<DeliveryStage> = {}): DeliveryStage {
  return {
    stage: 'PICKUP',
    round: 1,
    stopId: IDS.pickupStop,
    stopName: 'Indore Jn',
    stopTime: inDays(0, 30),
    windowStartsAt: inDays(0, -60),
    syncDueAt: inDays(0, 120),
    revealAt: inDays(0, -90),
    revealed: true,
    approach30At: null,
    arrivedAt: null,
    verifiedAt: null,
    claimedAt: null,
    locked: false,
    attemptsLeft: 5,
    regenerationsLeft: 2,
    reportPending: false,
    ...over,
  };
}

export function deliveryView(over: Partial<DeliveryView> = {}): DeliveryView {
  return {
    deliveryId: HANDOVER_IDS.delivery,
    bookingId: IDS.booking,
    shortCode: 'GP-7K3Q',
    role: 'TRAVELER',
    status: 'PENDING_PICKUP',
    paymentMethod: 'ONLINE',
    tripId: IDS.trip,
    tripMode: 'TRAIN',
    expectedArrivalAt: inDays(0, 300),
    terminalAt: null,
    sender: { firstName: 'Ravi' },
    traveler: { firstName: 'Meena' },
    stages: [
      stage(),
      stage({
        stage: 'DELIVERY',
        stopId: IDS.deliveryStop,
        stopName: 'Bhopal Jn',
        stopTime: inDays(0, 300),
        windowStartsAt: inDays(0, 240),
        syncDueAt: inDays(0, 420),
        revealAt: inDays(0, 180),
        revealed: false,
      }),
    ],
    pendingReports: [],
    cashConfirmation: null,
    evidence: [],
    clientConfig: { photoMaxKb: 800, uploadRetryMinutes: 10 },
    ...over,
  };
}

export const CODE_DISPLAY = (code = '482913', over: Partial<S['HandoverCodeDisplay']> = {}) => ({
  code,
  stage: 'PICKUP' as const,
  attemptsLeft: 5,
  locked: false,
  ...over,
});

export function handoverResult(stageName: DeliveryStage['stage'], status: DeliveryView['status']) {
  return {
    bookingId: IDS.booking,
    deliveryId: HANDOVER_IDS.delivery,
    stage: stageName,
    verifiedAt: inDays(0),
    status,
  };
}

export function recipientReady(
  over: Partial<NonNullable<RecipientView['delivery']>> = {},
): RecipientView {
  return {
    state: 'READY',
    sender: { firstName: 'Ravi' },
    delivery: {
      status: 'IN_TRANSIT',
      stage: {
        revealed: true,
        expectedArrivalAt: inDays(0, 60),
        stopName: 'Bhopal Jn',
        stopTime: inDays(0, 60),
      },
      seat: { coach: 'B2', seat: '34', seatPosition: 'Lower' },
      deliveredAt: null,
      lostClaimFrom: inDays(2),
      ...over,
    },
  };
}

export function monitorRow(over: Partial<MonitorRow> = {}): MonitorRow {
  return {
    deliveryId: HANDOVER_IDS.delivery,
    bookingId: IDS.booking,
    shortCode: 'GP-7K3Q',
    bookingStatus: 'CONFIRMED',
    paymentMethod: 'COD',
    tripId: IDS.trip,
    tripMode: 'TRAIN',
    status: 'IN_TRANSIT',
    exceptionCause: null,
    expectedArrivalAt: inDays(0, -30),
    overdueAlertedAt: null,
    terminalAt: null,
    flags: ['SYNC_OVERDUE', 'CLAIMED'],
    stages: [],
    pendingReports: [],
    openReviewItems: [],
    supportCases: { open: 1, total: 1 },
    ...over,
  };
}

export function monitorDetail(row: MonitorRow = monitorRow()): S['DeliveryMonitorDetail'] {
  return {
    delivery: row,
    rounds: [
      {
        stage: 'PICKUP',
        round: 1,
        windowStartsAt: inDays(0, -300),
        seatRevealAt: inDays(0, -400),
        seatRevealedAt: inDays(0, -400),
        syncDueAt: inDays(0, -120),
        syncAlertedAt: null,
        approach30At: null,
        arrivedAt: null,
        verifiedAt: inDays(0, -280),
        verifiedBySide: 'TRAVELER',
        claimedAt: null,
        attempts: 1,
        lockedAt: null,
        regeneratedCount: 0,
        reportPendingAt: null,
      },
    ],
    claims: [
      {
        id: HANDOVER_IDS.report,
        stage: 'DELIVERY',
        round: 1,
        party: 'TRAVELER',
        claimedAt: inDays(0, -40),
        receivedAt: inDays(0, -35),
      },
    ],
    stateEvents: [
      {
        at: inDays(0, -280),
        fromStatus: 'PENDING_PICKUP',
        toStatus: 'IN_TRANSIT',
        cause: 'PICKUP_VERIFIED',
        actorType: 'USER',
      },
    ],
    custodyEvents: [],
    evidence: [
      {
        id: HANDOVER_IDS.evidence,
        stage: 'PICKUP',
        status: 'STORED',
        uploadedByActorType: 'USER',
        capturedAt: inDays(0, -279),
        uploadedAt: inDays(0, -278),
        dueAt: null,
        flaggedAt: null,
        sizeBytes: 120_000,
        legalHold: false,
      },
    ],
    reports: [],
    pendingReports: [],
    reviewItems: [],
    supportCases: [],
  };
}
