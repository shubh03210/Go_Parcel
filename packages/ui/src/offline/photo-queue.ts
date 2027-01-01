// Evidence upload queue (custody spec §9.2, §12.1; arch §8.10 steps 1–3, §13.2).
//
// A captured photo is saved in IndexedDB, then uploaded: `POST …/evidence` (checksum, size, type, capturedAt) →
// PUT to the write-once storage URL → `POST …/evidence/{eid}/complete`, where the server reads the file back and
// checks it. It retries with backoff for `CFG-UPLOAD-RETRY-MINUTES` — a reload continues where it stopped — then the
// job is FAILED and the page shows "Photo upload failed" with a manual retry. Stored photos are deleted at once;
// failed ones after 24 h.
//
// Keys: a lost `create` or `complete` answer is retried with the same Idempotency-Key. A new upload URL needs a new
// `create` (the server discards the unverified object and issues a fresh URL; a replay of the old key would return
// the old URL), so each upload cycle has its own pair of keys.
import type { ApiClient } from '@goparcel/api-client';
import type { CapturedPhoto } from '../camera/photo.js';
import { type OfflineDb, STORES } from './db.js';
import {
  classifyAnswer,
  type QueueLocks,
  QUEUE_MAX_AGE_MS,
  type ServerAnswer,
} from './handover-queue.js';
import { timeoutSignal, toAnswer } from './sender.js';

export type EvidenceStage =
  'PACK_CONTENTS' | 'PACK_SEALED' | 'PICKUP' | 'DELIVERY' | 'RETURN' | 'EXCEPTION';

export type PhotoFailure =
  /** Retried for the whole `CFG-UPLOAD-RETRY-MINUTES` without success. */
  | 'TIMEOUT'
  /** The server refused these bytes (`CHECKSUM_MISMATCH` reason METADATA, TOO_LARGE, WRONG_TYPE): retake. */
  | 'METADATA'
  | 'TOO_LARGE'
  | 'WRONG_TYPE'
  /** Another deterministic refusal (problem code in `problemCode`). */
  | 'REJECTED';

export interface PhotoJob {
  readonly id: string;
  readonly deliveryId: string;
  readonly stage: EvidenceStage;
  /** The photo file (an ArrayBuffer, which every engine stores reliably in IndexedDB). */
  readonly bytes: ArrayBuffer;
  readonly contentType: CapturedPhoto['contentType'];
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly capturedAt: string;
  /** Device time (epoch ms): saved, retry deadline, next attempt. */
  readonly createdAt: number;
  readonly deadlineAt: number;
  readonly nextAttemptAt: number;
  readonly attempts: number;
  readonly status: 'PENDING' | 'FAILED';
  readonly failure?: PhotoFailure;
  readonly problemCode?: string;
  /** Keys of the current upload cycle. */
  readonly createKey: string;
  readonly completeKey?: string;
  readonly evidenceId?: string;
  readonly uploadUrl?: string;
  readonly uploadUrlExpiresAt?: number;
  readonly uploaded: boolean;
}

/** A job as the page sees it (no bytes, no upload URL). */
export type PhotoJobView = Pick<
  PhotoJob,
  | 'id'
  | 'deliveryId'
  | 'stage'
  | 'status'
  | 'failure'
  | 'problemCode'
  | 'attempts'
  | 'createdAt'
  | 'deadlineAt'
  | 'sizeBytes'
>;

/** The three upload calls; `createEvidenceApi` implements them with the API client and a plain `fetch`. */
export interface EvidenceApi {
  create(job: PhotoJob, idempotencyKey: string): Promise<ServerAnswer>;
  /** PUT to the storage URL; resolves with the HTTP status, throws on a network failure. */
  put(url: string, bytes: ArrayBuffer, contentType: string): Promise<number>;
  complete(job: PhotoJob & { evidenceId: string }, idempotencyKey: string): Promise<ServerAnswer>;
}

