/**
 * A response decided before the handler's return value reaches Nest: a stored idempotent response (first
 * 4xx, or any replay). The HTTP filter writes it byte for byte, so a replay is identical to the original.
 */
export class StoredResponse extends Error {
  constructor(
    readonly status: number,
    /** The exact body text ('' for no body). */
    readonly body: string,
    /** True when this is a replay of an earlier request (`Idempotent-Replayed: true`). */
    readonly replayed: boolean,
  ) {
    super(`stored response ${String(status)}`);
    this.name = 'StoredResponse';
  }
}
