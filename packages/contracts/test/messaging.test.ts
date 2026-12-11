import { describe, expect, it } from 'vitest';
import {
  AUTH_TEMPLATE_NAMES,
  EVENTS,
  LANGUAGES,
  MESSAGE_FAILURES,
  MESSAGE_STATUSES,
  MESSAGING_BREAKER,
  MESSAGING_CHANNEL_HEALTH,
  MESSAGING_INCIDENT_CAUSES,
  OTP_BUDGETS,
  parseAlphaAllowList,
} from '../src/index.js';

const HOUR = 3600;
const DAY = 24 * HOUR;

describe('messaging contracts (platform spec §14.13)', () => {
  it('OTP budgets (OP-11): IP 60/h, device 10/h, prefix 200/day, global 3000/day pilot and 300/day alpha', () => {
    expect(OTP_BUDGETS.ip).toEqual({ capacity: 60, refillPerSecond: 60 / HOUR });
    expect(OTP_BUDGETS.device).toEqual({ capacity: 10, refillPerSecond: 10 / HOUR });
    expect(OTP_BUDGETS.prefix).toEqual({ capacity: 200, refillPerSecond: 200 / DAY });
    expect(OTP_BUDGETS.global.pilot).toEqual({ capacity: 3000, refillPerSecond: 3000 / DAY });
    expect(OTP_BUDGETS.global.alpha).toEqual({ capacity: 300, refillPerSecond: 300 / DAY });
  });

  it('breaker and channel-health thresholds (OP-12)', () => {
    expect(MESSAGING_BREAKER).toEqual({ failuresToOpen: 5, openSeconds: 30 });
    expect(MESSAGING_CHANNEL_HEALTH).toMatchObject({
      sendWindowMinutes: 10,
      minRequested: 10,
      failingShare: 0.5,
      minSent: 10,
      deliveredShare: 0.2,
    });
  });

  it('value lists and names', () => {
    expect(MESSAGE_STATUSES).toEqual([
      'REQUESTED',
      'SENT',
      'DELIVERED',
      'READ',
      'FAILED',
      'SUPPRESSED',
    ]);
    expect(MESSAGE_FAILURES).toEqual([
      'SUPPRESSED_ALPHA',
      'BUDGET_EXHAUSTED',
      'CIRCUIT_OPEN',
      'RECIPIENT',
      'PROVIDER',
      'CONFIGURATION',
    ]);
    expect(Object.keys(AUTH_TEMPLATE_NAMES).sort()).toEqual([...LANGUAGES].sort());
    expect(MESSAGING_INCIDENT_CAUSES).toEqual(['WHATSAPP_FAILING']);
  });

  it('platform.message.delivery_reported: failureClass is set exactly when FAILED', () => {
    const schema = EVENTS['platform.message.delivery_reported'];
    const base = {
      messageId: '0193b0a0-0000-7000-8000-000000000001',
      providerMessageId: 'wamid.x',
      subjectType: 'idn_otp_challenge',
      subjectId: '0193b0a0-0000-7000-8000-000000000002',
    };
    expect(schema.safeParse({ ...base, status: 'DELIVERED', failureClass: null }).success).toBe(
      true,
    );
    expect(schema.safeParse({ ...base, status: 'FAILED', failureClass: 'RECIPIENT' }).success).toBe(
      true,
    );
    expect(schema.safeParse({ ...base, status: 'FAILED', failureClass: null }).success).toBe(false);
    expect(
      schema.safeParse({ ...base, status: 'DELIVERED', failureClass: 'PROVIDER' }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...base, status: 'READ', failureClass: null }).success).toBe(false);
  });

  it('the alpha allow-list is comma-separated E.164 numbers', () => {
    expect(parseAlphaAllowList('')).toEqual({ numbers: [] });
    expect(parseAlphaAllowList(' +919876543210 , +14155550100 ')).toEqual({
      numbers: ['+919876543210', '+14155550100'],
    });
    expect(parseAlphaAllowList('+919876543210,9876543210')).toEqual({
      problems: ['entry 2 must be an E.164 number (+<country code><number>)'],
    });
  });
});
