// Offline handover queue (custody spec §12.1; arch §8.9 "Offline queue" steps 1–2, §13.2; PD-27; OP-3).
//
// Every handover action the user takes — a code entry, the traveler's "Cash ₹X received" tap, "Handed over —
// waiting for network" — is written to IndexedDB first and then sent (the outbox pattern): a closed tab, a reload
// or a lost connection never loses it, and nothing on the device ever decides that a code is right. The queue:
// - sends in order: by first entry of each delivery stage, and inside a stage the cash tap first (OP-3: a cash or
//   COD handover needs the confirmation before the code), then a claim, then the code;
// - sends the same `Idempotency-Key` on every retry of an entry (the server keeps keys 24 h, platform spec §4);
// - deletes an entry on a server answer — a 2xx, or a deterministic 4xx, which it keeps as an outcome (without the
//   code) for the page to show — or when it is 24 h old (outcome EXPIRED);
// - keeps it on a network failure, 401 (sign in again), 408, 425, 429, 5xx and SERVICE_PAUSED, and retries.
// Flushes from every page and the service worker run one at a time (Web Locks), so the order holds across tabs.
import { sha256Hex } from '../sha256.js';
import { type OfflineDb, STORES } from './db.js';

export type HandoverStage = 'PICKUP' | 'DELIVERY' | 'RETURN';
export type CodeRoute = 'pickup' | 'deliver' | 'return-handover' | 'recipient-deliver';

/** What the page asks the queue to send. */
export type HandoverAction =
  | {
      readonly kind: 'code';
      readonly deliveryId: string;
      readonly route: CodeRoute;
      /** The 6-digit code typed by the user: the only secret the queue stores, until the server answers. */
      readonly code: string;
    }
  | {
      readonly kind: 'cash-received';
      readonly deliveryId: string;
      readonly stage: 'PICKUP' | 'DELIVERY';
    }
  | {
      readonly kind: 'handover-claim';
      readonly deliveryId: string;
      readonly stage: HandoverStage;
      /** The recipient's claim goes through the recipient link (`POST /recipient/{token}/handover-claim`). */
      readonly recipient?: boolean;
    };

interface EntryBase {
  /** Auto-increment key: the order of the user's actions, kept across reloads. */
  readonly seq: number;
  readonly deliveryId: string;
  readonly stage: HandoverStage;
  /** One UUID per action, reused on every retry. */
  readonly idempotencyKey: string;
  /** Device time (epoch ms) the action was saved; the entry is dropped 24 h later. */
  readonly createdAt: number;
  /** For recipient entries: SHA-256 of the recipient link token, never the token itself. */
  readonly recipientKey?: string;
  readonly attempts: number;
}

export type QueueEntry =
  | (EntryBase & {
      readonly kind: 'code';
      readonly route: CodeRoute;
      readonly code: string;
      readonly claimedAt: string;
    })
  | (EntryBase & { readonly kind: 'cash-received' })
  | (EntryBase & { readonly kind: 'handover-claim'; readonly claimedAt: string });

/** A queued entry as the page sees it: never the code. */
export type PendingEntry = Omit<EntryBase, 'recipientKey'> & {
  readonly kind: QueueEntry['kind'];
  readonly route?: CodeRoute;
  readonly recipient: boolean;
};

/** What the server said to an entry that the user must see, or that it expired unsent. Never the code. */
export interface QueueOutcome {
  readonly seq: number;
  readonly deliveryId: string;
  readonly stage: HandoverStage;
  readonly kind: QueueEntry['kind'];
  readonly route?: CodeRoute;
  readonly result: 'REJECTED' | 'EXPIRED';
  /** HTTP status of the refusal (REJECTED). */
  readonly status?: number;
  /** Problem code of the refusal, e.g. `CODE_INVALID`, `CODE_LOCKED`, `STATE_CONFLICT` (REJECTED). */
  readonly problemCode?: string;
  /** `CODE_INVALID` carries the attempts left. */
  readonly attemptsLeft?: number;
  /** Device time (epoch ms) of the answer. */
  readonly at: number;
}

/** The server's answer to one request. A network failure is a thrown error, not an answer. */
export interface ServerAnswer {
  readonly status: number;
  readonly problemCode?: string;
  readonly attemptsLeft?: number;
  /** `CHECKSUM_MISMATCH` carries `reason` (e.g. `METADATA`); `STATE_CONFLICT` may carry `currentStatus`. */
  readonly reason?: string;
  readonly currentStatus?: string;
  /** The response body of a 2xx (e.g. `HandoverResult`), for the page that is waiting on it. */
  readonly body?: unknown;
}

