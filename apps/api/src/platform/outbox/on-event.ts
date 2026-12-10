// Event handler declarations (platform spec §5.3). `@OnEvent(name, { handler: '<module>.<name>' })` on a
// provider method subscribes it; the worker runs it once per event (plt_processed_event) on queue
// `<module>.<name>`. The registry is checked against the §6.3 subscription rule by a test.
import type { EventName, EventPayload } from '@goparcel/contracts';

export interface EventMeta {
  readonly eventId: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly requestId: string | null;
}

export type EventHandlerMethod<N extends EventName> = (
  payload: EventPayload<N>,
  meta: EventMeta,
) => Promise<void>;

export interface EventSubscription {
  readonly event: EventName;
  /** `<module>.<name>`; also the pg-boss queue name. */
  readonly handler: string;
  /** The subscribing module (`platform` or one of the nine modules). */
  readonly module: string;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- any provider class
  readonly target: Function;
  readonly method: string;
}

const HANDLER_NAME = /^[a-z]+\.[a-z][a-z0-9-]*$/;
const subscriptions: EventSubscription[] = [];

export function OnEvent(event: EventName, options: { handler: string }): MethodDecorator {
  if (!HANDLER_NAME.test(options.handler)) {
    throw new Error(`handler "${options.handler}" is not <module>.<name>`);
  }
  return (target, propertyKey) => {
    if (subscriptions.some((s) => s.handler === options.handler)) {
      throw new Error(`handler "${options.handler}" is declared twice`);
    }
    subscriptions.push({
      event,
      handler: options.handler,
      module: options.handler.split('.')[0] ?? '',
      target: target.constructor,
      method: String(propertyKey),
    });
  };
}

/** Every subscription declared by the classes loaded so far. */
export function eventSubscriptions(): readonly EventSubscription[] {
  return [...subscriptions];
}

/** The handler names (queues) subscribed to one event. */
export function handlersOf(event: string): string[] {
  return subscriptions.filter((s) => s.event === event).map((s) => s.handler);
}
