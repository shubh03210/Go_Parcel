// Staff review queues (P3-10; App Flow §11.1–§11.2; backoffice spec §6 … §9; Design Brief W17) on the admin host:
// /tickets, /kyc (People and Vehicles tabs) and /routes — list, detail drawer, each decision with its reason code,
// the error texts, axe and the strict CSP. T-E2E-REV-01 (staff approves a ticket, a KYC item, accepts a fallback)
// and the staff half of T-E2E-TRP-01 (staff approves the ticket → PUBLISHED). Staff session and API answers are
// mocked (support/session.ts, support/review.ts); the API side is in apps/api/test/backoffice/queues.test.ts.
import { expect, type Page, test } from '@playwright/test';
import { seriousAxe } from './support/axe';
import { collectCspErrors } from './support/csp';
import { IDS } from './support/market';
import {
  kycDetail,
  kycSummary,
  pendingTicket,
  REVIEW_IDS,
  reviewApi,
  reviewItem,
  reviewItemDetail,
  ticketReview,
  vehicleDocument,
  vehicleReview,
} from './support/review';
import { mockStaffSession, problem } from './support/session';

const ADMIN_URL = process.env['ADMIN_URL'] ?? '';
const DESKTOP = { width: 1280, height: 900 };

async function staffPage(page: Page) {
  await mockStaffSession(page);
  await page.setViewportSize(DESKTOP);
  return reviewApi(page);
}