/** Sends one entry. `recipientToken` is given only for recipient entries, by the page that holds the link. */
export type HandoverSender = (
  entry: QueueEntry,
  context: { readonly recipientToken?: string },
) => Promise<ServerAnswer>;

export type AnswerClass = 'ACCEPTED' | 'REJECTED' | 'RETRY' | 'SIGNED_OUT';

/** Which answers end an entry (custody spec §12.1: 2xx or a deterministic 4xx) and which keep it for a retry. */
export function classifyAnswer(answer: ServerAnswer): AnswerClass {
  const { status } = answer;
  if (status >= 200 && status < 300) return 'ACCEPTED';
  if (status === 401) return 'SIGNED_OUT';
  if (status === 408 || status === 425 || status === 429 || status >= 500) return 'RETRY';
  if (answer.problemCode === 'SERVICE_PAUSED') return 'RETRY';
  if (status >= 400 && status < 500) return 'REJECTED';
  return 'RETRY';
}

/** The result of `submit`: the page shows success only for ACCEPTED. */
export type SubmitResult =
  | { readonly state: 'ACCEPTED'; readonly seq: number; readonly body: unknown }
  | { readonly state: 'REJECTED'; readonly seq: number; readonly outcome: QueueOutcome }
  /** Saved on the device; "Saved — will verify when you're back online" (never "correct"). */
  | { readonly state: 'QUEUED'; readonly seq: number };

export interface FlushOptions {
  readonly send: HandoverSender;
  /** The recipient page passes its link token, so it can send its own entries; others skip recipient entries. */
  readonly recipientToken?: string;
}

export interface FlushReport {
  readonly accepted: number;
  readonly rejected: number;
  readonly expired: number;
  /** Entries still waiting (network, 5xx, signed out, or another page's recipient entries). */
  readonly remaining: number;
  /** True when the last failure was the network, or a 401: retry when back online or signed in. */
  readonly offline: boolean;
  readonly signedOut: boolean;
}

/** The subset of the Web Locks API the queue needs (navigator.locks in pages and the service worker). */
export interface QueueLocks {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface HandoverQueueOptions {
  readonly db: OfflineDb;
  /** `navigator.locks`; without it flushes are serialised within this context only. */
  readonly locks?: QueueLocks | undefined;
  readonly now?: () => number;
  readonly randomUUID?: () => string;
  /** Change notices across tabs and the service worker; `null` turns them off (tests). */
  readonly channel?: BroadcastChannelLike | null;
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: () => void): void;
  removeEventListener(type: 'message', listener: () => void): void;
  close(): void;
}

/** Entries and outcomes older than this are deleted (arch §8.9 step 2; the server's idempotency window). */
export const QUEUE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const QUEUE_LOCK = 'gp-handover-queue';
export const QUEUE_CHANNEL = 'gp-handover-queue';

const ROUTE_STAGE: Readonly<Record<CodeRoute, HandoverStage>> = {
  pickup: 'PICKUP',
  deliver: 'DELIVERY',
  'return-handover': 'RETURN',
  'recipient-deliver': 'DELIVERY',
};

/** Inside a delivery stage: cash tap, then claim, then code (OP-3). */
const KIND_RANK: Readonly<Record<QueueEntry['kind'], number>> = {
  'cash-received': 0,
  'handover-claim': 1,
  code: 2,
};

const groupOf = (e: { deliveryId: string; stage: HandoverStage }): string =>
  `${e.deliveryId}:${e.stage}`;

/** The send order: groups by their first entry, inside a group by kind rank, then by `seq`. */
export function sendOrder(entries: readonly QueueEntry[]): QueueEntry[] {
  const first = new Map<string, number>();
  for (const e of entries) {
    const g = groupOf(e);
    first.set(g, Math.min(first.get(g) ?? Infinity, e.seq));
  }
  return [...entries].sort(
    (a, b) =>
      (first.get(groupOf(a)) ?? 0) - (first.get(groupOf(b)) ?? 0) ||
      KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
      a.seq - b.seq,
  );
}

function toPending(entry: QueueEntry): PendingEntry {
  return {
    seq: entry.seq,
    deliveryId: entry.deliveryId,
    stage: entry.stage,
    idempotencyKey: entry.idempotencyKey,
    createdAt: entry.createdAt,
    attempts: entry.attempts,
    kind: entry.kind,
    ...(entry.kind === 'code' ? { route: entry.route } : {}),
    recipient: entry.recipientKey !== undefined,
  };
}

