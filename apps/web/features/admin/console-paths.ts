// The console's top-level pages on the admin host (App Flow §11.1), without the menu's icons so proxy.ts can
// import it: unknown console paths are answered 404 there, because the console pages render only after the
// client-side staff session check (staff-gate.tsx) and could not set the status themselves.
export const CONSOLE_SECTION_SLUGS = [
  'kyc',
  'tickets',
  'routes',
  'deliveries',
  'trips',
  'parcels',
  'cancellation-reviews',
  'disputes',
  'custody',
  'risk',
  'users',
  'support',
  'finance',
  'switches',
  'approvals',
  'staff',
] as const;

export type ConsoleSection = (typeof CONSOLE_SECTION_SLUGS)[number];

/** First path segments the admin host serves: the dashboard (''), staff sign-in and the sections. */
export const ADMIN_HOST_PAGES: ReadonlySet<string> = new Set([
  '',
  'login',
  ...CONSOLE_SECTION_SLUGS,
]);