export function createEvidenceApi(
  api: ApiClient,
  fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init),
): EvidenceApi {
  return {
    async create(job, idempotencyKey) {
      const signal = timeoutSignal();
      return toAnswer(
        await api.POST('/api/v1/deliveries/{id}/evidence', {
          params: { path: { id: job.deliveryId } },
          headers: { 'Idempotency-Key': idempotencyKey },
          ...(signal === undefined ? {} : { signal }),
          body: {
            stage: job.stage,
            sha256: job.sha256,
            sizeBytes: job.sizeBytes,
            contentType: job.contentType,
            capturedAt: job.capturedAt,
          },
        }),
      );
    },
    async put(url, bytes, contentType) {
      // Straight to storage: no cookies and no Authorization header ever go to the storage host.
      const signal = timeoutSignal(60_000);
      const response = await fetchFn(url, {
        method: 'PUT',
        body: bytes,
        headers: { 'Content-Type': contentType, 'x-upsert': 'false' },
        credentials: 'omit',
        ...(signal === undefined ? {} : { signal }),
      });
      return response.status;
    },
    async complete(job, idempotencyKey) {
      const signal = timeoutSignal();
      return toAnswer(
        await api.POST('/api/v1/deliveries/{id}/evidence/{eid}/complete', {
          params: { path: { id: job.deliveryId, eid: job.evidenceId } },
          headers: { 'Idempotency-Key': idempotencyKey },
          ...(signal === undefined ? {} : { signal }),
        }),
      );
    },
  };
}

/**
 * The approved values of `CFG-PHOTO-MAX-KB` (800, PROPOSED) and `CFG-UPLOAD-RETRY-MINUTES` (10, CONFIRMED), custody
 * spec §22 (checked against the contracts config in the tests). The API does not publish these keys yet; the server
 * checks the size at `POST …/evidence` and keeps its own upload deadline, so a changed value is still enforced.
 */
export const PHOTO_MAX_KB_DEFAULT = 800;
export const UPLOAD_RETRY_MINUTES_DEFAULT = 10;

export interface PhotoQueueOptions {
  readonly db: OfflineDb;
  /** `CFG-PHOTO-MAX-KB` × 1024 (default `PHOTO_MAX_KB_DEFAULT`). */
  readonly maxBytes?: number;
  /** `CFG-UPLOAD-RETRY-MINUTES` in milliseconds (default `UPLOAD_RETRY_MINUTES_DEFAULT`). */
  readonly retryWindowMs?: number;
  readonly locks?: QueueLocks | undefined;
  readonly now?: () => number;
  readonly randomUUID?: () => string;
  /** 0 ≤ value < 1; backoff jitter (tests pass a constant). */
  readonly random?: () => number;
}

export interface PhotoRunReport {
  readonly stored: number;
  readonly failed: number;
  /** Jobs still PENDING. */
  readonly remaining: number;
  /** Earliest next attempt of a PENDING job (epoch ms), for the caller's timer. */
  readonly nextAttemptAt?: number;
}

export const PHOTO_LOCK = 'gp-photo-uploads';
const BACKOFF_BASE_MS = 2_000;
const BACKOFF_MAX_MS = 60_000;
const DETERMINISTIC_REASONS = new Set(['METADATA', 'TOO_LARGE', 'WRONG_TYPE']);

function view(job: PhotoJob): PhotoJobView {
  return {
    id: job.id,
    deliveryId: job.deliveryId,
    stage: job.stage,
    status: job.status,
    attempts: job.attempts,
    createdAt: job.createdAt,
    deadlineAt: job.deadlineAt,
    sizeBytes: job.sizeBytes,
    ...(job.failure === undefined ? {} : { failure: job.failure }),
    ...(job.problemCode === undefined ? {} : { problemCode: job.problemCode }),
  };
}

export class PhotoQueue {
  private readonly db: OfflineDb;
  private readonly maxBytes: number;
  private readonly retryWindowMs: number;
  private readonly locks: QueueLocks | undefined;
  private readonly now: () => number;
  private readonly uuid: () => string;
  private readonly random: () => number;