/** A promise chain standing in for Web Locks where the browser has none. */
function localLocks(): QueueLocks {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request<T>(_name: string, callback: () => Promise<T>): Promise<T> {
      const run = tail.then(callback, callback);
      tail = run.catch(() => undefined);
      return run;
    },
  };
}

export class HandoverQueue {
  private readonly db: OfflineDb;
  private readonly locks: QueueLocks;
  private readonly now: () => number;
  private readonly uuid: () => string;
  private readonly channel: BroadcastChannelLike | null;
  private readonly listeners = new Set<() => void>();
  private readonly onMessage = (): void => {
    this.emit();
  };

  constructor(options: HandoverQueueOptions) {
    this.db = options.db;
    this.locks = options.locks ?? localLocks();
    this.now = options.now ?? Date.now;
    this.uuid = options.randomUUID ?? (() => globalThis.crypto.randomUUID());
    this.channel =
      options.channel !== undefined
        ? options.channel
        : typeof BroadcastChannel === 'undefined'
          ? null
          : new BroadcastChannel(QUEUE_CHANNEL);
    this.channel?.addEventListener('message', this.onMessage);
  }

  /** Called on every change, here or in another tab or the service worker. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.channel?.removeEventListener('message', this.onMessage);
    this.channel?.close();
    this.listeners.clear();
  }

  /**
   * Saves an action. A repeat of a waiting action is not saved twice: the same code for the same stage, the cash tap
   * of a stage, or a claim of a stage returns the waiting entry (so it keeps its key and its place).
   */
  async enqueue(action: HandoverAction, recipientToken?: string): Promise<number> {
    const recipient =
      action.kind === 'code'
        ? action.route === 'recipient-deliver'
        : action.kind === 'handover-claim' && action.recipient === true;
    if (recipient && recipientToken === undefined)
      throw new Error('a recipient entry needs the link token');
    const recipientKey =
      recipient && recipientToken !== undefined ? await sha256Hex(recipientToken) : undefined;
    const stage = action.kind === 'code' ? ROUTE_STAGE[action.route] : action.stage;
    const existing = (await this.db.all<QueueEntry>(STORES.queue)).find(
      (e) =>
        e.deliveryId === action.deliveryId &&
        e.stage === stage &&
        e.kind === action.kind &&
        e.recipientKey === recipientKey &&
        (action.kind !== 'code' ||
          (e.kind === 'code' && e.route === action.route && e.code === action.code)),
    );
    if (existing !== undefined) return existing.seq;
    const createdAt = this.now();
    const base = {
      deliveryId: action.deliveryId,
      stage,
      idempotencyKey: this.uuid(),
      createdAt,
      attempts: 0,
      ...(recipientKey === undefined ? {} : { recipientKey }),
    };
    const claimedAt = new Date(createdAt).toISOString();
    const record =
      action.kind === 'code'
        ? { ...base, kind: action.kind, route: action.route, code: action.code, claimedAt }
        : action.kind === 'handover-claim'
          ? { ...base, kind: action.kind, claimedAt }
          : { ...base, kind: action.kind };
    const seq = Number(await this.db.put(STORES.queue, record));
    this.changed();
    return seq;
  }

  /**
   * Saves the action, then tries to send it (with everything queued before it). The page shows success only for
   * ACCEPTED; QUEUED is "Saved — will verify when you're back online".
   */
  async submit(action: HandoverAction, options: FlushOptions): Promise<SubmitResult> {
    const seq = await this.enqueue(action, options.recipientToken);
    const answers = new Map<number, SubmitResult>();
    await this.flushWith(options, answers);
    return answers.get(seq) ?? { state: 'QUEUED', seq };
  }

  /** Sends everything that can be sent now, in order. Safe to call from any page or the service worker. */
  flush(options: FlushOptions): Promise<FlushReport> {
    return this.flushWith(options, new Map());
  }

  /** The entries still waiting, in send order, without codes. */
  async pending(): Promise<PendingEntry[]> {
    const live = (await this.db.all<QueueEntry>(STORES.queue)).filter(
      (e) => !this.expired(e.createdAt),
    );
    return sendOrder(live).map(toPending);
  }

  /** Refusals and expiries the page should show (newest last). */
  async outcomes(): Promise<QueueOutcome[]> {
    const all = await this.db.all<QueueOutcome>(STORES.outcomes);
    return all.filter((o) => !this.expired(o.at)).sort((a, b) => a.seq - b.seq);
  }

  /** The page has shown the outcome. */
  async dismissOutcome(seq: number): Promise<void> {
    await this.db.delete(STORES.outcomes, seq);
    this.changed();
  }

