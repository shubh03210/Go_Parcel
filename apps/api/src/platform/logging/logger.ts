// Kernel logging (platform spec §9.1): pino, JSON lines on stdout. Every line inside a request or job carries
// requestId, actorType and a pseudonymous actor id (HMAC with the PSEUDONYM key; never the raw id). Fields
// on the redaction list and recipient tokens never reach the output (redact.ts).
import type { LoggerService } from '@nestjs/common';
import pino, { type DestinationStream, type Logger as Pino } from 'pino';
import type { LogLevel } from '@goparcel/contracts';
import { RequestContext } from '../request/request-context.js';
import { redact, redactString } from './redact.js';

export type Service = 'api' | 'worker';

export interface LoggerOptions {
  readonly service: Service;
  readonly level?: LogLevel;
  /** Tests capture the output; default stdout. */
  readonly destination?: DestinationStream;
}

/** Turns an actor id into its log pseudonym; set once crypto is available (LoggingModule). */
type Pseudonymizer = (actorId: string) => string;
let pseudonymize: Pseudonymizer | undefined;

export function setPseudonymizer(fn: Pseudonymizer | undefined): void {
  pseudonymize = fn;
}

function contextFields(merge: object): Record<string, string> {
  const ctx = RequestContext.current();
  if (ctx === undefined) return {};
  const fields: Record<string, string> = {};
  // A line that names its request explicitly (the request log) keeps that value.
  if (!('requestId' in merge)) fields['requestId'] = ctx.requestId;
  if (ctx.actor !== undefined) {
    fields['actorType'] = ctx.actor.type;
    // Without the key the actor stays anonymous rather than logged in clear.
    if (pseudonymize !== undefined) fields['actor'] = pseudonymize(ctx.actor.id);
  }
  return fields;
}

export function createLogger(options: LoggerOptions): Pino {
  return pino(
    {
      level: options.level ?? 'info',
      base: { service: options.service },
      messageKey: 'msg',
      timestamp: pino.stdTimeFunctions.isoTime,
      mixin: (merge) => contextFields(merge),
      formatters: {
        level: (label) => ({ level: label }),
        log: (object) => redact(object) as Record<string, unknown>,
      },
      hooks: {
        // Messages and string arguments lose recipient tokens too.
        logMethod(args, method) {
          const cleaned = args.map((a: unknown) => (typeof a === 'string' ? redactString(a) : a));
          method.apply(this, cleaned as Parameters<typeof method>);
        },
      },
    },
    options.destination ?? pino.destination({ dest: 1, sync: false }),
  );
}

/** Nest's logger interface over pino: `Logger.log(msg, context)` → `{"context": …, "msg": …}`. */
export class PinoNestLogger implements LoggerService {
  constructor(private readonly pino: Pino) {}

  log(message: unknown, ...params: unknown[]): void {
    this.write('info', message, params);
  }

  error(message: unknown, ...params: unknown[]): void {
    // Nest passes (message, stack?, context?).
    const strings = params.filter((p): p is string => typeof p === 'string');
    const context = strings.length > 0 ? strings[strings.length - 1] : undefined;
    const stack = strings.length > 1 ? strings[0] : undefined;
    if (message instanceof Error) {
      this.pino.error(
        { err: message, ...(context === undefined ? {} : { context }) },
        message.message,
      );
      return;
    }
    const fields = {
      ...(context === undefined ? {} : { context }),
      ...(stack === undefined ? {} : { stack }),
    };
    // A plain object is a structured line, as in `write`.
    if (typeof message === 'object' && message !== null && !Array.isArray(message)) {
      this.pino.error({ ...fields, ...(message as Record<string, unknown>) });
      return;
    }
    this.pino.error(fields, String(message));
  }

  warn(message: unknown, ...params: unknown[]): void {
    this.write('warn', message, params);
  }

  debug(message: unknown, ...params: unknown[]): void {
    this.write('debug', message, params);
  }

  verbose(message: unknown, ...params: unknown[]): void {
    this.write('trace', message, params);
  }

  fatal(message: unknown, ...params: unknown[]): void {
    this.write('fatal', message, params);
  }

  private write(
    level: 'info' | 'warn' | 'debug' | 'trace' | 'fatal',
    message: unknown,
    params: unknown[],
  ): void {
    const last = params[params.length - 1];
    const context = typeof last === 'string' ? last : undefined;
    const fields = context === undefined ? {} : { context };
    // A plain object is a structured line: its fields go to the top level (`msg` is the message).
    if (typeof message === 'object' && message !== null && !Array.isArray(message)) {
      this.pino[level]({ ...fields, ...(message as Record<string, unknown>) });
      return;
    }
    this.pino[level](fields, String(message));
  }
}
