// Where to go after a gate or a sign-in (App Flow §0.1 `returnTo`, §3.1, §3.3).

/** Only same-site paths are followed (no open redirect); the login and recovery pages are never targets. */
export function safeReturnTo(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined || value.length > 512) return undefined;
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return undefined;
  if (/^\/(login|recover|admin)(\/|\?|$)/.test(value)) return undefined;
  return value;
}

export function withReturnTo(path: string, returnTo: string | undefined): string {
  return returnTo === undefined ? path : `${path}?returnTo=${encodeURIComponent(returnTo)}`;
}

/** The current page, for `returnTo` (path and query). */
export function currentLocation(): string {
  return `${window.location.pathname}${window.location.search}`;
}

export interface SignedInShape {
  readonly status: string;
  readonly needsProfile: boolean;
}

/** App Flow §3.1 after a session is created (re-consent is shown by the gate on whatever page opens). */
export function destinationAfterSignIn(
  session: SignedInShape,
  returnTo: string | undefined,
): string {
  if (session.status === 'SUSPENDED') return '/account/status';
  if (session.status === 'PENDING_DELETION') return '/settings/privacy';
  if (session.needsProfile) return withReturnTo('/onboarding/profile', returnTo);
  return returnTo ?? '/home';
}

/** Client-side when the target is on this site; the provider's own page otherwise (real KYC, Stage P). */
export function goTo(url: string, push: (href: string) => void): void {
  if (url.startsWith('/') && !url.startsWith('//')) push(url);
  else window.location.assign(url);
}
