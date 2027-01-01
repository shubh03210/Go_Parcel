// @goparcel/ui/offline — the offline handover queue and the evidence upload queue (custody spec §12.1). A separate
// entry point without React, used by the handover pages and by the service worker (170 KB per-route budget).
export {
  OFFLINE_DB_NAME,
  type OfflineDb,
  openOfflineDb,
  requestPersistentStorage,
  STORES,
} from './db.js';
export {
  type AnswerClass,
  type BroadcastChannelLike,
  classifyAnswer,
  type CodeRoute,
  type FlushOptions,
  type FlushReport,
  type HandoverAction,
  HandoverQueue,
  type HandoverQueueOptions,
  type HandoverSender,
  type HandoverStage,
  type PendingEntry,
  QUEUE_CHANNEL,
  QUEUE_LOCK,
  QUEUE_MAX_AGE_MS,
  type QueueEntry,
  type QueueLocks,
  type QueueOutcome,
  sendOrder,
  type ServerAnswer,
  type SubmitResult,
} from './handover-queue.js';
export {
  createEvidenceApi,
  type EvidenceApi,
  type EvidenceStage,
  PHOTO_LOCK,
  PHOTO_MAX_KB_DEFAULT,
  type PhotoFailure,
  type PhotoJob,
  type PhotoJobView,
  PhotoQueue,
  type PhotoQueueOptions,
  type PhotoRunReport,
  UPLOAD_RETRY_MINUTES_DEFAULT,
} from './photo-queue.js';
export { createHandoverSender, SEND_TIMEOUT_MS, toAnswer } from './sender.js';
export {
  type ForegroundSyncOptions,
  flushOffline,
  OFFLINE_SYNC_TAG,
  type OfflineFlushOptions,
  type OfflineFlushReport,
  offlineSyncListener,
  requestBackgroundSync,
  startForegroundSync,
  type SyncEventLike,
} from './sync.js';
