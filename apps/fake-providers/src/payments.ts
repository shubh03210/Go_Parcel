// Payment fake (money spec §5.3; OP-1, OP-17): an in-memory payment vendor that meets every architecture §8.5.2 hard
// criterion — held customer funds released by transfers, payouts, payment links with fixed amount and expiry, every
// money call idempotent by GoParcel's reference and fetchable by it, settlement and payout reports carrying those
// references, beneficiary validation and HMAC-signed webhooks. The API's `fake` adapter is its only client.
//
// Wire format (the fake vendor's own): JSON, snake_case, amounts in paise, ISO times, `Authorization: Basic …` on
// every API call. Errors: `{ error: { code } }` with 400 (nothing moved), 401, 404 (no such reference).
// Webhooks: `POST <webhookUrl>` with `{ id, type, created_at, payload: { ref, … } }` and
// `X-Fake-Signature: sha256=<hex HMAC-SHA256(raw body, webhookSecret)>`.
//
// Provider routes (under /payments): orders, payments/<id>, checkout/<orderId> (test page), refunds, transfers,
// payouts, links (+ /<ref>/cancel, /<ref>/pay test page), beneficiaries/validate, payees, capabilities,
// reports/settlement, reports/payouts.
// Control routes (under /__payments): next-responses, simulate, movements/settle (P5-05: settle a pending refund,
// transfer or payout as processed or failed now, with its webhook), webhooks/replay, webhooks (GET: sent log),
// settlement-rows, capabilities, config, reset.
import { createHmac, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const LOCAL_TEST_PAYMENT_WEBHOOK_SECRET = 'local-fake-payment-webhook-secret';
export const FAKE_SIGNATURE_HEADER = 'x-fake-signature';
/** Fixed fee on captures and link payments (money spec §5.3), in basis points. */
const FEE_BP = 200;
const MAX_DELAY_MS = 30_000;
const IST_OFFSET_MS = 330 * 60_000;

export interface PaymentsFakeOptions {
  /** Where signed webhooks go (the API's `/api/v1/webhooks/fake`); unset = kept in the sent log only. */
  readonly webhookUrl?: string;
  readonly webhookSecret?: string;
}

type PaymentStatus = 'pending' | 'captured' | 'failed';
type MovementStatus = 'pending' | 'processed' | 'failed';

interface Payment {
  id: string;
  order_id: string | null;
  link_ref: string | null;
  ref: string | null;
  amount: number;
  status: PaymentStatus;
  captured_at: string | null;
  error_code: string | null;
  refunded: number;
}

interface Order {
  id: string;
  ref: string;
  amount: number;
  status: 'created' | 'paid' | 'expired';
  expires_at: string;
  payment_ids: string[];
}

interface Movement {
  id: string;
  kind: 'refund' | 'transfer' | 'payout';
  ref: string;
  amount: number;
  status: MovementStatus;
  error_code: string | null;
  created_at: string;
  settled_at: string | null;
  payment_id?: string;
  destination?: string;
  payee_id?: string;
}

interface Link {
  id: string;
  ref: string;
  amount: number;
  status: 'open' | 'paid' | 'cancelled' | 'expired';
  expires_at: string;
  payment_ids: string[];
}

interface SentWebhook {
  id: string;
  type: string;
  body: string;
  signature: string;
  deliveredStatus: number | null;
}

export interface QueuedPaymentAnswer {
  /** Operation name, e.g. `createOrder`, `fetchOrder`, `refund` (see OPS). */
  readonly op: string;
  /** TIMEOUT: hold the answer `delayMs` (default 30 s) then 504; 5XX: 503; FAILED: 400; OK: answer normally. */
  readonly outcome: 'TIMEOUT' | '5XX' | 'FAILED' | 'OK';
  readonly delayMs?: number;
  /** Do the operation's work although the answer fails (default: true for TIMEOUT, false otherwise). */
  readonly applyEffect?: boolean;
  /** Failure code for FAILED (default `BAD_REQUEST`). */
  readonly code?: string;
}

const OPS = new Set([
  'createOrder',
  'fetchOrder',
  'fetchPayment',
  'refund',
  'fetchRefund',
  'transfer',
  'fetchTransfer',
  'payout',
  'fetchPayout',
  'createLink',
  'cancelLink',
  'fetchLink',
  'validateBeneficiary',
  'registerPayee',
  'capabilities',
  'settlementReport',
  'payoutReport',
]);

interface SettlementRow {
  type: 'capture' | 'refund' | 'transfer' | 'link_payment';
  ref: string | null;
  id: string;
  amount: number;
  fee: number;
  date: string;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(json),
  });
  res.end(json);
}

