// Payment test helpers (money spec §5.3): the payment fake of apps/fake-providers in-process, its control routes, the
// `fake` adapter pointed at it, and the one shared helper that builds signed webhook bodies.
import { createHmac } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import {
  LOCAL_TEST_PAYMENT_API_KEY_ID,
  LOCAL_TEST_PAYMENT_API_KEY_SECRET,
  LOCAL_TEST_PAYMENT_WEBHOOK_SECRET,
} from '@goparcel/contracts';
import {
  FAKE_SIGNATURE_HEADER,
  FakePaymentAdapter,
} from '../../src/modules/money/payments/infrastructure/provider/fake-adapter.js';

export const PAYMENT_WEBHOOK_PATH = '/api/v1/webhooks/fake';

export interface QueuedPaymentAnswer {
  readonly op: string;
  readonly outcome: 'TIMEOUT' | '5XX' | 'FAILED' | 'OK';
  readonly delayMs?: number;
  readonly applyEffect?: boolean;
  readonly code?: string;
}

export interface SentPaymentWebhook {
  readonly id: string;
  readonly type: string;
  readonly body: unknown;
  readonly deliveredStatus: number | null;
}

export interface PaymentsFake {
  /** PAYMENT_BASE_URL of the fake. */
  readonly baseUrl: string;
  readonly origin: string;
  /** Recorded calls to `/payments/…` (method and path). */
  calls(): Promise<{ method: string; path: string; query: Record<string, string> }[]>;
  reset(): Promise<void>;
  queue(answers: readonly QueuedPaymentAnswer[]): Promise<void>;
  simulate(input: {
    orderRef: string;
    outcome: 'CAPTURE' | 'FAIL' | 'EXPIRE';
    capturedAt?: string;
    amountPaise?: number;
  }): Promise<void>;
  /** Settles a pending refund / transfer / payout now (P5-05), with its webhook. */
  settleMovement(input: {
    kind: 'refund' | 'transfer' | 'payout';
    ref: string;
    outcome: 'PROCESSED' | 'FAILED';
    code?: string;
  }): Promise<void>;
  /** Points the fake's signed webhooks at a URL (e.g. the test API's webhook route). */
  configure(config: {
    webhookUrl?: string | null;
    settleDelayMs?: number;
    now?: string;
    /** The name at the bank the validation fixture returns for an account ending `0001` (P5-08). */
    matchName?: string;
  }): Promise<void>;
  capabilities(payeeRegistrationRequired: boolean): Promise<void>;
  /** Extra, missing or altered settlement-report rows (P5-09 reconciliation; rows by provider id). */
  settlementRows(input: {
    add?: readonly {
      type: 'capture' | 'refund' | 'transfer' | 'link_payment';
      ref: string | null;
      id: string;
      amount: number;
      fee: number;
      date: string;
    }[];
    remove?: readonly string[];
    alter?: readonly { id: string; amount?: number; fee?: number }[];
  }): Promise<void>;
  webhooks(): Promise<SentPaymentWebhook[]>;
  replay(eventIds?: readonly string[]): Promise<void>;
  stop(): Promise<void>;
}

// apps/fake-providers is a separate app: loaded by path at run time, so the api's tsc never compiles it.
const SERVER_MODULE = resolve(__dirname, '../../../fake-providers/src/server.ts');

const post = async (url: string, body: unknown): Promise<void> => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${url}: ${String(res.status)}`);
  await res.arrayBuffer();
};

/** Starts apps/fake-providers on a free local port (its payment fake signs with the local test secret). */
export async function startPaymentsFake(): Promise<PaymentsFake> {
  const mod = (await import(SERVER_MODULE)) as {
    createFakeProviderServer: (options?: unknown) => Server;
  };
  const server = mod.createFakeProviderServer({
    payments: { webhookSecret: LOCAL_TEST_PAYMENT_WEBHOOK_SECRET },
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const control = `${origin}/__payments`;
  return {
    baseUrl: `${origin}/payments`,
    origin,
    async calls() {
      const res = await fetch(`${origin}/__requests?provider=payments`);
      return (await res.json()) as {
        method: string;
        path: string;
        query: Record<string, string>;
      }[];
    },
    async reset() {
      await post(`${control}/reset`, {});
      await fetch(`${origin}/__requests`, { method: 'DELETE' });
    },
    queue: (answers) => post(`${control}/next-responses`, answers),
    simulate: (input) => post(`${control}/simulate`, input),
    settleMovement: (input) => post(`${control}/movements/settle`, input),
    configure: (config) => post(`${control}/config`, config),
    capabilities: (payeeRegistrationRequired) =>
      post(`${control}/capabilities`, { payeeRegistrationRequired }),
    settlementRows: (input) => post(`${control}/settlement-rows`, input),
    async webhooks() {
      const res = await fetch(`${control}/webhooks`);
      return (await res.json()) as SentPaymentWebhook[];
    },
    replay: (eventIds) =>
      post(`${control}/webhooks/replay`, eventIds === undefined ? {} : { eventIds }),
    stop: () =>
      new Promise<void>((done, fail) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error) fail(error);
          else done();
        });
      }),
  };
}

/** The `fake` adapter against the fake, with a short timeout and the local test settings. */
export function fakePaymentAdapter(
  baseUrl: string,
  options: { timeoutMs?: number; fetch?: typeof fetch; webhookSecret?: string } = {},
): FakePaymentAdapter {
  return new FakePaymentAdapter({
    baseUrl,
    apiKeyId: LOCAL_TEST_PAYMENT_API_KEY_ID,
    apiKeySecret: LOCAL_TEST_PAYMENT_API_KEY_SECRET,
    webhookSecret: options.webhookSecret ?? LOCAL_TEST_PAYMENT_WEBHOOK_SECRET,
    timeoutMs: options.timeoutMs ?? 300,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}

/**
 * The one helper that builds a signed fake-vendor webhook (money spec §5.3): the raw body and its
 * `X-Fake-Signature` header. `secret: null` leaves the header out.
 */
export function signedPaymentWebhook(
  event: { id: string; type: string; ref?: string | null; payload?: Record<string, unknown> },
  secret: string | null = LOCAL_TEST_PAYMENT_WEBHOOK_SECRET,
): { raw: string; headers: Record<string, string> } {
  const raw = JSON.stringify({
    id: event.id,
    type: event.type,
    created_at: '2026-12-30T06:00:00.000Z',
    payload: { ref: event.ref ?? null, ...event.payload },
  });
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (secret !== null) {
    headers[FAKE_SIGNATURE_HEADER] =
      `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  }
  return { raw, headers };
}
