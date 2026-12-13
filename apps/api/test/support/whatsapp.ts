// WhatsApp test helpers (platform spec §14.3): the fake-provider server in-process, and signed delivery
// webhooks in Meta's body shape (`X-Hub-Signature-256` with the test WHATSAPP_APP_SECRET).
import { createHmac } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import {
  LOCAL_TEST_WHATSAPP_APP_SECRET,
  LOCAL_TEST_WHATSAPP_WABA_ID,
  LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
} from '@goparcel/contracts';

export interface RecordedCall {
  readonly seq: number;
  readonly provider: string;
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly authorization: string | null;
}

export interface QueuedGraphResponse {
  readonly status: number;
  readonly body: unknown;
  readonly delayMs?: number;
}

export interface FakeProviders {
  /** Base URL of the server's whatsapp routes (the adapter's WHATSAPP_GRAPH_URL). */
  readonly whatsappUrl: string;
  calls(provider?: string): Promise<RecordedCall[]>;
  clear(): Promise<void>;
  /** Queues the next Graph answers (`POST /__whatsapp/next-responses`). */
  queueWhatsApp(responses: readonly QueuedGraphResponse[]): Promise<void>;
  stop(): Promise<void>;
}

// apps/fake-providers is a separate app: loaded by path at run time, so the api's tsc never compiles it.
const SERVER_MODULE = resolve(__dirname, '../../../fake-providers/src/server.ts');

/** Starts apps/fake-providers on a free local port. */
export async function startFakeProviders(): Promise<FakeProviders> {
  const mod = (await import(SERVER_MODULE)) as { createFakeProviderServer: () => Server };
  const server = mod.createFakeProviderServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    whatsappUrl: `${base}/whatsapp`,
    async calls(provider) {
      const res = await fetch(
        `${base}/__requests${provider === undefined ? '' : `?provider=${provider}`}`,
      );
      return (await res.json()) as RecordedCall[];
    },
    async clear() {
      await fetch(`${base}/__requests`, { method: 'DELETE' });
      await fetch(`${base}/__whatsapp/next-responses`, { method: 'DELETE' });
    },
    async queueWhatsApp(responses) {
      const res = await fetch(`${base}/__whatsapp/next-responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(responses),
      });
      if (!res.ok) throw new Error(`queueing responses failed: ${String(res.status)}`);
    },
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

export interface WebhookStatus {
  readonly id: string;
  readonly status: 'sent' | 'delivered' | 'read' | 'failed' | (string & {});
  readonly at: Date;
  /** E.164 digits without "+", as Meta sends `recipient_id`. */
  readonly recipientId?: string;
  readonly errorCode?: number;
}

/** A delivery-status webhook body as Meta sends it (other fields included, so tests prove they are ignored). */
export function whatsappStatusBody(statuses: readonly WebhookStatus[]): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: LOCAL_TEST_WHATSAPP_WABA_ID,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550000000',
                phone_number_id: LOCAL_TEST_WHATSAPP_PHONE_NUMBER_ID,
              },
              statuses: statuses.map((s) => ({
                id: s.id,
                status: s.status,
                timestamp: String(Math.floor(s.at.getTime() / 1000)),
                recipient_id: s.recipientId ?? '919876543210',
                pricing: { billable: true, category: 'authentication', pricing_model: 'CBP' },
                ...(s.errorCode === undefined
                  ? {}
                  : { errors: [{ code: s.errorCode, title: 'Message undeliverable' }] }),
              })),
            },
          },
        ],
      },
    ],
  });
}

/** `X-Hub-Signature-256` for a raw body. */
export function signWebhook(rawBody: string, secret = LOCAL_TEST_WHATSAPP_APP_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}