function html(res: ServerResponse, body: string): void {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

function str(body: unknown, key: string, max = 200): string {
  const v = (body as Record<string, unknown> | null)?.[key];
  if (typeof v !== 'string' || v.length === 0 || v.length > max)
    throw new HttpError(400, 'BAD_REQUEST');
  return v;
}

function int(body: unknown, key: string): number {
  const v = (body as Record<string, unknown> | null)?.[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0)
    throw new HttpError(400, 'BAD_REQUEST');
  return v;
}

function isoTime(body: unknown, key: string): string {
  const v = str(body, key, 40);
  if (Number.isNaN(Date.parse(v))) throw new HttpError(400, 'BAD_REQUEST');
  return new Date(v).toISOString();
}

export function signFakePaymentWebhook(rawBody: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

export class PaymentsFake {
  private orders = new Map<string, Order>(); // by ref
  private ordersById = new Map<string, Order>();
  private payments = new Map<string, Payment>();
  private movements = new Map<string, Movement>(); // by `${kind}:${ref}`
  private links = new Map<string, Link>(); // by ref
  private payees = new Map<string, { id: string; ref: string }>();
  private queue: QueuedPaymentAnswer[] = [];
  private sent: SentWebhook[] = [];
  private extraRows: SettlementRow[] = [];
  private removedRows = new Set<string>();
  private alteredRows = new Map<string, { amount?: number; fee?: number }>();
  private payeeRegistrationRequired = false;
  private settleDelayMs = 0;
  private clockOffsetMs = 0;
  private matchName = 'Asha Test';
  private webhookUrl: string | undefined;
  private webhookSecret: string;
  private seq = 0;

  constructor(options: PaymentsFakeOptions = {}) {
    this.webhookUrl = options.webhookUrl;
    this.webhookSecret = options.webhookSecret ?? LOCAL_TEST_PAYMENT_WEBHOOK_SECRET;
  }

  private now(): Date {
    return new Date(Date.now() + this.clockOffsetMs);
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_fake${String(this.seq)}${randomUUID().slice(0, 8)}`;
  }

  // --- control -------------------------------------------------------------------------------------------------

  /** Handles `/__payments/<path>`. */
  async control(method: string, path: string, body: unknown, res: ServerResponse): Promise<void> {
    try {
      if (path === '/next-responses' && method === 'POST') {
        const list = Array.isArray(body) ? (body as QueuedPaymentAnswer[]) : [];
        if (
          list.length === 0 ||
          list.some(
            (a) => !OPS.has(a.op) || !['TIMEOUT', '5XX', 'FAILED', 'OK'].includes(a.outcome),
          )
        ) {
          throw new HttpError(400, 'BAD_REQUEST');
        }
        this.queue.push(...list);
        send(res, 200, { queued: this.queue.length });
      } else if (path === '/next-responses' && method === 'DELETE') {
        this.queue = [];
        send(res, 200, { cleared: true });
      } else if (path === '/simulate' && method === 'POST') {
        send(res, 200, await this.simulate(body));
      } else if (path === '/movements/settle' && method === 'POST') {
        send(res, 200, await this.settleMovement(body));
      } else if (path === '/webhooks' && method === 'GET') {
        send(
          res,
          200,
          this.sent.map((w) => ({
            id: w.id,
            type: w.type,
            body: JSON.parse(w.body) as unknown,
            deliveredStatus: w.deliveredStatus,
          })),
        );
      } else if (path === '/webhooks/replay' && method === 'POST') {
        const ids = (body as { eventIds?: unknown } | null)?.eventIds;
        const chosen = Array.isArray(ids)
          ? ids.map((id) => this.sent.find((w) => w.id === id))
          : [this.sent[this.sent.length - 1]];
        if (chosen.some((w) => w === undefined)) throw new HttpError(404, 'NOT_FOUND');
        const statuses: (number | null)[] = [];
        for (const w of chosen as SentWebhook[]) statuses.push(await this.deliver(w));
        send(res, 200, { replayed: statuses.length, statuses });
      } else if (path === '/settlement-rows' && method === 'POST') {
        const b = (body ?? {}) as {
          add?: SettlementRow[];
          remove?: string[];
          alter?: { id: string; amount?: number; fee?: number }[];
        };
        this.extraRows.push(...(b.add ?? []));
        for (const id of b.remove ?? []) this.removedRows.add(id);
        for (const a of b.alter ?? [])
          this.alteredRows.set(a.id, {
            ...(a.amount === undefined ? {} : { amount: a.amount }),
            ...(a.fee === undefined ? {} : { fee: a.fee }),
          });
        send(res, 200, { ok: true });
      } else if (path === '/capabilities' && method === 'POST') {
        this.payeeRegistrationRequired =
          (body as { payeeRegistrationRequired?: unknown } | null)?.payeeRegistrationRequired ===
          true;
        send(res, 200, { payeeRegistrationRequired: this.payeeRegistrationRequired });
      } else if (path === '/config' && method === 'POST') {
        const b = (body ?? {}) as {
          webhookUrl?: string | null;
          webhookSecret?: string;
          settleDelayMs?: number;
          now?: string;
          matchName?: string;
        };
        if (b.webhookUrl !== undefined) this.webhookUrl = b.webhookUrl ?? undefined;
        if (b.webhookSecret !== undefined) this.webhookSecret = b.webhookSecret;
        if (b.settleDelayMs !== undefined)
          this.settleDelayMs = Math.min(MAX_DELAY_MS, Math.max(0, b.settleDelayMs));
        if (b.now !== undefined) this.clockOffsetMs = Date.parse(b.now) - Date.now();
        if (b.matchName !== undefined) this.matchName = b.matchName;
        send(res, 200, { ok: true });
      } else if (path === '/reset' && method === 'POST') {
        this.reset();
        send(res, 200, { reset: true });
      } else {
        send(res, 404, { error: { code: 'UNKNOWN_ROUTE' } });
      }
    } catch (error) {
      this.fail(res, error);
    }
  }

  reset(): void {
    this.orders.clear();
    this.ordersById.clear();
    this.payments.clear();
    this.movements.clear();
    this.links.clear();
    this.payees.clear();
    this.queue = [];
    this.sent = [];
    this.extraRows = [];
    this.removedRows.clear();
    this.alteredRows.clear();
    this.payeeRegistrationRequired = false;
    this.settleDelayMs = 0;
    this.clockOffsetMs = 0;
  }

  private async simulate(body: unknown): Promise<unknown> {
    const orderRef = str(body, 'orderRef');
    const outcome = str(body, 'outcome', 10);
    const b = body as { capturedAt?: unknown; amountPaise?: unknown };
    const order = this.orders.get(orderRef);
    if (outcome === 'EXPIRE') {
      if (order === undefined) throw new HttpError(404, 'NOT_FOUND');
      if (order.status === 'created') order.status = 'expired';
      await this.emit('order.expired', { ref: order.ref, order_id: order.id });
      await this.flush();
      return this.orderView(order);
    }
    if (outcome !== 'CAPTURE' && outcome !== 'FAIL') throw new HttpError(400, 'BAD_REQUEST');
    const amount =
      typeof b.amountPaise === 'number' && Number.isInteger(b.amountPaise) && b.amountPaise > 0
        ? b.amountPaise
        : (order?.amount ?? 100);
    const capturedAt =
      typeof b.capturedAt === 'string'
        ? new Date(b.capturedAt).toISOString()
        : this.now().toISOString();
    const payment = this.pay(
      order ?? null,
      orderRef,
      amount,
      outcome === 'CAPTURE' ? capturedAt : null,
    );
    await this.flush();
    return {
      payment: this.paymentView(payment),
      order: order === undefined ? null : this.orderView(order),
    };
  }

  /** A payment on an order (or an orphan with only a reference), with its webhook. */
  private pay(
    order: Order | null,
    ref: string,
    amount: number,
    capturedAt: string | null,
  ): Payment {
    const payment: Payment = {
      id: this.nextId('pay'),
      order_id: order?.id ?? null,
      link_ref: null,
      ref,
      amount,
      status: capturedAt === null ? 'failed' : 'captured',
      captured_at: capturedAt,
      error_code: capturedAt === null ? 'PAYMENT_DECLINED' : null,
      refunded: 0,
    };
    this.payments.set(payment.id, payment);
    if (order !== null) {
      order.payment_ids.push(payment.id);
      if (payment.status === 'captured') order.status = 'paid';
    }
    void this.emit(payment.status === 'captured' ? 'payment.captured' : 'payment.failed', {
      ref,
      payment_id: payment.id,
      order_id: order?.id ?? null,
      amount,
    });
    return payment;
  }

  // --- provider API ----------------------------------------------------------------------------------------------

  /** Handles `/payments/<path>` (`path` without the `/payments` prefix). */
  async handle(
    req: IncomingMessage,
    method: string,
    url: URL,
    path: string,
    body: unknown,
    res: ServerResponse,
  ): Promise<void> {
    try {
      // Test pages: what the payer's browser opens; no API auth.
      const checkout = /^\/checkout\/([\w-]+)(\/(pay|fail))?$/.exec(path);
      if (checkout?.[1] !== undefined) {
        await this.checkoutPage(method, checkout[1], checkout[3], url, body, res);
        return;
      }
      const linkPay = /^\/links\/(.+)\/pay$/.exec(path);
      if (linkPay?.[1] !== undefined && (method === 'GET' || method === 'POST')) {
        await this.linkPage(method, decodeURIComponent(linkPay[1]), res);
        return;
      }
      if (!/^Basic [A-Za-z0-9+/=]+$/.test(req.headers.authorization ?? ''))
        throw new HttpError(401, 'UNAUTHORIZED');
      const route = this.route(method, path, url);
      if (route === undefined) throw new HttpError(404, 'UNKNOWN_ROUTE');
      const [op, run] = route;
      const queued = this.takeQueued(op);
      if (queued !== undefined && queued.outcome !== 'OK') {
        const applyEffect = queued.applyEffect ?? queued.outcome === 'TIMEOUT';
        if (applyEffect) {
          try {
            await run(body);
          } catch {
            // The effect's own error is lost with the answer.
          }
        }
        if (queued.outcome === 'TIMEOUT') {
          await sleep(queued.delayMs ?? MAX_DELAY_MS);
          if (!res.destroyed) send(res, 504, { error: { code: 'GATEWAY_TIMEOUT' } });
          return;
        }
        if (queued.delayMs !== undefined) await sleep(queued.delayMs);
        if (queued.outcome === '5XX') send(res, 503, { error: { code: 'SERVER_ERROR' } });
        else send(res, 400, { error: { code: queued.code ?? 'BAD_REQUEST' } });
        return;
      }
      if (queued?.delayMs !== undefined) await sleep(queued.delayMs);
      const result = await run(body);
      if (!res.destroyed) send(res, 200, result);
    } catch (error) {
      this.fail(res, error);
    }
  }

  private takeQueued(op: string): QueuedPaymentAnswer | undefined {
    const i = this.queue.findIndex((a) => a.op === op);
    if (i < 0) return undefined;
    return this.queue.splice(i, 1)[0];
  }

  private route(
    method: string,
    path: string,
    url: URL,
  ): [string, (body: unknown) => Promise<unknown>] | undefined {
    const ref = url.searchParams.get('ref') ?? '';
    const date = url.searchParams.get('date') ?? '';
    const key = `${method} ${path}`;
    switch (key) {
      case 'POST /orders':
        return ['createOrder', (b) => Promise.resolve(this.createOrder(b))];
      case 'GET /orders':
        return ['fetchOrder', () => Promise.resolve(this.orderView(this.mustOrder(ref)))];
      case 'POST /refunds':
        return ['refund', (b) => Promise.resolve(this.createMovement('refund', b))];
      case 'GET /refunds':
        return [
          'fetchRefund',
          () => Promise.resolve(this.movementView(this.mustMovement('refund', ref))),
        ];
      case 'POST /transfers':
        return ['transfer', (b) => Promise.resolve(this.createMovement('transfer', b))];
      case 'GET /transfers':
        return [
          'fetchTransfer',
          () => Promise.resolve(this.movementView(this.mustMovement('transfer', ref))),
        ];
      case 'POST /payouts':
        return ['payout', (b) => Promise.resolve(this.createMovement('payout', b))];
      case 'GET /payouts':
        return [
          'fetchPayout',
          () => Promise.resolve(this.movementView(this.mustMovement('payout', ref))),
        ];
      case 'POST /links':
        return ['createLink', (b) => Promise.resolve(this.createLink(b))];
      case 'GET /links':
        return ['fetchLink', () => Promise.resolve(this.linkView(this.mustLink(ref)))];
      case 'POST /beneficiaries/validate':
        return ['validateBeneficiary', (b) => Promise.resolve(this.validate(b))];
      case 'POST /payees':
        return ['registerPayee', (b) => Promise.resolve(this.registerPayee(b))];
      case 'GET /capabilities':
        return [
          'capabilities',
          () => Promise.resolve({ payee_registration_required: this.payeeRegistrationRequired }),
        ];
      case 'GET /reports/settlement':
        return ['settlementReport', () => Promise.resolve({ rows: this.settlementRows(date) })];
      case 'GET /reports/payouts':
        return ['payoutReport', () => Promise.resolve({ rows: this.payoutRows(date) })];
    }
    const payment = /^\/payments\/([\w-]+)$/.exec(path);
    if (method === 'GET' && payment?.[1] !== undefined) {
      const id = payment[1];
      return [
        'fetchPayment',
        () => {
          const p = this.payments.get(id);
          if (p === undefined) throw new HttpError(404, 'NOT_FOUND');
          return Promise.resolve(this.paymentView(p));
        },
      ];
    }
    const cancel = /^\/links\/(.+)\/cancel$/.exec(path);
    if (method === 'POST' && cancel?.[1] !== undefined) {
      const linkRef = decodeURIComponent(cancel[1]);
      return ['cancelLink', () => Promise.resolve(this.cancelLink(linkRef))];
    }
    return undefined;
  }

  private createOrder(body: unknown): unknown {
    const ref = str(body, 'ref');
    const existing = this.orders.get(ref);
    if (existing !== undefined) return this.orderView(existing); // idempotent by reference
    const order: Order = {
      id: this.nextId('order'),
      ref,
      amount: int(body, 'amount'),
      status: 'created',
      expires_at: isoTime(body, 'expires_at'),
      payment_ids: [],
    };
    this.orders.set(ref, order);
    this.ordersById.set(order.id, order);
    return this.orderView(order);
  }

  private mustOrder(ref: string): Order {
    const order = this.orders.get(ref);
    if (order === undefined) throw new HttpError(404, 'NOT_FOUND');
    return order;
  }

  private orderView(order: Order): unknown {
    if (order.status === 'created' && Date.parse(order.expires_at) <= this.now().getTime())
      order.status = 'expired';
    return {
      id: order.id,
      ref: order.ref,
      amount: order.amount,
      status: order.status,
      expires_at: order.expires_at,
      payments: order.payment_ids.map((id) => this.paymentView(this.payments.get(id) as Payment)),
    };
  }

  private paymentView(p: Payment): unknown {
    return {
      id: p.id,
      ref: p.ref,
      amount: p.amount,
      status: p.status,
      captured_at: p.captured_at,
      error_code: p.error_code,
    };
  }

  private createMovement(kind: Movement['kind'], body: unknown): unknown {
    const ref = str(body, 'ref');
    const existing = this.movements.get(`${kind}:${ref}`);
    if (existing !== undefined) return this.movementView(existing); // idempotent by reference
    const amount = int(body, 'amount');
    const movement: Movement = {
      id: this.nextId(kind),
      kind,
      ref,
      amount,
      status: 'pending',
      error_code: null,
      created_at: this.now().toISOString(),
      settled_at: null,
    };
    if (kind === 'refund') {
      const payment = this.payments.get(str(body, 'payment_id'));
      if (payment?.status !== 'captured') throw new HttpError(400, 'PAYMENT_NOT_CAPTURED');
      if (payment.refunded + amount > payment.amount)
        throw new HttpError(400, 'AMOUNT_EXCEEDS_PAYMENT');
      payment.refunded += amount;
      movement.payment_id = payment.id;
    } else if (kind === 'transfer') {
      movement.destination = str(body, 'destination');
    } else {
      movement.payee_id = str(body, 'payee_id');
    }
    this.movements.set(`${kind}:${ref}`, movement);
    // Settles after the configured delay, with its webhook (money spec §5.3).
    setTimeout(() => {
      if (movement.status !== 'pending') return; // settled already (control route)
      movement.status = 'processed';
      movement.settled_at = this.now().toISOString();
      void this.emit(`${kind}.processed`, { ref, id: movement.id, amount });
    }, this.settleDelayMs).unref();
    return this.movementView(movement);
  }

  /** `{ kind, ref, outcome: PROCESSED | FAILED, code? }`: settles a pending movement now and sends its webhook. */
  private async settleMovement(body: unknown): Promise<unknown> {
    const kind = str(body, 'kind', 10);
    if (kind !== 'refund' && kind !== 'transfer' && kind !== 'payout')
      throw new HttpError(400, 'BAD_REQUEST');
    const movement = this.mustMovement(kind, str(body, 'ref'));
    const outcome = str(body, 'outcome', 10);
    if (outcome !== 'PROCESSED' && outcome !== 'FAILED') throw new HttpError(400, 'BAD_REQUEST');
    if (movement.status === 'pending') {
      movement.status = outcome === 'PROCESSED' ? 'processed' : 'failed';
      movement.error_code =
        outcome === 'FAILED'
          ? (((body as { code?: unknown }).code as string | undefined) ?? 'BANK_REJECTED')
          : null;
      movement.settled_at = this.now().toISOString();
      await this.emit(`${kind}.${movement.status}`, {
        ref: movement.ref,
        id: movement.id,
        amount: movement.amount,
      });
      await this.flush();
    }
    return this.movementView(movement);
  }

  private mustMovement(kind: Movement['kind'], ref: string): Movement {
    const m = this.movements.get(`${kind}:${ref}`);
    if (m === undefined) throw new HttpError(404, 'NOT_FOUND');
    return m;
  }

  private movementView(m: Movement): unknown {
    return { id: m.id, ref: m.ref, amount: m.amount, status: m.status, error_code: m.error_code };
  }

  private createLink(body: unknown): unknown {
    const ref = str(body, 'ref');
    const existing = this.links.get(ref);
    if (existing !== undefined) return this.linkView(existing);
    const link: Link = {
      id: this.nextId('plink'),
      ref,
      amount: int(body, 'amount'),
      status: 'open',
      expires_at: isoTime(body, 'expires_at'),
      payment_ids: [],
    };
    this.links.set(ref, link);
    return this.linkView(link);
  }

  private mustLink(ref: string): Link {
    const link = this.links.get(ref);
    if (link === undefined) throw new HttpError(404, 'NOT_FOUND');
    return link;
  }

  private cancelLink(ref: string): unknown {
    const link = this.mustLink(ref);
    if (link.status === 'paid') throw new HttpError(400, 'LINK_ALREADY_PAID');
    link.status = 'cancelled';
    return this.linkView(link);
  }

  private linkView(link: Link): unknown {
    if (link.status === 'open' && Date.parse(link.expires_at) <= this.now().getTime())
      link.status = 'expired';
    return {
      id: link.id,
      ref: link.ref,
      amount: link.amount,
      status: link.status,
      expires_at: link.expires_at,
      short_url: `/payments/links/${encodeURIComponent(link.ref)}/pay`,
      payments: link.payment_ids.map((id) => this.paymentView(this.payments.get(id) as Payment)),
    };
  }

  private validate(body: unknown): unknown {
    const type = str(body, 'type', 20);
    const id = type === 'vpa' ? str(body, 'vpa') : str(body, 'account_number', 40);
    const digits = id.replace(/\D/g, '');
    if (digits.endsWith('0009')) return { valid: false, reason: 'ACCOUNT_INVALID' };
    if (digits.endsWith('0002')) return { valid: true, name_at_bank: 'Rahul Mismatch' };
    if (digits.endsWith('0001')) return { valid: true, name_at_bank: this.matchName };
    return { valid: false, reason: 'UNSUPPORTED' };
  }

  private registerPayee(body: unknown): unknown {
    const ref = str(body, 'ref');
    const existing = this.payees.get(ref);
    if (existing !== undefined) return existing;
    const payee = { id: this.nextId('payee'), ref };
    this.payees.set(ref, payee);
    return payee;
  }

  private istDay(iso: string): string {
    return new Date(Date.parse(iso) + IST_OFFSET_MS).toISOString().slice(0, 10);
  }

  private settlementRows(date: string): SettlementRow[] {
    const rows: SettlementRow[] = [];
    for (const p of this.payments.values()) {
      if (p.status !== 'captured' || p.captured_at === null || this.istDay(p.captured_at) !== date)
        continue;
      rows.push({
        type: p.link_ref === null ? 'capture' : 'link_payment',
        ref: p.ref,
        id: p.id,
        amount: p.amount,
        fee: Math.floor((p.amount * FEE_BP) / 10_000),
        date,
      });
    }
    for (const m of this.movements.values()) {
      if (
        m.kind === 'payout' ||
        m.status !== 'processed' ||
        m.settled_at === null ||
        this.istDay(m.settled_at) !== date
      )
        continue;
      rows.push({ type: m.kind, ref: m.ref, id: m.id, amount: m.amount, fee: 0, date });
    }
    rows.push(...this.extraRows.filter((r) => r.date === date));
    return rows
      .filter((r) => !this.removedRows.has(r.id))
      .map((r) => ({ ...r, ...(this.alteredRows.get(r.id) ?? {}) }));
  }

  private payoutRows(date: string): unknown[] {
    return [...this.movements.values()]
      .filter(
        (m) =>
          m.kind === 'payout' &&
          m.status !== 'pending' &&
          m.settled_at !== null &&
          this.istDay(m.settled_at) === date,
      )
      .map((m) => ({ ref: m.ref, id: m.id, amount: m.amount, status: m.status, date }));
  }

  // --- test pages ------------------------------------------------------------------------------------------------

  private async checkoutPage(
    method: string,
    orderId: string,
    action: string | undefined,
    url: URL,
    body: unknown,
    res: ServerResponse,
  ): Promise<void> {
    const order = this.ordersById.get(orderId);
    if (order === undefined) throw new HttpError(404, 'NOT_FOUND');
    if (method === 'GET' && action === undefined) {
      const returnUrl = escapeHtml(url.searchParams.get('return_url') ?? '');
      const form = (a: string, label: string): string =>
        `<form method="post" action="/payments/checkout/${escapeHtml(order.id)}/${a}"><input type="hidden" name="return_url" value="${returnUrl}"><button type="submit">${label}</button></form>`;
      html(
        res,
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fake checkout</title></head><body>` +
          `<h1>Fake payment provider</h1><p>Order ${escapeHtml(order.ref)}: ₹${(order.amount / 100).toFixed(2)}</p>` +
          `${form('pay', 'Pay')}${form('fail', 'Fail')}</body></html>`,
      );
      return;
    }
    if (method !== 'POST' || action === undefined) throw new HttpError(404, 'UNKNOWN_ROUTE');
    this.pay(order, order.ref, order.amount, action === 'pay' ? this.now().toISOString() : null);
    await this.flush();
    const returnUrl = (body as { return_url?: unknown } | null)?.return_url;
    if (typeof returnUrl === 'string' && /^https?:\/\//.test(returnUrl)) {
      res.writeHead(303, { location: returnUrl });
      res.end();
    } else {
      send(res, 200, this.orderView(order));
    }
  }

  private async linkPage(method: string, ref: string, res: ServerResponse): Promise<void> {
    const link = this.mustLink(ref);
    if (method === 'GET') {
      html(
        res,
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fake payment link</title></head><body>` +
          `<h1>Fake payment link</h1><p>${escapeHtml(link.ref)}: ₹${(link.amount / 100).toFixed(2)} (${link.status})</p>` +
          `<form method="post"><button type="submit">Pay</button></form></body></html>`,
      );
      return;
    }
    // Paying a cancelled or expired link is possible (money spec §5.3: overpayment tests).
    const payment: Payment = {
      id: this.nextId('pay'),
      order_id: null,
      link_ref: link.ref,
      ref: link.ref,
      amount: link.amount,
      status: 'captured',
      captured_at: this.now().toISOString(),
      error_code: null,
      refunded: 0,
    };
    this.payments.set(payment.id, payment);
    link.payment_ids.push(payment.id);
    if (link.status === 'open') link.status = 'paid';
    await this.emit('payment_link.paid', {
      ref: link.ref,
      payment_id: payment.id,
      amount: link.amount,
    });
    send(res, 200, this.linkView(link));
  }

  // --- webhooks --------------------------------------------------------------------------------------------------

  private pending: Promise<unknown>[] = [];

  private emit(type: string, payload: Record<string, unknown>): Promise<number | null> {
    const event = { id: this.nextId('evt'), type, created_at: this.now().toISOString(), payload };
    const raw = JSON.stringify(event);
    const webhook: SentWebhook = {
      id: event.id,
      type,
      body: raw,
      signature: signFakePaymentWebhook(raw, this.webhookSecret),
      deliveredStatus: null,
    };
    this.sent.push(webhook);
    const delivery = this.deliver(webhook);
    this.pending.push(delivery);
    return delivery;
  }

  /** Waits for webhooks already being delivered. */
  private async flush(): Promise<void> {
    const pending = this.pending;
    this.pending = [];
    await Promise.allSettled(pending);
  }

  private async deliver(webhook: SentWebhook): Promise<number | null> {
    if (this.webhookUrl === undefined) return null;
    try {
      const res = await fetch(this.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [FAKE_SIGNATURE_HEADER]: webhook.signature },
        body: webhook.body,
        signal: AbortSignal.timeout(10_000),
      });
      await res.arrayBuffer();
      webhook.deliveredStatus = res.status;
      return res.status;
    } catch {
      webhook.deliveredStatus = null;
      return null;
    }
  }

  private fail(res: ServerResponse, error: unknown): void {
    if (res.headersSent || res.destroyed) return;
    if (error instanceof HttpError) send(res, error.status, { error: { code: error.code } });
    else send(res, 500, { error: { code: 'SERVER_ERROR' } });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.min(MAX_DELAY_MS, Math.max(0, ms))));
}
