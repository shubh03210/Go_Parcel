'use client';
// The interactive parts of the component preview: code entry, a loading button and the dialog.
import { Button, Dialog, DialogClose, DialogContent, DialogTrigger, OtpInput } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

export function CodeDemo() {
  const t = useTranslations();
  const [code, setCode] = useState('');
  const [done, setDone] = useState<string | undefined>();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-small text-muted">{t('preview.codeHint')}</p>
      <OtpInput
        value={code}
        onChange={(v) => {
          setCode(v);
          setDone(undefined);
        }}
        onComplete={setDone}
        label={t('common.codeLabel')}
        digitLabel={(n, total) => t('common.digitLabel', { n, total })}
      />
      <p
        data-testid="code-done"
        aria-live="polite"
        className="text-small font-semibold text-success-text"
      >
        {done === undefined ? '' : t('preview.codeDone', { code: done })}
      </p>
      <OtpInput
        value="12"
        onChange={() => undefined}
        label={t('common.codeLabel')}
        digitLabel={(n, total) => t('common.digitLabel', { n, total })}
        error={t('preview.codeWrong')}
        compact
      />
    </div>
  );
}

export function LoadingButtonDemo() {
  const t = useTranslations();
  return (
    <Button loading loadingText={t('common.pleaseWait')}>
      {t('preview.large')}
    </Button>
  );
}

export function DialogDemo() {
  const t = useTranslations();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">{t('preview.openDialog')}</Button>
      </DialogTrigger>
      <DialogContent
        title={t('preview.dialogTitle')}
        description={t('preview.dialogBody')}
        actions={
          <>
            <DialogClose asChild>
              <Button variant="danger" size="lg" fullWidth>
                {t('preview.yesCancel')}
              </Button>
            </DialogClose>
            <DialogClose asChild>
              <Button variant="outline" size="lg" fullWidth>
                {t('preview.keep')}
              </Button>
            </DialogClose>
          </>
        }
      />
    </Dialog>
  );
}