  constructor(options: PhotoQueueOptions) {
    this.db = options.db;
    this.maxBytes = options.maxBytes ?? PHOTO_MAX_KB_DEFAULT * 1024;
    this.retryWindowMs = options.retryWindowMs ?? UPLOAD_RETRY_MINUTES_DEFAULT * 60_000;
    this.locks = options.locks;
    this.now = options.now ?? Date.now;
    this.uuid = options.randomUUID ?? (() => globalThis.crypto.randomUUID());
    this.random = options.random ?? Math.random;
  }

  /** Saves a captured photo for upload; resolves with the job id. */
  async add(
    photo: CapturedPhoto,
    target: { deliveryId: string; stage: EvidenceStage },
  ): Promise<string> {
    if (photo.sizeBytes > this.maxBytes || photo.bytes.length !== photo.sizeBytes) {
      throw new Error('photo over the size limit');
    }
    const now = this.now();
    const job: PhotoJob = {
      id: this.uuid(),
      deliveryId: target.deliveryId,
      stage: target.stage,
      bytes: photo.bytes.slice().buffer,
      contentType: photo.contentType,
      sha256: photo.sha256,
      sizeBytes: photo.sizeBytes,
      capturedAt: photo.capturedAt,
      createdAt: now,
      deadlineAt: now + this.retryWindowMs,
      nextAttemptAt: now,
      attempts: 0,
      status: 'PENDING',
      createKey: this.uuid(),
      uploaded: false,
    };
    await this.db.put(STORES.photos, job);
    return job.id;
  }

  async list(): Promise<PhotoJobView[]> {
    const jobs = await this.db.all<PhotoJob>(STORES.photos);
    return jobs.sort((a, b) => a.createdAt - b.createdAt).map(view);
  }

  /** "Try again" after "Photo upload failed": a new retry window and a fresh upload cycle. */
  async retry(id: string): Promise<void> {
    const job = await this.db.get<PhotoJob>(STORES.photos, id);
    if (job === undefined) return;
    const now = this.now();
    await this.db.put(
      STORES.photos,
      this.newCycle({
        ...job,
        status: 'PENDING',
        attempts: 0,
        deadlineAt: now + this.retryWindowMs,
        nextAttemptAt: now,
      }),
    );
  }

  async discard(id: string): Promise<void> {
    await this.db.delete(STORES.photos, id);
  }

  /**
   * Works through the due PENDING jobs. `waitFor` holds back handover photos of stages whose code is still queued
   * (`deliveryId:stage`): the server takes a handover photo only after the verification (custody spec §9.1).
   */
  run(api: EvidenceApi, waitFor: ReadonlySet<string> = new Set()): Promise<PhotoRunReport> {
    const task = async (): Promise<PhotoRunReport> => {
      const now = this.now();
      let stored = 0;
      let failed = 0;
      for (const job of await this.db.all<PhotoJob>(STORES.photos)) {
        if (now - job.createdAt >= QUEUE_MAX_AGE_MS) {
          await this.db.delete(STORES.photos, job.id);
          continue;
        }
        if (job.status !== 'PENDING') continue;
        if (now >= job.deadlineAt) {
          await this.db.put(STORES.photos, { ...job, status: 'FAILED', failure: 'TIMEOUT' });
          failed++;
          continue;
        }
        if (job.nextAttemptAt > now || waitFor.has(`${job.deliveryId}:${job.stage}`)) continue;
        const result = await this.step(api, job);
        if (result === 'STORED') stored++;
        if (result === 'FAILED') failed++;
      }
      const left = (await this.db.all<PhotoJob>(STORES.photos)).filter(
        (j) => j.status === 'PENDING',
      );
      const next = left.length === 0 ? undefined : Math.min(...left.map((j) => j.nextAttemptAt));
      return {
        stored,
        failed,
        remaining: left.length,
        ...(next === undefined ? {} : { nextAttemptAt: next }),
      };
    };
    return this.locks === undefined ? task() : this.locks.request(PHOTO_LOCK, task);
  }

  private newCycle(job: PhotoJob): PhotoJob {
    const next: { -readonly [K in keyof PhotoJob]?: PhotoJob[K] } & Omit<
      PhotoJob,
      'createKey' | 'uploaded'
    > = { ...job };
    delete next.completeKey;
    delete next.evidenceId;
    delete next.uploadUrl;
    delete next.uploadUrlExpiresAt;
    delete next.failure;
    delete next.problemCode;
    return { ...next, createKey: this.uuid(), uploaded: false };
  }

