// The one session client of this browser tab (packages/api-client/src/session.ts): access tokens in memory,
// refresh serialised across tabs with navigator.locks (access spec §5.2). Every API call of the web app goes
// through `api`. (During server rendering the module is evaluated too, but nothing calls it there.)
import {
  type Audience,
  type components,
  createSessionClient,
  type SessionState,
} from '@goparcel/api-client';

export type Schemas = components['schemas'];
export type Me = Schemas['Me'];
export type Problem = Schemas['Problem'];

const session = createSessionClient({
  locks: typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : undefined,
});

export const api = session.api;

/**
 * A hint (not a credential) that this browser had a user session: `/` then goes to /home and `/login` tries
 * a refresh. Cleared whenever the user session ends. Same key in signed-in-redirect.tsx.
 */
const SIGNED_IN_HINT = 'gp_signed_in';

session.subscribe((audience, state) => {
  if (audience === 'user' && state === 'signed-out') setHint(false);
});

export function signIn(
  audience: Audience,
  token: { accessToken: string; expiresAt: string },
): void {
  session.signIn(audience, token);
  if (audience === 'user') setHint(true);
}

export const signOut = (audience: Audience): void => {
  session.signOut(audience);
};

export const ensureSession = (audience: Audience): Promise<boolean> => session.ensure(audience);

export const sessionState = (audience: Audience): SessionState => session.state(audience);

/** Calls back when the audience's session ends (refresh refused, revoked elsewhere). */
export function onSignedOut(audience: Audience, callback: () => void): () => void {
  return session.subscribe((which, state) => {
    if (which === audience && state === 'signed-out') callback();
  });
}

export function hadSession(): boolean {
  try {
    return localStorage.getItem(SIGNED_IN_HINT) === '1';
  } catch {
    return false;
  }
}

function setHint(on: boolean): void {
  try {
    if (on) localStorage.setItem(SIGNED_IN_HINT, '1');
    else localStorage.removeItem(SIGNED_IN_HINT);
  } catch {
    // Storage may be blocked; the hint is only a shortcut.
  }
}
