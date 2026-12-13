'use client';
// Staff session for the console pages (ADMIN-001; access spec §6.2, §11.2): a staff access token from the staff
// refresh cookie (`gp_srt`, admin host only), then ⇢ GET /admin/me. No session → /login on the admin host.
// The shell renders no data before this resolves.
import { Button } from '@goparcel/ui';
import { LogOut } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { call } from '../auth/call';
import { api, ensureSession, onSignedOut, type Schemas, signOut } from '../auth/client';

type StaffMe = Schemas['StaffMe'];

const StaffContext = createContext<StaffMe | null>(null);

export function StaffGate({ children }: { children: ReactNode }) {
  const t = useTranslations('staffLogin');
  const router = useRouter();
  const [staff, setStaff] = useState<StaffMe | null>(null);
  const [failed, setFailed] = useState(false);
  const leaving = useRef(false);

  useEffect(() => {
    const toLogin = (): void => {
      if (leaving.current) return;
      leaving.current = true;
      router.replace('/login');
    };
    const stop = onSignedOut('staff', toLogin);
    void (async () => {
      if (!(await ensureSession('staff'))) {
        toLogin();
        return;
      }
      const result = await call(api.GET('/api/v1/admin/me'));
      if (result.ok) setStaff(result.data);
      else if (result.status === 401) toLogin();
      else setFailed(true);
    })();
    return stop;
  }, [router]);

  if (staff === null) {
    return (
      <main id="content" className="flex min-h-dvh items-center justify-center p-6">
        <p role="status" className="text-body text-muted">
          {failed ? t('loadFailed') : t('checking')}
        </p>
      </main>
    );
  }
  return <StaffContext.Provider value={staff}>{children}</StaffContext.Provider>;
}

export function StaffAccount() {
  const t = useTranslations('staffLogin');
  const router = useRouter();
  const staff = useContext(StaffContext);
  const [busy, setBusy] = useState(false);
  if (staff === null) return null;
  const logout = async (): Promise<void> => {
    setBusy(true);
    await call(api.POST('/api/v1/admin/auth/logout'));
    signOut('staff');
    router.replace('/login');
  };
  return (
    <div className="ml-auto flex items-center gap-3">
      <span
        className="hidden text-small font-semibold text-dark sm:inline"
        data-testid="staff-name"
      >
        {staff.name}
      </span>
      <Button
        variant="outline"
        size="sm"
        icon={<LogOut aria-hidden="true" className="size-4" />}
        disabled={busy}
        onClick={() => void logout()}
      >
        {t('logOut')}
      </Button>
    </div>
  );
}
