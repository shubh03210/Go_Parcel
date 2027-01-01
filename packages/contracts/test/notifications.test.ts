// Notification registry (comms specification §3.2, §6, §14: T-NTF-02, T-NTF-06 (params part), T-NTF-07 (registry
// part), T-NTF-18, T-NTF-20 (registry part)). Runs for every template added later.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RESTRICTION_REASONS } from '../src/access.js';
import { EVENTS, FORBIDDEN_PAYLOAD_WORDS } from '../src/events.js';
import {
  DEEP_LINK_PATH,
  forbiddenParamFields,
  isNotificationTemplateCode,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TEMPLATE_CODES,
  NOTIFICATION_TEMPLATES,
  type NotificationTemplateSpec,
  RECIPIENT_LINK,
} from '../src/notifications.js';

const APP_FLOW = readFileSync(
  resolve(__dirname, '../../../docs/approved/ux/GOPARCEL_APP_FLOW.md'),
  'utf8',
);

/** Route patterns of App Flow §2.4 (first column of its table), as anchored regular expressions. */
function appFlowRoutes(): RegExp[] {
  const start = APP_FLOW.indexOf('### 2.4');
  const end = APP_FLOW.indexOf('\n### ', start + 1);
  const section = APP_FLOW.slice(start, end);
  const routes = section
    .split('\n')
    .filter((line) => line.startsWith('| `/'))
    .flatMap((line) => [...(line.split('|')[1] ?? '').matchAll(/`(\/[^`]*)`/g)].map((m) => m[1]));
  return routes.map(
    (route) =>
      new RegExp(
        `^${(route ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:[a-zA-Z]+/g, '[^/]+')}$`,
      ),
  );
}

/** One sample of params for each template: every enum value, so every deep link variant is checked. */
function samples(spec: NotificationTemplateSpec): Record<string, unknown>[] {
  const shape = spec.params.shape as Record<string, z.ZodType>;
  let out: Record<string, unknown>[] = [{}];
  for (const [field, schema] of Object.entries(shape)) {
    const values: unknown[] =
      schema instanceof z.ZodEnum
        ? schema.options
        : schema instanceof z.ZodBoolean
          ? [true, false]
          : [crypto.randomUUID()];
    out = out.flatMap((s) => values.map((v) => ({ ...s, [field]: v })));
  }
  return out;
}

const SPECS = Object.values(NOTIFICATION_TEMPLATES) as readonly NotificationTemplateSpec[];

describe('notification registry (comms spec §3.2)', () => {
  it('each entry is keyed by its own code; codes are upper snake case', () => {
    for (const [key, spec] of Object.entries(NOTIFICATION_TEMPLATES)) {
      expect(spec.code).toBe(key);
      expect(key).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(isNotificationTemplateCode(key)).toBe(true);
    }
    expect(isNotificationTemplateCode('NOPE')).toBe(false);
    expect(NOTIFICATION_TEMPLATE_CODES).toEqual(Object.keys(NOTIFICATION_TEMPLATES));
  });

  it('P2-09 codes (comms spec §12), the P3-10a ticket-review codes (network spec §13.3) the P4-06 codes (marketplace spec §16), the P5-04, P5-05, P5-07, P5-08 and P5-10 codes (money spec §18), the P6-02 recipient link and the P6-04 report messages (custody spec §17)', () => {
    expect([...NOTIFICATION_TEMPLATE_CODES].sort()).toEqual(
      [
        'ACCOUNT_REINSTATED',
        'ACCOUNT_RESTRICTED',
        'ACCOUNT_SUSPENDED',
        'KYC_REJECTED',
        'KYC_REVERIFY_REQUIRED',
        'KYC_VERIFIED',
        'TICKET_REJECTED',
        'TRIP_VERIFIED',
        'MATCH_TRIP_FOR_PARCEL',
        'MATCH_PARCEL_FOR_TRIP',
        'BOOKING_REQUESTED',
        'BOOKING_OFFERED',
        'BOOKING_ACCEPTED',
        'BOOKING_REJECTED',
        'BOOKING_EXPIRED',
        'BOOKING_CONFIRMED',
        'BOOKING_CANCELLED',
        'PARCEL_EXPIRED',
        'BOOKING_OPS_ATTENTION',
        'BOOKING_PAYMENT_EXPIRED',
        'REFUND_AUTOMATIC',
        'REFUND_SUCCEEDED',
        'REPORT_HELD',
        'REPORT_SUPERSEDED',
        'REFUND_DELAYED',
        'DUES_ADDED',
        'DUES_PAID',
        'CREDIT_LAPSED',
        'PAYOUT_ACCOUNT_CHANGED',
        'PAYMENT_DUE',
        'RECIPIENT_LINK',
        'SEAT_REVEALED',
        'TRAVELER_APPROACHING',
        'TRAVELER_ARRIVED',
        'DELIVERY_OVERDUE',
        'CASH_CONFIRMED',
        'PICKED_UP',
        'DELIVERED',
      ].sort(),
    );
  });

  it('T-NTF-02: no SMS channel anywhere (PD-59)', () => {
    expect(NOTIFICATION_CHANNELS).not.toContain('SMS');
    expect(JSON.stringify(NOTIFICATION_CHANNELS)).not.toMatch(/sms/i);
    for (const code of NOTIFICATION_TEMPLATE_CODES) expect(code).not.toMatch(/SMS/);
  });

  it('T-NTF-06: no params field carries a forbidden word, and every params schema is strict', () => {
    for (const spec of SPECS) {
      expect(forbiddenParamFields(spec), spec.code).toEqual([]);
      // Strict: a code-like field cannot be smuggled in (BR-42, PD-12).
      for (const word of FORBIDDEN_PAYLOAD_WORDS) {
        const sample = samples(spec)[0] ?? {};
        expect(spec.params.safeParse({ ...sample, [word]: '123456' }).success, spec.code).toBe(
          false,
        );
      }
    }
  });

  it('T-NTF-06: the forbidden-word check catches personal or code fields', () => {
    const probe = {
      params: z.object({
        handoverCode: z.string(),
        recipient_phone: z.string(),
        amount: z.number(),
      }),
    };
    expect(forbiddenParamFields(probe)).toEqual(['handoverCode', 'recipient_phone']);
  });

  it('WhatsApp parameters are params fields, each used once', () => {
    for (const spec of SPECS) {
      const fields = Object.keys(spec.params.shape);
      for (const p of spec.whatsappParams) expect(fields, spec.code).toContain(p);
      expect(new Set(spec.whatsappParams).size).toBe(spec.whatsappParams.length);
    }
  });

  it('T-NTF-07: every deep link is an App Flow §2.4 route (or a recipient link) and never carries a token', () => {
    const routes = appFlowRoutes();
    expect(routes.length).toBeGreaterThan(40);
    for (const spec of SPECS) {
      for (const params of samples(spec)) {
        const link = spec.deepLink(spec.params.parse(params));
        if (link === RECIPIENT_LINK) continue;
        expect(DEEP_LINK_PATH.test(link), `${spec.code} → ${link}`).toBe(true);
        expect(
          routes.some((r) => r.test(link)),
          `${spec.code} → ${link} is not an App Flow route`,
        ).toBe(true);
        expect(link).not.toMatch(/^\/r\//);
      }
    }
  });

  it('T-NTF-07 / T-NTF-23: P2 templates open /kyc/status, /account/status and /kyc (App Flow §10, OP-12)', () => {
    const link = (
      code: keyof typeof NOTIFICATION_TEMPLATES,
      params: Record<string, unknown> = {},
    ) => (NOTIFICATION_TEMPLATES[code] as NotificationTemplateSpec).deepLink(params);
    expect(link('KYC_VERIFIED')).toBe('/kyc/status');
    expect(link('KYC_REJECTED')).toBe('/kyc/status');
    expect(link('KYC_REVERIFY_REQUIRED')).toBe('/kyc');
    for (const reason of RESTRICTION_REASONS) {
      expect(link('ACCOUNT_RESTRICTED', { reason })).toBe('/account/status');
    }
    expect(link('ACCOUNT_SUSPENDED')).toBe('/account/status');
    expect(link('ACCOUNT_REINSTATED')).toBe('/account/status');
  });

  it('T-NTF-MKT-01 (registry part): match alerts open the match lists, parcel expiry the parcel, bookings the booking (App Flow §10, OP-32)', () => {
    const link = (code: keyof typeof NOTIFICATION_TEMPLATES, params: Record<string, unknown>) =>
      (NOTIFICATION_TEMPLATES[code] as NotificationTemplateSpec).deepLink(params);
    const shipmentId = crypto.randomUUID();
    const tripId = crypto.randomUUID();
    const bookingId = crypto.randomUUID();
    expect(link('MATCH_TRIP_FOR_PARCEL', { shipmentId, tripId })).toBe(
      `/parcels/${shipmentId}/matches`,
    );
    expect(link('MATCH_PARCEL_FOR_TRIP', { shipmentId, tripId })).toBe(
      `/trips/${tripId}/open-parcels`,
    );
    expect(link('PARCEL_EXPIRED', { shipmentId })).toBe(`/parcels/${shipmentId}`);
    for (const code of [
      'BOOKING_REQUESTED',
      'BOOKING_OFFERED',
      'BOOKING_ACCEPTED',
      'BOOKING_REJECTED',
      'BOOKING_EXPIRED',
      'BOOKING_CONFIRMED',
      'BOOKING_CANCELLED',
      'BOOKING_OPS_ATTENTION',
    ] as const) {
      expect(link(code, { bookingId })).toBe(`/bookings/${bookingId}`);
      // Ids only (marketplace spec §16): nothing else passes the params schema.
      expect(
        NOTIFICATION_TEMPLATES[code].params.safeParse({ bookingId, status: 'X' }).success,
      ).toBe(false);
    }
    // P5-10: the payment-due message opens the pay screen (App Flow §10 "Payment due").
    expect(link('PAYMENT_DUE', { bookingId })).toBe(`/bookings/${bookingId}/pay`);
  });

  it('the deep-link shape refuses tokens and foreign forms', () => {
    expect(DEEP_LINK_PATH.test('/kyc/status')).toBe(true);
    expect(DEEP_LINK_PATH.test(`recipient:${crypto.randomUUID()}`)).toBe(true);
    expect(DEEP_LINK_PATH.test('https://example.com/kyc')).toBe(false);
    expect(DEEP_LINK_PATH.test('recipient:abc')).toBe(false);
    expect(DEEP_LINK_PATH.test('/kyc?token=x')).toBe(false);
  });

  it('T-NTF-18: no OTP passes through comms (no OTP template code or parameter)', () => {
    for (const spec of SPECS) {
      expect(spec.code).not.toMatch(/OTP|AUTH_CODE|LOGIN/);
      for (const field of Object.keys(spec.params.shape)) expect(field).not.toMatch(/otp|code/i);
    }
  });

  it('T-NTF-20: the MVP registry has no MARKETING template (USER-002)', () => {
    expect(SPECS.filter((s) => s.category === 'MARKETING')).toEqual([]);
  });

  it('comms.notification.queued (OP-16) carries ids and the attempt only', () => {
    const schema = EVENTS['comms.notification.queued'];
    expect(schema.parse({ notificationId: crypto.randomUUID(), attempt: 1 })).toBeTruthy();
    expect(() => schema.parse({ notificationId: crypto.randomUUID(), attempt: 0 })).toThrow();
  });
});