  private backoff(job: PhotoJob): PhotoJob {
    const attempts = job.attempts + 1;
    const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (attempts - 1));
    // "Equal jitter": half fixed, half random, so many phones coming back online do not retry in step.
    const delay = ceiling / 2 + this.random() * (ceiling / 2);
    return { ...job, attempts, nextAttemptAt: this.now() + delay };
  }

  private async fail(job: PhotoJob, answer: ServerAnswer): Promise<'FAILED'> {
    const reason = answer.reason;
    const failure: PhotoFailure =
      answer.problemCode === 'CHECKSUM_MISMATCH' &&
      reason !== undefined &&
      DETERMINISTIC_REASONS.has(reason)
        ? (reason as PhotoFailure)
        : 'REJECTED';
    await this.db.put(STORES.photos, {
      ...job,
      status: 'FAILED',
      failure,
      ...(answer.problemCode === undefined ? {} : { problemCode: answer.problemCode }),
    });
    return 'FAILED';
  }

  private async later(job: PhotoJob): Promise<'PENDING'> {
    await this.db.put(STORES.photos, this.backoff(job));
    return 'PENDING';
  }

  private async step(api: EvidenceApi, start: PhotoJob): Promise<'STORED' | 'FAILED' | 'PENDING'> {
    let job = start;
    try {
      // 1. A write-once upload URL (reuses the stage's PENDING evidence row on the server).
      const urlUsable = job.uploadUrl !== undefined && (job.uploadUrlExpiresAt ?? 0) > this.now();
      if (job.evidenceId === undefined || (!job.uploaded && !urlUsable)) {
        if (job.uploadUrl !== undefined) job = this.newCycle(job);
        const answer = await api.create(job, job.createKey);
        const verdict = classifyAnswer(answer);
        if (verdict === 'REJECTED') {
          // The stage's verification may still be on its way (this phone's queue or the other party's).
          if (answer.problemCode === 'STATE_CONFLICT' && answer.currentStatus === 'NOT_VERIFIED')
            return await this.later(job);
          return await this.fail(job, answer);
        }
        if (verdict !== 'ACCEPTED') return await this.later(job);
        const body = answer.body as { evidenceId: string; uploadUrl: string; expiresAt: string };
        job = {
          ...job,
          evidenceId: body.evidenceId,
          uploadUrl: body.uploadUrl,
          uploadUrlExpiresAt: Date.parse(body.expiresAt),
          completeKey: this.uuid(),
          uploaded: false,
        };
        await this.db.put(STORES.photos, job);
      }
      const evidenceId = job.evidenceId;
      const uploadUrl = job.uploadUrl;
      if (evidenceId === undefined) return await this.later(job);
      // 2. The bytes. A 4xx may mean an earlier PUT landed and only its answer was lost: `complete` decides.
      if (!job.uploaded) {
        if (uploadUrl === undefined) return await this.later(this.newCycle(job));
        const status = await api.put(uploadUrl, job.bytes, job.contentType);
        if (status === 408 || status === 429 || status >= 500) return await this.later(job);
        job = { ...job, uploaded: true };
        await this.db.put(STORES.photos, job);
      }
      // 3. The server reads the file back and checks checksum, size, type and metadata.
      const answer = await api.complete({ ...job, evidenceId }, job.completeKey ?? job.createKey);
      const verdict = classifyAnswer(answer);
      if (verdict === 'ACCEPTED') {
        await this.db.delete(STORES.photos, job.id);
        return 'STORED';
      }
      if (verdict === 'REJECTED') {
        const reason = answer.reason;
        if (
          answer.problemCode === 'CHECKSUM_MISMATCH' &&
          (reason === undefined || !DETERMINISTIC_REASONS.has(reason))
        ) {
          // Missing or damaged in transit: a fresh URL and a new upload.
          return await this.later(this.newCycle(job));
        }
        return await this.fail(job, answer);
      }
      return await this.later(job);
    } catch {
      return await this.later(job);
    }
  }
}
