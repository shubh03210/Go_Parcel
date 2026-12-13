'use client';
// The signed-in user of the app shell (App Flow §2, §3.3). On first render it gets an access token from the
// refresh cookie (one refresh across tabs, access spec §5.2) and reads ⇢ GET /me; not logged in →
// /login?returnTo. `SessionGate` (session-gate.tsx) then applies the other gates before the page shows.
import { useRouter } from 'next/navigation';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { call } from '../auth/call';
import { api, ensureSession, type Me, onSignedOut, sessionState, signOut } from '../auth/client';
import { currentLocation, withReturnTo } from '../auth/navigation';

/** Current versions of the legal texts (contracts LEGAL_DOCUMENTS), for consents sent from the browser. */
export interface LegalVersions {
  readonly TERMS: string;
  readonly PRIVACY: string;
  readonly WHATSAPP: string;
  readonly KYC_PURPOSE: string;
}

interface SessionValue {
  readonly me: Me;
  readonly legal: LegalVersions;
  /** Replaces the user after a PATCH /me (its response is the GET /me body). */
  readonly setMe: (me: Me) => void;
  readonly reload: () => Promise<void>;
  /** ⇢ POST /auth/logout or /auth/logout-all, then leaves for `to`. */
  readonly logout: (everywhere: boolean, to: string) => Promise<boolean>;
}

const SessionContext = createContext<SessionValue | null>(null);

export type Load =
  { kind: 'loading' } | { kind: 'error'; status: number } | { kind: 'ready'; me: Me };

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (value === null) throw new Error('useSession outside UserSession');
  return value;
}

/** Same as useSession, or null while loading (banners render nothing until the user is known). */
export const useOptionalSession = (): SessionValue | null => useContext(SessionContext);

const LoadContext = createContext<{ load: Load; retry: () => void }>({
  load: { kind: 'loading' },
  retry: () => undefined,
});

export function UserSession({ legal, children }: { legal: LegalVersions; children: ReactNode }) {
  const router = useRouter();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const leaving = useRef(false);

  const toLogin = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    router.replace(withReturnTo('/login', currentLocation()));
  }, [router]);

  const reload = useCallback(async () => {
    if (!(await ensureSession('user'))) {
      if (sessionState('user') === 'signed-out') toLogin();
      else setLoad({ kind: 'error', status: 0 });
      return;
    }
    const result = await call(api.GET('/api/v1/me'));
    if (result.ok) setLoad({ kind: 'ready', me: result.data });
    else if (result.status === 401) toLogin();
    else setLoad({ kind: 'error', status: result.status });
  }, [toLogin]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reload sets state only after awaiting the API
    void reload();
    return onSignedOut('user', toLogin);
  }, [reload, toLogin]);

  const logout = useCallback(
    async (everywhere: boolean, to: string): Promise<boolean> => {
      const result = await call(
        everywhere ? api.POST('/api/v1/auth/logout-all') : api.POST('/api/v1/auth/logout'),
      );
      // 401: the session had already ended, which is what the user asked for.
      if (!result.ok && result.status !== 401) return false;
      leaving.current = true;
      signOut('user');
      router.replace(to);
      return true;
    },
    [router],
  );

  const value = useMemo<SessionValue | null>(
    () =>
      load.kind === 'ready'
        ? {
            me: load.me,
            legal,
            setMe: (me) => {
              setLoad({ kind: 'ready', me });
            },
            reload,
            logout,
          }
        : null,
    [load, legal, reload, logout],
  );

  const loadValue = useMemo(
    () => ({
      load,
      retry: () => {
        setLoad({ kind: 'loading' });
        void reload();
      },
    }),
    [load, reload],
  );

  return (
    <LoadContext.Provider value={loadValue}>
      <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
    </LoadContext.Provider>
  );
}

/** The loading state of the session, for SessionGate (session-gate.tsx). */
export const useSessionLoad = (): { load: Load; retry: () => void } => useContext(LoadContext);
