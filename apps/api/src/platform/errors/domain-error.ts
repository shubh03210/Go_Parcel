import type { ErrorCode } from '@goparcel/contracts';

/**
 * A deterministic business error (4xx): the use case refuses the command. Thrown by modules with a code
 * from packages/contracts; the HTTP layer turns it into problem+json (platform spec §3.4).
 * `extra` may carry only safe, non-personal fields listed with the code in contracts.
 */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly extra: Readonly<Record<string, unknown>> | undefined;

  constructor(code: ErrorCode, extra?: Readonly<Record<string, unknown>>) {
    super(code);
    this.name = 'DomainError';
    this.code = code;
    this.extra = extra;
  }
}
