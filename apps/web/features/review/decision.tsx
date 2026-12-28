'use client';
// One staff decision (App Flow §11.2 pattern "command (reason required)"; Design Brief W16): a button that opens a
// confirmation with the consequence, a reason chosen from fixed codes (never free text, backoffice spec §10) and an
// optional note (≤ 500 characters, no personal data). Extra fields of a decision (KYC identity, a segment distance,
// the licence name confirmation) come as children with their own check. A failed decision stays in the dialog.
import { REVIEW_NOTE_MAX } from '@goparcel/contracts/backoffice';
import { Button, type ButtonVariant, Select, Textarea } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import type { Failure } from '../auth/call';
import { Confirm } from '../data/confirm';
import { FormMessage } from '../data/ui';
import { useReviewProblem } from './queue';

export interface ReasonOption {
  readonly value: string;
  readonly label: string;
}

export interface DecisionInput {
  readonly reason: string;
  readonly note?: string;
}

export function Decision({
  label,
  variant = 'outline',
  title,
  body,
  confirmLabel,
  confirmVariant = 'primary',
  reasons,
  check,
  submit,
  children,
  testId,
}: {
  label: string;
  variant?: ButtonVariant;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  confirmVariant?: ButtonVariant;
  reasons: readonly ReasonOption[];
  /** The extra fields' own check: false keeps the dialog open (the caller shows the field errors). */
  check?: () => boolean;
  /** Sends the decision; null when it succeeded. */
  submit: (input: DecisionInput) => Promise<Failure | null>;
  children?: ReactNode;
  testId?: string;
}) {
  const t = useTranslations('review.decision');
  const tc = useTranslations('common');
  const problemText = useReviewProblem();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(reasons.length === 1 ? (reasons[0]?.value ?? '') : '');
  const [note, setNote] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);

  const onOpenChange = (next: boolean): void => {
    setOpen(next);
    if (next) {
      setReason(reasons.length === 1 ? (reasons[0]?.value ?? '') : '');
      setNote('');
      setReasonError(undefined);
      setFailure(null);
    }
  };

  const send = async (): Promise<void> => {
    const extraOk = check === undefined ? true : check();
    if (reason === '') setReasonError(t('reasonRequired'));
    if (reason === '' || !extraOk) return;
    setBusy(true);
    const trimmed = note.trim();
    const result = await submit(trimmed === '' ? { reason } : { reason, note: trimmed });
    setBusy(false);
    if (result === null) setOpen(false);
    else setFailure(result);
  };

  return (
    <>
      <Button
        variant={variant}
        data-testid={testId}
        onClick={() => {
          onOpenChange(true);
        }}
      >
        {label}
      </Button>
      <Confirm
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        description={body}
        closeLabel={t('cancel')}
        action={
          <Button
            variant={confirmVariant}
            loading={busy}
            loadingText={tc('pleaseWait')}
            onClick={() => void send()}
          >
            {confirmLabel}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          {children}
          <Select
            label={t('reason')}
            value={reason}
            error={reasonError}
            onChange={(e) => {
              setReason(e.target.value);
              setReasonError(undefined);
            }}
          >
            {reasons.length > 1 && <option value="">{t('choose')}</option>}
            {reasons.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
          <Textarea
            label={t('note')}
            hint={t('noteHint')}
            rows={3}
            maxLength={REVIEW_NOTE_MAX}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
            }}
          />
          <FormMessage>{failure === null ? null : problemText(failure)}</FormMessage>
        </div>
      </Confirm>
    </>
  );
}
