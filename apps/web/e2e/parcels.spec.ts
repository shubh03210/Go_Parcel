// Parcel screens (P3-09; App Flow §5.1, §5.3; SHIP-001 … SHIP-005; PRICE-003; shipments spec §4, §10): the form with
// autosave and the estimate, the declaration and publish (T-E2E-SHP-01), duplicate (T-E2E-SHP-02), the list and
// detail with withdraw and cancel. API answers are mocked (support/market.ts); the API side is tested in
// apps/api/test/shipments.
import { expect, type Page, test } from '@playwright/test';
import { seriousAxe } from './support/axe';
import {
  applyDraft,
  bodyOf,
  IDS,
  inDays,
  matchList,
  mockApi,
  type ApiMock,
  type Shipment,
  shipment,
} from './support/market';
import { mockUserSession, problem } from './support/session';

/** A stateful shipment API: create, PATCH, GET, the estimate. */
async function shipmentApi(
  page: Page,
  start?: Shipment,
): Promise<{ api: ApiMock; current: () => Shipment }> {
  const api = await mockApi(page);
  let saved = start ?? shipment();
  api.on('POST', '/shipments', (req) => {
    saved = applyDraft(shipment(), bodyOf(req));
    return { status: 201, json: saved };
  });
  api.on('PATCH', '/shipments/:id', (req) => {
    saved = applyDraft(saved, bodyOf(req));
    return { json: saved };
  });
  api.on('GET', '/shipments/:id', () => ({ json: saved }));
  api.on('GET', '/shipments/:id/estimate', {
    json: { available: true, band: 'B2', distanceM: 190_000, estimatePaise: 18_900 },
  });
  return { api, current: () => saved };
}

const ist = (iso: string): string =>
  new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 16);

const READY = (): Shipment =>
  shipment({
    originCityId: IDS.indore,
    destinationCityId: IDS.bhopal,
    sizeClass: 'S',
    weightG: 1500,
    categoryId: IDS.books,
    description: 'Two books',
    declaredValuePaise: 80_000,
    windowStart: inDays(2),
    windowEnd: inDays(3),
    recipient: { isSender: true, name: null, phone: null, consent: true },
    paymentMethod: 'ONLINE',
  });

