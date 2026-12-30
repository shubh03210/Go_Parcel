// Provider events and the reference lookups of the dispatcher (money spec §5.5; schema §6.1). Time is a parameter
// from the injected clock (platform spec §3.2).
import { defineSql } from '../../../../platform/db/index.js';

/** $1 id, $2 now, $3 provider, $4 event id, $5 event type, $6 encrypted payload, $7 refs. Empty result = duplicate. */
export const insertProviderEvent = defineSql<
  [string, Date, string, string, string, Buffer, string[]],
  { id: string }
>(`
  INSERT INTO app.pay_provider_event
    (id, created_at, provider, event_id, event_type, payload_enc, refs, signature_valid)
  VALUES ($1::uuid, $2::timestamptz, $3, $4, $5, $6, $7::text[], true)
  ON CONFLICT (provider, event_id) DO NOTHING
  RETURNING id::text`);

export const providerEvent = defineSql<
  [string],
  { id: string; provider: string; event_type: string; refs: string[]; processed_at: Date | null }
>(`
  SELECT id::text, provider, event_type, refs, processed_at
    FROM app.pay_provider_event WHERE id = $1::uuid`);

/** The one UPDATE the table allows (trigger `pay_provider_event_guard`). $1 id, $2 now. */
export const markProviderEventProcessed = defineSql<[string, Date]>(`
  UPDATE app.pay_provider_event SET processed_at = $2::timestamptz
   WHERE id = $1::uuid AND processed_at IS NULL`);

/** The rows a reference names, with their current reference (money spec §5.1). */
export const attemptRef = defineSql<[string], { id: string; ref: string; amount_paise: number }>(`
  SELECT id::text, provider_order_ref AS ref, amount_paise FROM app.pay_payment_attempt WHERE id = $1::uuid`);

export const refundRef = defineSql<[string], { id: string; ref: string }>(`
  SELECT id::text, ref FROM app.pay_refund WHERE id = $1::uuid`);

/** A release reference names the instruction by its current `ref` (P5-06a may widen this to earlier attempts). */
export const releaseInstructionByRef = defineSql<[string], { id: string; ref: string }>(`
  SELECT id::text, ref FROM app.pay_release_instruction WHERE ref = $1`);

export const releaseInstructionRef = defineSql<[string], { id: string; ref: string }>(`
  SELECT id::text, ref FROM app.pay_release_instruction WHERE id = $1::uuid`);

export const linkRef = defineSql<[string], { id: string; ref: string }>(`
  SELECT id::text, ref FROM app.pay_dues_payment_link WHERE id = $1::uuid`);
