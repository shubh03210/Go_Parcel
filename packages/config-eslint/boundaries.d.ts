// Types for boundaries.js (used by TypeScript tests that check the event-subscription registry).
export type ModuleName =
  | 'platform'
  | 'access'
  | 'money'
  | 'network'
  | 'shipments'
  | 'custody'
  | 'marketplace'
  | 'trust'
  | 'backoffice'
  | 'comms';

export declare const LAYER: Readonly<Record<ModuleName, number | 'C'>>;
export declare const KERNEL: 'platform';
export declare const MODULES: readonly string[];
export declare const MAY_CALL: Readonly<Record<string, readonly string[]>>;

export declare function canCall(from: string, to: string): boolean;
export declare function publisherOf(eventName: string): string;
export declare function canSubscribe(subscriber: string, eventName: string): boolean;

export interface Subscription {
  readonly module: string;
  readonly event: string;
  readonly handler: string;
}

/** One message per subscription that breaks the §6.3 rule. */
export declare function checkSubscriptions(subscriptions: readonly Subscription[]): string[];

export declare function boundaryRuleSet(): unknown;
