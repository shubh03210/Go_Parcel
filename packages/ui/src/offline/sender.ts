// Sends queue entries and evidence steps through the generated API client (custody spec §14). The client is the
// page's session client (Bearer token in memory, refresh under the shared Web Lock) or, on the recipient page, a
// plain client (the `gp_rs` session cookie). Every call carries the entry's own Idempotency-Key.
import type { ApiClient } from '@goparcel/api-client';
import type { HandoverSender, QueueEntry, ServerAnswer } from './handover-queue.js';

/** A request still running after this long is treated as a network failure (kept, retried). */
export const SEND_TIMEOUT_MS = 20_000;

interface FetchResult {
  readonly data?: unknown;
  readonly error?: unknown;
  readonly response: Response;
}

/** The answer of an openapi-fetch call: status, problem code and (for `CODE_INVALID`) attempts left. */
export function toAnswer(result: FetchResult): ServerAnswer {
  const { status } = result.response;
  if (result.error === undefined || result.error === null) return { status, body: result.data };
  const problem = typeof result.error === 'object' ? (result.error as Record<string, unknown>) : {};
  return {
    status,
    ...(typeof problem['code'] === 'string' ? { problemCode: problem['code'] } : {}),
    ...(typeof problem['attemptsLeft'] === 'number'
      ? { attemptsLeft: problem['attemptsLeft'] }
      : {}),
    ...(typeof problem['reason'] === 'string' ? { reason: problem['reason'] } : {}),
    ...(typeof problem['currentStatus'] === 'string'
      ? { currentStatus: problem['currentStatus'] }
      : {}),
  };
}

export function timeoutSignal(ms: number = SEND_TIMEOUT_MS): AbortSignal | undefined {
  return typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}

/** The sender the queue uses: one API call per entry. */
export function createHandoverSender(
  api: ApiClient,
  timeoutMs: number = SEND_TIMEOUT_MS,
): HandoverSender {
  return async (entry: QueueEntry, context): Promise<ServerAnswer> => {
    const signal = timeoutSignal(timeoutMs);
    const init = {
      headers: { 'Idempotency-Key': entry.idempotencyKey },
      ...(signal === undefined ? {} : { signal }),
    };
    const id = { path: { id: entry.deliveryId } };
    switch (entry.kind) {
      case 'cash-received': {
        // Cash is confirmed at pickup (cash) or delivery (COD) only; enqueue never saves another stage.
        if (entry.stage === 'RETURN') return { status: 400, problemCode: 'VALIDATION_FAILED' };
        const stage = entry.stage;
        return toAnswer(
          await api.POST('/api/v1/deliveries/{id}/cash-received', {
            ...init,
            params: id,
            body: { stage },
          }),
        );
      }
      case 'handover-claim': {
        if (entry.recipientKey !== undefined) {
          return toAnswer(
            await api.POST('/api/v1/recipient/{token}/handover-claim', {
              ...init,
              params: { path: { token: recipientToken(context) } },
              body: { claimedAt: entry.claimedAt },
            }),
          );
        }
        return toAnswer(
          await api.POST('/api/v1/deliveries/{id}/handover-claim', {
            ...init,
            params: id,
            body: { stage: entry.stage, claimedAt: entry.claimedAt },
          }),
        );
      }
      case 'code': {
        const body = { code: entry.code, claimedAt: entry.claimedAt };
        switch (entry.route) {
          case 'pickup':
            return toAnswer(
              await api.POST('/api/v1/deliveries/{id}/pickup', { ...init, params: id, body }),
            );
          case 'deliver':
            return toAnswer(
              await api.POST('/api/v1/deliveries/{id}/deliver', { ...init, params: id, body }),
            );
          case 'return-handover':
            return toAnswer(
              await api.POST('/api/v1/deliveries/{id}/return-handover', {
                ...init,
                params: id,
                body,
              }),
            );
          case 'recipient-deliver':
            return toAnswer(
              await api.POST('/api/v1/recipient/{token}/deliver', {
                ...init,
                params: { path: { token: recipientToken(context) } },
                body,
              }),
            );
        }
      }
    }
  };
}

function recipientToken(context: { readonly recipientToken?: string }): string {
  if (context.recipientToken === undefined)
    throw new Error('recipient entry without the link token');
  return context.recipientToken;
}