  /** Deletes entries and outcomes older than 24 h; an expired entry leaves an EXPIRED outcome. */
  async expire(): Promise<number> {
    const entries = await this.db.all<QueueEntry>(STORES.queue);
    const outcomes = await this.db.all<QueueOutcome>(STORES.outcomes);
    const stale = entries.filter((e) => this.expired(e.createdAt));
    const old = outcomes.filter((o) => this.expired(o.at));
    if (stale.length === 0 && old.length === 0) return 0;
    const at = this.now();
    await this.db.write([STORES.queue, STORES.outcomes], (tx) => {
      for (const o of old) tx.delete(STORES.outcomes, o.seq);
      for (const e of stale) {
        tx.delete(STORES.queue, e.seq);
        // An expiry report is useful only while it is itself younger than 24 h.
        if (!this.expired(e.createdAt + QUEUE_MAX_AGE_MS)) {
          tx.put(STORES.outcomes, {
            ...this.outcomeBase(e),
            result: 'EXPIRED',
            at,
          } satisfies QueueOutcome);
        }
      }
    });
    this.changed();
    return stale.length;
  }

  private expired(at: number): boolean {
    return this.now() - at >= QUEUE_MAX_AGE_MS;
  }

  private outcomeBase(
    e: QueueEntry,
  ): Pick<QueueOutcome, 'seq' | 'deliveryId' | 'stage' | 'kind' | 'route'> {
    return {
      seq: e.seq,
      deliveryId: e.deliveryId,
      stage: e.stage,
      kind: e.kind,
      ...(e.kind === 'code' ? { route: e.route } : {}),
    };
  }

  private flushWith(
    options: FlushOptions,
    answers: Map<number, SubmitResult>,
  ): Promise<FlushReport> {
    return this.locks.request(QUEUE_LOCK, async () => {
      const expired = await this.expire();
      const recipientKey =
        options.recipientToken === undefined ? undefined : await sha256Hex(options.recipientToken);
      const entries = sendOrder(await this.db.all<QueueEntry>(STORES.queue));
      const blocked = new Set<string>();
      let accepted = 0;
      let rejected = 0;
      let remaining = 0;
      let offline = false;
      let signedOut = false;
      let recipientSignedOut = false;
      for (const entry of entries) {
        const group = groupOf(entry);
        const isRecipient = entry.recipientKey !== undefined;
        const mine = !isRecipient || entry.recipientKey === recipientKey;
        // Offline, or this sender's session ended: nothing else of the same kind can go through either.
        const sessionEnded = isRecipient ? recipientSignedOut : signedOut;
        if (!mine || blocked.has(group) || offline || sessionEnded) {
          remaining++;
          continue;
        }
        let answer: ServerAnswer;
        try {
          await this.db.put(STORES.queue, { ...entry, attempts: entry.attempts + 1 });
          answer = await options.send(
            entry,
            isRecipient && options.recipientToken !== undefined
              ? { recipientToken: options.recipientToken }
              : {},
          );
        } catch {
          offline = true;
          remaining++;
          continue;
        }
        const verdict = classifyAnswer(answer);
        if (verdict === 'ACCEPTED') {
          await this.db.delete(STORES.queue, entry.seq);
          answers.set(entry.seq, { state: 'ACCEPTED', seq: entry.seq, body: answer.body });
          accepted++;
        } else if (verdict === 'REJECTED') {
          const outcome: QueueOutcome = {
            ...this.outcomeBase(entry),
            result: 'REJECTED',
            status: answer.status,
            ...(answer.problemCode === undefined ? {} : { problemCode: answer.problemCode }),
            ...(answer.attemptsLeft === undefined ? {} : { attemptsLeft: answer.attemptsLeft }),
            at: this.now(),
          };
          await this.db.write([STORES.queue, STORES.outcomes], (tx) => {
            tx.delete(STORES.queue, entry.seq);
            tx.put(STORES.outcomes, outcome);
          });
          answers.set(entry.seq, { state: 'REJECTED', seq: entry.seq, outcome });
          rejected++;
        } else {
          // Kept with its key. Later entries of the same stage wait, so the order holds (cash tap before code).
          blocked.add(group);
          if (verdict === 'SIGNED_OUT') {
            if (isRecipient) recipientSignedOut = true;
            else signedOut = true;
          }
          remaining++;
        }
        this.changed();
      }
      return {
        accepted,
        rejected,
        expired,
        remaining,
        offline,
        signedOut: signedOut || recipientSignedOut,
      };
    });
  }

  private changed(): void {
    this.emit();
    this.channel?.postMessage('changed');
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
