// Fake-provider stub server (TRD §6, Plan P1-03). Local development and tests only: it never runs in
// dev/staging/production, where adapters talk to vendor sandboxes or live APIs (architecture §14.1).
//
// Any request under /<provider>/… is recorded and answered with a canned success, so an adapter pointed
// at this server has something to call before its vendor is chosen. Each provider's adapter task adds
// its own realistic responses and signed webhooks here. Recorded calls are inspected and cleared through
// /__requests. Everything is kept in memory.
//
// whatsapp (P2-02, platform spec §14.3): `POST /whatsapp/<version>/<phone-number-id>/messages` answers like the
// Graph API (`messages[0].id` = `wamid.fake_<seq>.<boot>`). `POST /__whatsapp/next-responses` queues the next answers
// (`[{ status, body, delayMs? }]`, e.g. a Graph error) for classification and breaker tests; `DELETE` clears
// the queue.
//
// payments (P5-03, money spec §5.3): `/payments/…` is an in-memory payment vendor with signed webhooks, controlled
// through `/__payments/…` (see payments.ts).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { PaymentsFake, type PaymentsFakeOptions } from './payments.ts';

export interface RecordedRequest {
  seq: number;
  provider: string;
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  /** The Authorization header, so tests can check the bearer token (fake values only). */
  authorization: string | null;
  receivedAt: string;
}

export interface QueuedResponse {
  status: number;
  body: unknown;
  /** Answer after this many milliseconds (timeout tests). */
  delayMs?: number;
}

const MAX_BODY_BYTES = 1_000_000;
const MAX_RECORDED = 1_000;
const PROVIDER = /^[a-z][a-z0-9-]{0,40}$/;
const WHATSAPP_SEND = /^\/v\d+(\.\d+)?\/\d+\/messages$/;
const MAX_DELAY_MS = 30_000;

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(json),
  });
  res.end(json);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new Error('body too large');
    chunks.push(buf);
  }
  if (size === 0) return null;
  const text = Buffer.concat(chunks).toString('utf8');
  const type = req.headers['content-type'] ?? '';
  if (type.includes('application/json')) return JSON.parse(text) as unknown;
  if (type.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  return text;
}

export interface FakeProviderOptions {
  readonly payments?: PaymentsFakeOptions;
}

export function createFakeProviderServer(options: FakeProviderOptions = {}): Server {
  const payments = new PaymentsFake(options.payments);
  const recorded: RecordedRequest[] = [];
  let seq = 0;
  const whatsappQueue: QueuedResponse[] = [];
  // Message ids stay unique across restarts of this server against a long-lived local database.
  const boot = Date.now().toString(36);

  return createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://fake-providers');
      const method = req.method ?? 'GET';

      if (url.pathname === '/health') {
        send(res, 200, { ok: true, recorded: recorded.length });
        return;
      }

      if (url.pathname === '/__requests') {
        if (method === 'GET') {
          const provider = url.searchParams.get('provider');
          send(res, 200, provider ? recorded.filter((r) => r.provider === provider) : recorded);
        } else if (method === 'DELETE') {
          recorded.length = 0;
          send(res, 200, { cleared: true });
        } else {
          send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
        }
        return;
      }

      if (url.pathname === '/__whatsapp/next-responses') {
        if (method === 'POST') {
          let queued: unknown;
          try {
            queued = await readBody(req);
          } catch {
            send(res, 400, { error: 'BAD_BODY' });
            return;
          }
          const list = Array.isArray(queued) ? (queued as QueuedResponse[]) : [];
          if (list.some((r) => !Number.isInteger(r.status) || r.status < 100 || r.status > 599)) {
            send(res, 400, { error: 'BAD_BODY', hint: '[{ status, body, delayMs? }]' });
            return;
          }
          whatsappQueue.push(...list);
          send(res, 200, { queued: whatsappQueue.length });
        } else if (method === 'DELETE') {
          whatsappQueue.length = 0;
          send(res, 200, { cleared: true });
        } else {
          send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
        }
        return;
      }

      if (url.pathname.startsWith('/__payments/')) {
        let controlBody: unknown;
        try {
          controlBody = await readBody(req);
        } catch {
          send(res, 400, { error: 'BAD_BODY' });
          return;
        }
        await payments.control(method, url.pathname.slice('/__payments'.length), controlBody, res);
        return;
      }

      const [, provider = '', ...rest] = url.pathname.split('/');
      if (!PROVIDER.test(provider)) {
        send(res, 404, { error: 'UNKNOWN_ROUTE', hint: 'use /<provider>/<path>' });
        return;
      }

      let body: unknown;
      try {
        body = await readBody(req);
      } catch {
        send(res, 400, { error: 'BAD_BODY' });
        return;
      }

      seq += 1;
      recorded.push({
        seq,
        provider,
        method,
        path: `/${rest.join('/')}`,
        query: Object.fromEntries(url.searchParams),
        body,
        authorization: req.headers.authorization ?? null,
        receivedAt: new Date().toISOString(),
      });
      if (recorded.length > MAX_RECORDED) recorded.shift();

      if (provider === 'payments') {
        await payments.handle(req, method, url, `/${rest.join('/')}`, body, res);
        return;
      }

      if (
        provider === 'whatsapp' &&
        method === 'POST' &&
        WHATSAPP_SEND.test(`/${rest.join('/')}`)
      ) {
        const next = whatsappQueue.shift();
        if (next !== undefined) {
          const delay = Math.min(MAX_DELAY_MS, Math.max(0, next.delayMs ?? 0));
          if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
          if (!res.destroyed) send(res, next.status, next.body);
          return;
        }
        const to = (body as { to?: unknown } | null)?.to;
        const number = typeof to === 'string' ? to : '';
        send(res, 200, {
          messaging_product: 'whatsapp',
          contacts: [{ input: number, wa_id: number }],
          messages: [{ id: `wamid.fake_${String(seq)}.${boot}` }],
        });
        return;
      }

      send(res, 200, { id: `fake_${provider}_${String(seq)}`, status: 'OK', fake: true });
    })();
  });
}
