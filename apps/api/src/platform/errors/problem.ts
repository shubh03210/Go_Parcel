// Maps any thrown value to a problem+json body (architecture §9.1; platform spec §3.4).
import { HttpException } from '@nestjs/common';
import {
  ERROR_CODES,
  type ErrorCode,
  type ProblemDetails,
  type ProblemIssue,
  problemType,
} from '@goparcel/contracts';
import { ZodValidationException } from 'nestjs-zod';
import { DbUnavailableError } from '../db/errors.js';
import { DomainError } from './domain-error.js';

/** Statuses of framework errors (unknown route, bad JSON, …) → kernel codes. Other 4xx → VALIDATION_FAILED. */
const HTTP_STATUS_CODES: Readonly<Record<number, ErrorCode>> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
};

/** Path and rule of each Zod issue; the input value and the rule's internals are never copied. */
function zodIssues(exception: ZodValidationException): ProblemIssue[] {
  const error = exception.getZodError() as { issues?: unknown } | undefined;
  if (!Array.isArray(error?.issues)) return [];
  return error.issues.map((raw: unknown) => {
    const issue = raw as { path?: unknown; code?: unknown };
    const path = Array.isArray(issue.path) ? issue.path.map(String).join('.') : '';
    return { path, code: typeof issue.code === 'string' ? issue.code : 'invalid' };
  });
}

function classify(exception: unknown): {
  code: ErrorCode;
  errors?: ProblemIssue[];
  extra?: Readonly<Record<string, unknown>>;
} {
  if (exception instanceof DomainError) {
    return exception.extra === undefined
      ? { code: exception.code }
      : { code: exception.code, extra: exception.extra };
  }
  if (exception instanceof ZodValidationException) {
    return { code: 'VALIDATION_FAILED', errors: zodIssues(exception) };
  }
  if (exception instanceof DbUnavailableError) return { code: 'SERVICE_UNAVAILABLE' };
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const mapped = HTTP_STATUS_CODES[status];
    if (mapped !== undefined) return { code: mapped };
    return { code: status >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_FAILED' };
  }
  return { code: 'INTERNAL_ERROR' };
}

export function toProblem(exception: unknown, requestId: string | undefined): ProblemDetails {
  const { code, errors, extra } = classify(exception);
  const { status, title } = ERROR_CODES[code];
  return {
    // Extension members first, so they can never replace the standard ones.
    ...extra,
    type: problemType(code),
    title,
    status,
    code,
    requestId: requestId ?? null,
    ...(errors === undefined ? {} : { errors }),
  };
}
