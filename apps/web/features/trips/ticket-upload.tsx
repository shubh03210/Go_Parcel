'use client';
// Ticket proof upload (App Flow §6.2 step 3, §6.3 "Upload new ticket"; TRIP-001 ticket input, TRIP-002; network spec
// §4.5): camera or file (D-16 does not apply to tickets) ⇢ POST /trips/:id/ticket → PUT to the signed URL →
// POST /trips/:id/ticket/:proofId/complete. Every ticket is checked by staff in Stage A (OCR stub).
import { Button, Input, StatusBadge, type BadgeTone } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { call } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { useMarketProblem } from '../data/problems';
import { putFile, sha256Hex, UPLOAD_MAX_BYTES, uploadTypeOf } from '../data/upload';
import { FormMessage, focusFirstInvalid } from '../data/ui';

type Ticket = Schemas['TripTicket'];

export const TICKET_TONE: Readonly<Record<Ticket['status'], BadgeTone>> = {
  PENDING: 'attention',
  VERIFIED: 'success',
  REJECTED: 'problem',
  NEEDS_REUPLOAD: 'problem',
};

export function TicketState({ ticket }: { ticket: Ticket | null }) {
  const t = useTranslations('trips');
  if (ticket === null || !ticket.uploaded) {
    return <StatusBadge tone="neutral">{t('ticket.none')}</StatusBadge>;
  }
  return (
    <span className="flex flex-col items-end gap-1">
      <StatusBadge tone={TICKET_TONE[ticket.status]}>
        {t(`ticket.status.${ticket.status}`)}
      </StatusBadge>
      {ticket.rejectReason !== null && (
        <span className="text-small text-danger-text">
          {t(`ticket.reason.${ticket.rejectReason}`)}
        </span>
      )}
    </span>
  );
}

export function TicketUpload({
  tripId,
  onUploaded,
}: {
  tripId: string;
  onUploaded: (status: Ticket['status']) => void;
}) {
  const t = useTranslations('trips');
  const tc = useTranslations('common');
  const problemText = useMarketProblem();
  const [file, setFile] = useState<File | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [message, setMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const type = file === undefined ? undefined : uploadTypeOf(file);
    if (file === undefined || type === undefined || file.size > UPLOAD_MAX_BYTES) {
      setError(t('ticket.errors.file'));
      focusFirstInvalid();
      return;
    }
    setError(undefined);
    setMessage(undefined);
    setBusy(true);
    const created = await call(
      api.POST('/api/v1/trips/{id}/ticket', {
        params: { path: { id: tripId } },
        body: { contentType: type, byteSize: file.size },
      }),
    );
    if (!created.ok) {
      setBusy(false);
      setMessage(problemText(created));
      return;
    }
    const sha256 = await sha256Hex(file);
    if (!(await putFile(created.data.upload, file))) {
      setBusy(false);
      setMessage(t('ticket.errors.upload'));
      return;
    }
    const done = await call(
      api.POST('/api/v1/trips/{id}/ticket/{proofId}/complete', {
        params: { path: { id: tripId, proofId: created.data.proofId } },
        body: { sha256 },
      }),
    );
    setBusy(false);
    if (done.ok) {
      setFile(undefined);
      onUploaded(done.data.ticketStatus);
    } else setMessage(problemText(done));
  };

  // A nested <form> is not allowed inside the wizard's form, so this is a group with its own button.
  return (
    <div className="flex flex-col gap-3" role="group" aria-label={t('ticket.title')}>
      <Input
        type="file"
        label={t('ticket.file')}
        hint={t('ticket.fileHint')}
        accept="image/jpeg,image/webp,application/pdf"
        error={error}
        className="[&_input]:py-2.5"
        onChange={(e) => {
          setFile(e.target.files?.[0]);
        }}
      />
      <FormMessage>{message}</FormMessage>
      <Button
        variant="secondary"
        loading={busy}
        loadingText={tc('pleaseWait')}
        onClick={() => void submit()}
        className="self-start"
      >
        {t('ticket.upload')}
      </Button>
    </div>
  );
}