test.describe('parcel screens', () => {
  test.beforeEach(async ({ page }) => {
    await mockUserSession(page);
  });

  test('T-E2E-SHP-01: create → autosaved draft → estimate → declaration → sign & publish → OPEN', async ({
    page,
  }) => {
    const { api, current } = await shipmentApi(page);
    await page.goto('/parcels/new');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Send a parcel');
    await expect(page.getByTestId('estimate')).toHaveText(
      'Choose the cities and size to see an estimate',
    );

    await page.getByLabel('From city').selectOption({ label: 'Indore' });
    await expect(page).toHaveURL(new RegExp(`/parcels/${IDS.shipment}/edit$`));
    await expect(page.getByTestId('save-state')).toHaveText('Draft saved');
    await page.getByLabel('To city').selectOption({ label: 'Bhopal' });
    await page.getByRole('radio', { name: /Small/ }).check();
    await expect(page.getByTestId('estimate')).toContainText('Estimated ₹189');
    await page.getByLabel('Weight (kg)').fill('1.5');
    await page
      .getByLabel('Contents', { exact: true })
      .selectOption({ label: 'Books and documents' });
    await page.getByLabel('Describe the contents').fill('Two books');
    await page.getByLabel('Declared value (₹)').fill('800');
    await page.getByLabel('Earliest delivery').fill(ist(inDays(2)));
    await page.getByLabel('Latest delivery').fill(ist(inDays(3)));
    // "Send to myself" hides the recipient's name and number (SHIP-001).
    await expect(page.getByTestId('recipient-fields')).toBeVisible();
    await page.getByLabel('Send to myself').check();
    await expect(page.getByTestId('recipient-fields')).toHaveCount(0);
    await page.getByRole('radio', { name: /Pay online/ }).check();
    expect(await seriousAxe(page)).toEqual([]);

    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(new RegExp(`/parcels/${IDS.shipment}/declaration$`));
    // One create on the first change; later changes PATCH the same draft.
    expect(api.calls('POST', '/shipments')).toHaveLength(1);
    expect(api.calls('POST', '/shipments')[0]).toMatchObject({ originCityId: IDS.indore });
    expect(api.calls('PATCH', '/shipments/:id').length).toBeGreaterThan(0);
    expect(current()).toMatchObject({
      destinationCityId: IDS.bhopal,
      sizeClass: 'S',
      weightG: 1500,
      categoryId: IDS.books,
      description: 'Two books',
      declaredValuePaise: 80_000,
      recipient: { isSender: true },
      paymentMethod: 'ONLINE',
    });

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Declaration');
    await expect(page.getByTestId('prohibited')).toContainText('Jewellery');
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Sign & publish' }).click();
    await expect(page.getByText('Confirm the declaration to publish')).toBeVisible();
    await expect(page.getByLabel('I confirm this declaration')).toBeFocused();
    await page.getByLabel('I confirm this declaration').check();
    await page.getByLabel('Your full name').fill('Asha Verma');

    // SERVICE_PAUSED keeps the draft and says why (App Flow §5.1).
    api.on(
      'POST',
      '/shipments/:id/publish',
      problem(503, 'SERVICE_PAUSED', { switchKey: 'SWITCH-NEW-BOOKINGS' }),
    );
    await page.getByRole('button', { name: 'Sign & publish' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Sign & publish' }).click();
    await expect(page.getByText('New bookings are paused')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/parcels/${IDS.shipment}/declaration$`));

    api.on('GET', '/shipments/:id/matches', { json: matchList([]) });
    api.on('POST', '/shipments/:id/publish', () => {
      const open = {
        ...current(),
        status: 'OPEN' as const,
        published: true,
        publishedAt: inDays(0),
        expiresAt: inDays(3),
      };
      api.on('GET', '/shipments/:id', { json: open });
      return { json: open };
    });
    await page.getByRole('button', { name: 'Sign & publish' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Sign & publish' }).click();
    // App Flow §5.1: Sign & publish → /parcels/:id/matches (P4-09).
    await expect(page).toHaveURL(new RegExp(`/parcels/${IDS.shipment}/matches\\?published=1$`));
    expect(api.calls('POST', '/shipments/:id/publish').at(-1)).toMatchObject({
      declaration: { accepted: true, typedName: 'Asha Verma' },
    });
    await expect(page.getByText('Your parcel is published.', { exact: false })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Matching trips');
  });

  test('form validation: Continue focuses the first invalid field; same city is refused', async ({
    page,
  }) => {
    await shipmentApi(page);
    await page.goto('/parcels/new');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Check the highlighted details')).toBeVisible();
    await expect(page.getByLabel('From city')).toBeFocused();
    await expect(page.getByText('Choose the city you send from')).toBeVisible();
    await page.getByLabel('From city').selectOption({ label: 'Indore' });
    await page.getByLabel('To city').selectOption({ label: 'Indore' });
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(
      page.getByText('Choose a different city from the one you send from'),
    ).toBeVisible();
    await expect(page.getByTestId('estimate')).toHaveText(
      'Choose the cities and size to see an estimate',
    );
  });

  test('publish needing KYC goes to /kyc and resumes the publish (App Flow §3.3)', async ({
    page,
  }) => {
    const { api } = await shipmentApi(page, READY());
    api.on(
      'POST',
      '/shipments/:id/publish',
      problem(403, 'KYC_REQUIRED', { kycStatus: 'NOT_STARTED' }),
    );
    await page.goto(`/parcels/${IDS.shipment}/declaration`);
    await page.getByLabel('I confirm this declaration').check();
    await page.getByLabel('Your full name').fill('Asha Verma');
    await page.getByRole('button', { name: 'Sign & publish' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Sign & publish' }).click();
    await expect(page).toHaveURL(
      `/kyc?returnTo=${encodeURIComponent(`/parcels/${IDS.shipment}/declaration`)}&resume=PUBLISH_PARCEL&entityId=${IDS.shipment}`,
    );
  });

  test('T-E2E-SHP-02: duplicate an expired parcel → a new draft with the same details and no window', async ({
    page,
  }) => {
    const expired = {
      ...READY(),
      status: 'EXPIRED' as const,
      published: true,
      publishedAt: inDays(-5),
      expiresAt: inDays(-1),
    };
    const { api } = await shipmentApi(page, expired);
    await page.goto(`/parcels/${IDS.shipment}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Parcel');
    await expect(page.getByRole('button', { name: 'Withdraw parcel' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Duplicate' }).click();
    await expect(page).toHaveURL(new RegExp(`/parcels/new\\?from=${IDS.shipment}$`));
    await expect(page.getByLabel('From city')).toHaveValue(IDS.indore);
    await expect(page.getByLabel('Describe the contents')).toHaveValue('Two books');
    await expect(page.getByLabel('Earliest delivery')).toHaveValue('');
    await expect(page.getByTestId('save-state')).toHaveText('Draft saved');
    const [created] = api.calls('POST', '/shipments') as Record<string, unknown>[];
    expect(created).toMatchObject({
      originCityId: IDS.indore,
      destinationCityId: IDS.bhopal,
      sizeClass: 'S',
      description: 'Two books',
      paymentMethod: 'ONLINE',
    });
    // The copy has no delivery window: it is not sent, or sent empty.
    expect(created?.['windowStart'] ?? null).toBeNull();
    expect(created?.['windowEnd'] ?? null).toBeNull();
  });

  test('/parcels/:id: an OPEN parcel withdraws back to the edit form; cancel goes to /parcels', async ({
    page,
  }) => {
    const open = {
      ...READY(),
      status: 'OPEN' as const,
      published: true,
      publishedAt: inDays(0),
      expiresAt: inDays(3),
    };
    const { api } = await shipmentApi(page, open);
    api.on('POST', '/shipments/:id/withdraw', () => {
      api.on('GET', '/shipments/:id', { json: { ...open, status: 'DRAFT', published: false } });
      return { json: { status: 'DRAFT' } };
    });
    await page.goto(`/parcels/${IDS.shipment}`);
    await expect(page.locator('main')).toContainText('Indore → Bhopal');
    await expect(page.locator('main')).toContainText('You (send to myself)');
    expect(await seriousAxe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Withdraw parcel' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Withdraw' }).click();
    await expect(page).toHaveURL(new RegExp(`/parcels/${IDS.shipment}/edit$`));
    await expect(page.getByLabel('Describe the contents')).toHaveValue('Two books');

    api.on('GET', '/shipments/:id', { json: open });
    api.on('POST', '/shipments/:id/cancel', { json: { status: 'CANCELLED' } });
    api.on('GET', '/shipments', { json: { items: [], nextCursor: null } });
    await page.goto(`/parcels/${IDS.shipment}`);
    await page.getByRole('button', { name: 'Cancel parcel' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel parcel' }).click();
    await expect(page).toHaveURL(/\/parcels$/);
    expect(api.calls('POST', '/shipments/:id/cancel')).toHaveLength(1);
  });

  test('/parcels lists my parcels with filters; the empty state offers Send a parcel', async ({
    page,
  }) => {
    const api = await mockApi(page);
    api.on('GET', '/shipments', { json: { items: [], nextCursor: null } });
    await page.goto('/parcels');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My parcels');
    await expect(page.getByText('No parcels yet')).toBeVisible();
    expect(await seriousAxe(page)).toEqual([]);

    api.on('GET', '/shipments', (req) => {
      const status = new URL(req.url()).searchParams.get('status');
      const items = [
        { ...READY(), status: 'OPEN' as const, published: true },
        { ...shipment(), id: '00000000-0000-4000-8000-0000000e0002' },
      ].filter((s) => status === null || s.status === status);
      return { json: { items, nextCursor: null } };
    });
    await page.reload();
    const open = page.getByRole('link', { name: /Indore → Bhopal/ });
    await expect(open).toContainText('Open');
    await expect(open).toHaveAttribute('href', `/parcels/${IDS.shipment}`);
    await expect(page.getByRole('link', { name: /Route not set/ })).toBeVisible();
    await page
      .getByRole('group', { name: 'Show parcels' })
      .getByRole('button', { name: 'Drafts' })
      .click();
    await expect(page.getByRole('link', { name: /Indore → Bhopal/ })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /Route not set/ })).toBeVisible();
  });
});
