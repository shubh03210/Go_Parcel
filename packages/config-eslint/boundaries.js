// Module boundaries of architecture §6.1 and §6.3 (AD-11). This file is the only place the layer table
// is written down in code. The dependency-cruiser rules (imports) and the event-subscription registry
// check are both generated from it, so the two can never disagree.

/** Layer of each enforced module (§6.1). `comms` is the consumer module (C), outside the numbering. */
export const LAYER = Object.freeze({
  platform: 0,
  access: 1,
  money: 2,
  network: 3,
  shipments: 4,
  custody: 5,
  marketplace: 6,
  trust: 7,
  backoffice: 8,
  comms: 'C',
});

/** The kernel. It lives in `src/platform/`, not `src/modules/`, and calls no module. */
export const KERNEL = 'platform';

/** The nine modules under `src/modules/`. */
export const MODULES = Object.freeze(Object.keys(LAYER).filter((m) => m !== KERNEL));

const BUSINESS = ['access', 'money', 'network', 'shipments', 'custody', 'marketplace', 'trust'];

/**
 * §6.3 "May call", copied row by row. This is an explicit allow-list, not "every lower layer":
 * for example network may not call money, and custody may not call money.
 * comms may call only the *read* contracts of every module (enforced at module level here; the
 * read/command split inside a module's contracts is defined by the module specifications).
 */
export const MAY_CALL = Object.freeze({
  access: ['platform'],
  money: ['platform', 'access'],
  network: ['platform', 'access'],
  shipments: ['platform', 'access', 'money', 'network'],
  custody: ['platform', 'access', 'network', 'shipments'],
  marketplace: ['platform', 'access', 'money', 'network', 'shipments', 'custody'],
  trust: ['platform', 'access', 'money', 'network', 'shipments', 'custody', 'marketplace'],
  backoffice: ['platform', ...BUSINESS],
  comms: ['platform', ...BUSINESS, 'backoffice'],
});

function assertKnown(name) {
  if (!(name in LAYER)) throw new Error(`Unknown module "${name}" (architecture §6.1)`);
}

/** May code in module `from` call the contracts of module `to`? A module may always call itself. */
export function canCall(from, to) {
  assertKnown(from);
  assertKnown(to);
  if (from === to) return true;
  if (from === KERNEL) return false;
  return MAY_CALL[from].includes(to);
}

/** The publishing module of an event named `<module>.<aggregate>.<fact>` (architecture §7.5). */
export function publisherOf(eventName) {
  const parts = eventName.split('.');
  if (parts.length < 3 || parts.some((p) => p === '')) {
    throw new Error(`Event name "${eventName}" is not <module>.<aggregate>.<fact>`);
  }
  const [publisher] = parts;
  assertKnown(publisher);
  return publisher;
}

/**
 * §6.3 events rule: a module may subscribe to events published by a lower layer or to its own events;
 * the consumer module (comms) may subscribe to every event.
 */
export function canSubscribe(subscriber, eventName) {
  assertKnown(subscriber);
  const publisher = publisherOf(eventName);
  if (subscriber === 'comms' || subscriber === publisher) return true;
  const sub = LAYER[subscriber];
  const pub = LAYER[publisher];
  return typeof sub === 'number' && typeof pub === 'number' && pub < sub;
}

/**
 * Registry check for a list of `{ module, event, handler }` subscriptions. Returns one message per
 * violation (empty when all are allowed). The kernel's handler registry (P1-05) feeds this.
 */
export function checkSubscriptions(subscriptions) {
  return subscriptions
    .filter((s) => !canSubscribe(s.module, s.event))
    .map(
      (s) =>
        `${s.module} (${String(LAYER[s.module])}) may not subscribe to ${s.event} ` +
        `(published by ${publisherOf(s.event)}, ${String(LAYER[publisherOf(s.event)])})` +
        (s.handler ? ` — handler ${s.handler}` : ''),
    );
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * dependency-cruiser rule set for one workspace, with paths relative to the workspace root.
 * Rules that name `src/modules` or `src/platform` only ever match in apps/api.
 */
export function boundaryRuleSet() {
  const forbidden = [
    {
      name: 'no-circular',
      comment: 'Circular imports hide layering mistakes and break Nest module initialisation.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-import-outside-workspace',
      comment:
        'Import other workspaces by package name (@goparcel/*), never by a relative path that ' +
        'leaves this app or package (architecture §5).',
      severity: 'error',
      from: {},
      to: {
        path: '^\\.\\./',
        dependencyTypesNot: [
          'aliased-workspace',
          'npm',
          'npm-dev',
          'npm-peer',
          'npm-optional',
          'npm-no-pkg',
          'npm-unknown',
        ],
      },
    },
    {
      name: 'platform-calls-no-module',
      comment: 'The kernel (L0) is below every module and may not import any of them (§6.3).',
      severity: 'error',
      from: { path: '^src/platform/' },
      to: { path: '^src/modules/' },
    },
    {
      name: 'only-contracts-across-modules',
      comment:
        'Another module may import only modules/<x>/contracts (§6.2 rule 1). Domain, application, ' +
        'infrastructure and http folders are private to their module.',
      severity: 'error',
      from: { path: '^src/modules/([^/]+)/' },
      to: {
        path: '^src/modules/[^/]+/',
        pathNot: ['^src/modules/$1/', '^src/modules/[^/]+/contracts/'],
      },
    },
    {
      name: 'http-process-never-loads-pg-boss',
      comment:
        'pg-boss is started only by the worker (architecture §7.5, TRD §3.3). Nothing reachable ' +
        'from the HTTP entry point may import it.',
      severity: 'error',
      from: { path: '^src/main\\.ts$' },
      to: { path: '(^|/)pg-boss(/|$)', reachable: true },
    },
  ];

  for (const mod of MODULES) {
    const allowed = [mod, ...MAY_CALL[mod].filter((m) => m !== KERNEL)];
    forbidden.push({
      name: `layer-${mod}`,
      comment: `${mod} (${String(LAYER[mod])}) may call only: ${MAY_CALL[mod].join(', ')} (architecture §6.3).`,
      severity: 'error',
      from: { path: `^src/modules/${esc(mod)}/` },
      to: { path: '^src/modules/[^/]+/', pathNot: allowed.map((m) => `^src/modules/${esc(m)}/`) },
    });
  }

  return { forbidden };
}
