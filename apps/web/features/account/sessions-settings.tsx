'use client';
// /settings/sessions (App Flow §8, AUTH-003): log out here (⇢ POST /auth/logout → `/`), or **Log out of all
// devices** ▣ (⇢ POST /auth/logout-all → /login).
import {
  Banner,
  Button,
  Card,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTrigger,
} from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useProblemText } from '../auth/problem-text';
import { useSession } from './session';

export function SessionsSettings() {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const problemText = useProblemText();
  const { logout } = useSession();
  const [busy, setBusy] = useState<'one' | 'all' | undefined>();
  const [error, setError] = useState<string | undefined>();

  const run = async (everywhere: boolean): Promise<void> => {
    setBusy(everywhere ? 'all' : 'one');
    setError(undefined);
    const ok = await logout(everywhere, everywhere ? '/login' : '/');
    if (!ok) {
      setBusy(undefined);
      setError(problemText({ ok: false, problem: undefined, status: 0, retryAfter: undefined }));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <h2 className="text-h3">{t('thisDevice')}</h2>
        <p className="text-body text-muted">{t('thisDeviceBody')}</p>
        <Button
          variant="outline"
          loading={busy === 'one'}
          loadingText={tc('pleaseWait')}
          disabled={busy !== undefined}
          onClick={() => void run(false)}
        >
          {t('logOut')}
        </Button>
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="text-h3">{t('allDevices')}</h2>
        <p className="text-body text-muted">{t('allDevicesBody')}</p>
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="danger" disabled={busy !== undefined}>
              {t('logOutAll')}
            </Button>
          </DialogTrigger>
          <DialogContent
            title={t('logOutAllConfirmTitle')}
            description={t('logOutAllConfirmBody')}
            actions={
              <>
                <Button
                  variant="danger"
                  loading={busy === 'all'}
                  loadingText={tc('pleaseWait')}
                  onClick={() => void run(true)}
                >
                  {t('logOutAllConfirm')}
                </Button>
                <DialogClose asChild>
                  <Button variant="outline">{t('cancel')}</Button>
                </DialogClose>
              </>
            }
          />
        </Dialog>
      </Card>
      {error !== undefined && (
        <Banner tone="error" live>
          {error}
        </Banner>
      )}
    </div>
  );
}