/** Opens the decision dialog of `button`, picks `reason`, optionally types a note, and confirms. */
async function decide(
  page: Page,
  button: string,
  reason: string,
  { note, confirm = button }: { note?: string; confirm?: string } = {},
) {
  await page.getByTestId('review-drawer').getByRole('button', { name: button }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Reason').selectOption({ label: reason });
  if (note !== undefined) await dialog.getByLabel('Note (optional)').fill(note);
  await dialog.getByRole('button', { name: confirm, exact: true }).click();
}

test.describe('staff review queues', () => {
  test.skip(process.env['ADMIN_URL'] === undefined, 'no admin host in this environment');

  test('T-E2E-REV-01 / T-E2E-TRP-01 (staff half): ticket queue → open → PNR hidden until shown → approve → PUBLISHED', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await staffPage(page);
    let pending = [pendingTicket()];
    api.on('GET', '/admin/tickets', () => ({
      json: { items: pending, nextCursor: null, counts: { pending: pending.length } },
    }));
    api.on('GET', '/admin/tickets/:id', { json: ticketReview() });
    api.on('POST', '/admin/tickets/:id/approve', () => {
      pending = [];
      return { json: { proofStatus: 'VERIFIED', tripStatus: 'PUBLISHED' } };
    });

    await page.goto(`${ADMIN_URL}/tickets`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ticket review');
    await expect(page.getByTestId('queue-count')).toHaveText('1 ticket waiting');
    const row = page.getByRole('row', { name: /00000000/ });
    await expect(row).toContainText('Train · 12920');
    await expect(row).toContainText('Name matches');
    await expect(row).toContainText('Route differs');
    await expect(row).toContainText('Low confidence');
    await expect(row).toContainText('5 h');
    // The list carries no PNR and no name (backoffice spec §15).
    await expect(page.getByText('4521987634')).toHaveCount(0);
    expect(await seriousAxe(page)).toEqual([]);

    await row.getByRole('link').click();
    await expect(page).toHaveURL(`${ADMIN_URL}/tickets?id=${IDS.proof}`);
    const drawer = page.getByTestId('review-drawer');
    await expect(drawer.getByRole('heading', { level: 2 })).toHaveText('Ticket for trip 00000000');
    await expect(drawer).toContainText('ASHA VERMA');
    await expect(drawer).toContainText('71%');
    await expect(drawer).toContainText('Matches the KYC name');
    await expect(drawer.getByRole('link', { name: /Open the ticket image/ })).toHaveAttribute(
      'target',
      '_blank',
    );
    await expect(page.getByTestId('masked-PNR')).not.toContainText('4521987634');
    await drawer.getByRole('button', { name: 'Show PNR' }).click();
    await expect(page.getByTestId('masked-PNR')).toHaveText('4521987634');
    expect(await seriousAxe(page)).toEqual([]);

    await decide(page, 'Approve and publish', 'Ticket matches the trip');
    await expect(page.getByRole('status').filter({ hasText: 'Ticket approved' })).toHaveText(
      'Ticket approved. Trip status: Published.',
    );
    await expect(page).toHaveURL(`${ADMIN_URL}/tickets`);
    await expect(page.getByTestId('queue-count')).toHaveText('No tickets waiting');
    await expect(page.getByText('The queue is empty')).toBeVisible();
    expect(api.calls('POST', '/admin/tickets/:id/approve')).toEqual([
      { reason: 'TICKET_MATCHES_TRIP' },
    ]);
    expect(errors).toEqual([]);
  });

  test('tickets: reject and ask for a new ticket take a reason code and a note; publish re-check errors stay in the dialog', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await staffPage(page);
    api.on('GET', '/admin/tickets', {
      json: { items: [pendingTicket()], nextCursor: null, counts: { pending: 1 } },
    });
    api.on('GET', '/admin/tickets/:id', { json: ticketReview({ pnr: null }) });
    api.on('POST', '/admin/tickets/:id/approve', problem(422, 'TRIP_TOO_SOON'));
    api.on('POST', '/admin/tickets/:id/reject', {
      json: { proofStatus: 'REJECTED', tripStatus: 'DRAFT' },
    });
    api.on('POST', '/admin/tickets/:id/request-reupload', {
      json: { proofStatus: 'REJECTED', tripStatus: 'DRAFT' },
    });

    await page.goto(`${ADMIN_URL}/tickets?id=${IDS.proof}`);
    const drawer = page.getByTestId('review-drawer');
    await expect(drawer).toContainText('No PNR saved');

    // A reason is required.
    await drawer.getByRole('button', { name: 'Reject' }).click();
    const dialog = page.getByRole('dialog', { name: 'Reject this ticket?' });
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect(dialog.getByText('Choose a reason', { exact: true }).last()).toBeVisible();
    await dialog.getByLabel('Reason').selectOption({ label: 'Not a ticket' });
    await dialog.getByLabel('Note (optional)').fill('Screenshot of a booking page');
    expect(await seriousAxe(page)).toEqual([]);
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect(page.getByText('Ticket rejected. The trip is back in draft.')).toBeVisible();
    expect(api.calls('POST', '/admin/tickets/:id/reject')).toEqual([
      { reason: 'NOT_A_TICKET', note: 'Screenshot of a booking page' },
    ]);

    await page.goto(`${ADMIN_URL}/tickets?id=${IDS.proof}`);
    await decide(page, 'Ask for a new ticket', "Ticket can't be read");
    await expect(page.getByText('New ticket requested. The trip is back in draft.')).toBeVisible();
    expect(api.calls('POST', '/admin/tickets/:id/request-reupload')).toEqual([
      { reason: 'UNREADABLE' },
    ]);

    await page.goto(`${ADMIN_URL}/tickets?id=${IDS.proof}`);
    await decide(page, 'Approve and publish', 'Checked by eye: the reader misread the ticket');
    await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(
      'The trip starts too soon to be published. Reject or ask for a new ticket.',
    );
    expect(errors).toEqual([]);
  });

  test('T-E2E-REV-01: KYC queue → open → identity, attempts, duplicates → approve', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await staffPage(page);
    let items = [kycSummary()];
    api.on('GET', '/admin/kyc/reviews', () => ({
      json: {
        items,
        nextCursor: null,
        counts: { inReview: items.length, overdue: items.length },
      },
    }));
    api.on('GET', '/admin/kyc/reviews/:id', { json: kycDetail() });
    api.on('POST', '/admin/kyc/reviews/:id/approve', () => {
      items = [];
      return { json: { status: 'VERIFIED', retriesLeft: 2 } };
    });

    await page.goto(`${ADMIN_URL}/kyc`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('KYC review');
    await expect(page.getByRole('link', { name: 'People' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByTestId('queue-count')).toHaveText('1 person waiting');
    const row = page.getByRole('row', { name: /00000000/ });
    await expect(row).toContainText('Inconclusive result');
    await expect(row).toContainText('DigiLocker');
    await expect(row).toContainText('74%');
    await expect(row).toContainText('Overdue');
    await expect(page.getByText('Asha Verma')).toHaveCount(0);
    expect(await seriousAxe(page)).toEqual([]);

    await row.getByRole('link').click();
    const drawer = page.getByTestId('review-drawer');
    await expect(drawer).toContainText('Asha Verma');
    await expect(drawer).toContainText('AADHAAR ending 1234');
    await expect(drawer).toContainText('1 used, 2 left');
    await expect(drawer).toContainText('The provider returned no images.');
    await expect(
      drawer.getByRole('table', { name: 'Verification attempts, newest first' }),
    ).toBeVisible();
    await expect(
      drawer.getByRole('table', { name: 'Other records that share an identity signal' }),
    ).toContainText('Not approved');
    expect(await seriousAxe(page)).toEqual([]);

    await decide(page, 'Approve', 'Identity confirmed from the documents');
    await expect(page.getByText('Identity approved. The account is verified.')).toBeVisible();
    await expect(page.getByTestId('queue-count')).toHaveText('No one waiting');
    expect(api.calls('POST', '/admin/kyc/reviews/:id/approve')).toEqual([
      { reason: 'IDENTITY_CONFIRMED' },
    ]);
    expect(errors).toEqual([]);
  });

  test('KYC: unreadable name needs the identity typed in; duplicate refusal; reject and ask to verify again', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await staffPage(page);
    api.on('GET', '/admin/kyc/reviews', {
      json: {
        items: [kycSummary({ cause: 'NAME_UNREADABLE' })],
        nextCursor: null,
        counts: { inReview: 1, overdue: 0 },
      },
    });
    api.on('GET', '/admin/kyc/reviews/:id', {
      json: kycDetail({ cause: 'NAME_UNREADABLE', legalName: null, dob: null }),
    });
    api.on(
      'POST',
      '/admin/kyc/reviews/:id/approve',
      problem(409, 'STATE_CONFLICT', {
        currentStatus: 'IN_REVIEW',
        cause: 'DUPLICATE_VERIFIED_IDENTITY',
      }),
    );
    api.on('POST', '/admin/kyc/reviews/:id/reject', {
      json: { status: 'REJECTED', retriesLeft: 0 },
    });
    api.on('POST', '/admin/kyc/reviews/:id/request-resubmission', {
      json: { status: 'REJECTED', retriesLeft: 2 },
    });

    await page.goto(`${ADMIN_URL}/kyc?id=${REVIEW_IDS.kyc}`);
    const drawer = page.getByTestId('review-drawer');
    await expect(drawer).toContainText('Name unreadable');
    await drawer.getByRole('button', { name: 'Approve' }).click();
    const dialog = page.getByRole('dialog', { name: 'Approve this identity?' });
    await dialog
      .getByLabel('Reason')
      .selectOption({ label: 'Identity confirmed from the documents' });
    await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(dialog).toContainText('Enter the legal name as it appears on the document');
    await expect(dialog).toContainText('Enter the date of birth as it appears on the document');
    await dialog.getByLabel('Legal name (as on the document)').fill('Asha Verma');
    await dialog.getByLabel('Date of birth').fill('1994-05-17');
    expect(await seriousAxe(page)).toEqual([]);
    await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveText(
      'Another verified account has this identity. Reject with "Duplicate identity".',
    );
    expect(api.calls('POST', '/admin/kyc/reviews/:id/approve')).toEqual([
      { reason: 'IDENTITY_CONFIRMED', legalName: 'Asha Verma', dob: '1994-05-17' },
    ]);
    await dialog.getByRole('button', { name: 'Go back' }).click();

    await decide(page, 'Reject', 'Duplicate identity');
    await expect(page.getByText('Identity rejected. No retries left.')).toBeVisible();
    expect(api.calls('POST', '/admin/kyc/reviews/:id/reject')).toEqual([
      { reason: 'DUPLICATE_IDENTITY' },
    ]);

    await page.goto(`${ADMIN_URL}/kyc?id=${REVIEW_IDS.kyc}`);
    await decide(page, 'Ask to verify again', 'Face not clear');
    await expect(page.getByText('The person is asked to verify again.')).toBeVisible();
    expect(api.calls('POST', '/admin/kyc/reviews/:id/request-resubmission')).toEqual([
      { reason: 'FACE_UNCLEAR' },
    ]);
    expect(errors).toEqual([]);
  });

  test('KYC-005 Vehicles tab: open a licence → number hidden → approve needs the name confirmation; reject', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await staffPage(page);
    api.on('GET', '/admin/vehicle-documents', {
      json: { items: [vehicleDocument()], nextCursor: null },
    });
    api.on('GET', '/admin/vehicle-documents/:id', { json: vehicleReview() });
    api.on('POST', '/admin/vehicle-documents/:id/approve', {
      json: { documentStatus: 'VERIFIED', vehicleStatus: 'PENDING' },
    });
    api.on('POST', '/admin/vehicle-documents/:id/reject', {
      json: { documentStatus: 'REJECTED', vehicleStatus: 'REJECTED' },
    });

    await page.goto(`${ADMIN_URL}/kyc`);
    await page.getByRole('link', { name: 'Vehicles' }).click();
    await expect(page).toHaveURL(`${ADMIN_URL}/kyc?tab=vehicles`);
    await expect(page.getByRole('link', { name: 'Vehicles' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const row = page.getByRole('row', { name: /Driving licence/ });
    await expect(row).toContainText('00000000');
    expect(await seriousAxe(page)).toEqual([]);

    await row.getByRole('link').click();
    await expect(page).toHaveURL(`${ADMIN_URL}/kyc?tab=vehicles&id=${IDS.document}`);
    const drawer = page.getByTestId('review-drawer');
    await expect(drawer.getByRole('heading', { level: 2 })).toHaveText(
      'Driving licence for vehicle MP09AB1234',
    );
    await expect(drawer).toContainText('Differs from the KYC name');
    await expect(drawer).toContainText('Maruti Swift');
    await expect(page.getByTestId('masked-Document number')).not.toContainText('MP0920190012345');
    expect(await seriousAxe(page)).toEqual([]);

    await drawer.getByRole('button', { name: 'Approve' }).click();
    const dialog = page.getByRole('dialog', { name: 'Approve this document?' });
    await dialog.getByLabel('Reason').selectOption({ label: 'Name checked by eye against KYC' });
    await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(dialog).toContainText("The name doesn't match KYC: confirm you checked it");
    await dialog.getByLabel(/I checked the name on the licence/).check();
    await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(
      page.getByText('Document approved. Vehicle status: Waiting for review.'),
    ).toBeVisible();
    expect(api.calls('POST', '/admin/vehicle-documents/:id/approve')).toEqual([
      { reason: 'NAME_CONFIRMED_BY_EYE', nameMatchConfirmed: true },
    ]);
    await expect(page).toHaveURL(`${ADMIN_URL}/kyc?tab=vehicles`);

    await page.goto(`${ADMIN_URL}/kyc?tab=vehicles&id=${IDS.document}`);
    await decide(page, 'Reject', 'Document has expired');
    await expect(page.getByText('Document rejected. Vehicle status: Rejected.')).toBeVisible();
    expect(api.calls('POST', '/admin/vehicle-documents/:id/reject')).toEqual([
      { reason: 'EXPIRED' },
    ]);
    expect(errors).toEqual([]);
  });

  test('T-E2E-REV-01: route distance → open → set one segment (item stays open) → accept fallback', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await staffPage(page);
    let item = reviewItem();
    api.on('GET', '/admin/review-items', () => ({
      json: {
        items: item.status === 'CLOSED' ? [] : [item],
        nextCursor: null,
        counts: { open: item.status === 'CLOSED' ? 0 : 1, overdue: 0 },
      },
    }));
    api.on('GET', '/admin/review-items/:id', () => ({ json: reviewItemDetail(item) }));
    api.on('POST', '/admin/review-items/:id/start', () => {
      item = { ...item, status: 'IN_PROGRESS' };
      return { json: { status: 'IN_PROGRESS' } };
    });
    api.on('POST', '/admin/review-items/:id/route-distance/override', () => {
      const facts = item.facts;
      if (facts !== null) {
        item = {
          ...item,
          facts: { ...facts, fallbackSegments: facts.fallbackSegments.slice(1) },
        };
      }
      return {
        json: { status: 'IN_PROGRESS', remainingFallbackSegments: [{ fromSeq: 1, toSeq: 2 }] },
      };
    });
    api.on('POST', '/admin/review-items/:id/route-distance/accept-fallback', () => {
      item = { ...item, status: 'CLOSED' };
      return { json: { status: 'CLOSED' } };
    });

    await page.goto(`${ADMIN_URL}/routes`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Route distance review');
    await expect(page.getByTestId('queue-count')).toHaveText('1 trip waiting · 0 overdue');
    const row = page.getByRole('row', { name: /00000000/ });
    await expect(row).toContainText('Bus · Published');
    await expect(row).toContainText('2 of 3 stops');
    await expect(row).toContainText('Due in 3 h');
    expect(await seriousAxe(page)).toEqual([]);

    await row.getByRole('link').click();
    const drawer = page.getByTestId('review-drawer');
    await expect(drawer.getByRole('heading', { level: 2 })).toHaveText(
      'Route distance for trip 00000000',
    );
    await expect(drawer).toContainText('Stop 1 → stop 2');
    await expect(drawer).toContainText('Straight-line distance used: 34 km');
    await expect(
      drawer.getByRole('table', { name: 'Stops in order with the distance from the first stop' }),
    ).toContainText('186 km');
    expect(await seriousAxe(page)).toEqual([]);

    await drawer.getByRole('button', { name: 'Take this item' }).click();
    await expect(page.getByText('You are reviewing this item.')).toBeVisible();
    await expect(drawer).toContainText('Being reviewed');

    await page.getByTestId('override-0').click();
    const dialog = page.getByRole('dialog', { name: 'Set the distance from stop 1 to stop 2' });
    await dialog.getByLabel('Reason').selectOption({ label: 'Road distance checked on a map' });
    await dialog.getByLabel('Distance in km').fill('9000');
    await dialog.getByRole('button', { name: 'Set distance', exact: true }).click();
    await expect(dialog).toContainText('Enter a distance between 1 m and 5,000 km');
    await dialog.getByLabel('Distance in km').fill('38.5');
    expect(await seriousAxe(page)).toEqual([]);
    await dialog.getByRole('button', { name: 'Set distance', exact: true }).click();
    await expect(page.getByText('Distance saved. 1 fallback segment is left.')).toBeVisible();
    expect(api.calls('POST', '/admin/review-items/:id/route-distance/override')).toEqual([
      { fromSeq: 0, toSeq: 1, distanceM: 38_500, reason: 'ROAD_DISTANCE_CHECKED' },
    ]);
    await expect(drawer).not.toContainText('Stop 1 → stop 2');
    await expect(drawer).toContainText('Stop 2 → stop 3');

    await decide(page, 'Accept fallback', 'Straight-line distance is close enough');
    await expect(page.getByText('Fallback accepted. The item is closed.')).toBeVisible();
    await expect(page).toHaveURL(`${ADMIN_URL}/routes`);
    await expect(page.getByTestId('queue-count')).toHaveText('No trips waiting · 0 overdue');
    expect(api.calls('POST', '/admin/review-items/:id/route-distance/accept-fallback')).toEqual([
      { reason: 'FALLBACK_ACCEPTABLE' },
    ]);
    expect(errors).toEqual([]);
  });

  test('route distance: a moot item is closed with a reason; a changed item refreshes', async ({
    page,
  }) => {
    const errors = collectCspErrors(page);
    const api = await staffPage(page);
    const item = reviewItem({
      overdue: true,
      slaDueAt: new Date(Date.now() - 3_600_000).toISOString(),
    });
    const cancelled = {
      ...item,
      facts: item.facts && { ...item.facts, tripStatus: 'CANCELLED' as const },
    };
    api.on('GET', '/admin/review-items', {
      json: { items: [cancelled], nextCursor: null, counts: { open: 1, overdue: 1 } },
    });
    api.on('GET', '/admin/review-items/:id', { json: reviewItemDetail(cancelled) });
    api.on(
      'POST',
      '/admin/review-items/:id/route-distance/accept-fallback',
      problem(409, 'STATE_CONFLICT', { currentStatus: 'CANCELLED' }),
    );
    api.on('POST', '/admin/review-items/:id/close', { json: { status: 'CLOSED' } });

    await page.goto(`${ADMIN_URL}/routes?id=${REVIEW_IDS.item}`);
    const drawer = page.getByTestId('review-drawer');
    await expect(drawer).toContainText('Cancelled');
    await expect(drawer).toContainText('Overdue');

    await decide(page, 'Accept fallback', 'Straight-line distance is close enough');
    await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(
      'This item has already changed. Close this and open the item again to see where it stands.',
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Go back' }).click();

    await decide(page, 'Close item', 'The trip no longer needs a decision');
    await expect(page.getByText('The item is closed.')).toBeVisible();
    expect(api.calls('POST', '/admin/review-items/:id/close')).toEqual([
      { reason: 'TRIP_NO_LONGER_ACTIVE' },
    ]);
    expect(errors).toEqual([]);
  });

  test('a role without the queue command sees the refusal, not data', async ({ page }) => {
    const errors = collectCspErrors(page);
    const api = await staffPage(page);
    api.on('GET', '/admin/tickets', problem(403, 'FORBIDDEN'));
    await page.goto(`${ADMIN_URL}/tickets`);
    await expect(page.getByText("You can't do this")).toHaveAttribute('role', 'alert');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
