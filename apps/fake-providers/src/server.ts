// Fake-provider stub server (TRD §6, Plan P1-03). Local development and tests only: it never runs in
// dev/staging/production, where adapters talk to vendor sandboxes or live APIs (architecture §14.1).
//
// Any request under /<provider>/… is recorded and answered with a canned success, so an adapter pointed
// at this server has something to call before its vendor is chosen. Each provider's adapter task adds
// its own realistic responses and signed webhooks here. Recorded calls are inspected and cleared through
// /__requests. Everything is kept in memory.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface RecordedRequest {
  seq: number;
  provider: string;
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  receivedAt: string;
}

const MAX_BODY_BYTES = 1_000_000;
const MAX_RECORDED = 1_000;
const PROVIDER = /^[a-z][a-z0-9-]{0,40}$/;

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

export function createFakeProviderServer(): Server {
  const recorded: RecordedRequest[] = [];
  let seq = 0;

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
        receivedAt: new Date().toISOString(),
      });
      if (recorded.length > MAX_RECORDED) recorded.shift();

      send(res, 200, { id: `fake_${provider}_${String(seq)}`, status: 'OK', fake: true });
    })();
  });
}
