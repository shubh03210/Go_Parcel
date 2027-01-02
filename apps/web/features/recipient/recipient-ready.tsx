'use client';
// The recipient page after the OTP (App Flow §7; custody spec §10, §10.7; P6-09): delivery status (before / after the
// reveal), codes after a tap, COD cash confirmation, delivered with the photo, and "Report a problem". Loaded only once
// the OTP is verified (next/dynamic from recipient.tsx), so the first load of /r/:token — the OTP gate — stays within
// the 170 KB budget (TD-13) and the offline queue and code step are fetched only by a verified recipient.
import { createApiClient } from '@goparcel/api-client';
import { Button, Card, Select, StatusBadge, Textarea } from '@goparcel/ui';
import { CheckCircle2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { call, type Failure } from '../auth/call';
import type { Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { CodeStep } from '../handover/code-entry';
import { useOfflineQueue, useReadAgainWhenSettled } from '../handover/offline-queue';
import { Done, retryable, useHandoverProblem } from '../handover/shared';

type View = Schemas['RecipientView'];
type Delivery = NonNullable<View['delivery']>;
type ReportType = Schemas['RecipientReportRequest']['type'];

/** Same-origin `/api/v1`, cookies only (no Authorization header, no session refresh). */
const client = createApiClient();

const key = (): string => crypto.randomUUID();
/** The recipient's outbox entries carry this fixed delivery id (the page never learns the real id). */
const RECIPIENT_ENTRY = 'recipient';

export default function Ready({
  token,
  view,
  delivery,
  reload,
}: {
  token: string;
  view: View;
  delivery: Delivery;
  reload: () => void;
}) {
  const t = useTranslations('recipient');
  const f = useFormat();
  // The recipient's entries carry the fixed delivery id 'recipient' (the page never learns the real id); naming it
  // here lets the page read (and clear) the late answer to a saved code.
  const queue = useOfflineQueue(client, RECIPIENT_ENTRY, {}, token);
  const [showCodes, setShowCodes] = useState(false);
  const [delivered, setDelivered] = useState(false);
  const sender = view.sender?.firstName ?? t('theSender');
  const { stage } = delivery;
  const isDelivered = delivered || delivery.status === 'DELIVERED';
  const open = delivery.status === 'IN_TRANSIT' || delivery.status === 'PENDING_PICKUP';
  const waiting = queue.pending.some((e) => e.kind === 'code' && e.route === 'recipient-deliver');
  const outcome = queue.outcomes.find((o) => o.route === 'recipient-deliver');
  useReadAgainWhenSettled(queue.settled, reload);

  return (
    <>
      <h1 className="text-h1">{t('parcelFrom', { name: sender })}</h1>
      {isDelivered ? (
        <Done title={t('delivered')}>
          {delivery.deliveredAt !== null &&
            t('deliveredAt', { time: f.dateTime(delivery.deliveredAt) })}
        </Done>
      ) : (
        <p>
          <StatusBadge tone="active">{t(`status.${delivery.status}`)}</StatusBadge>
        </p>
      )}
      {isDelivered && delivery.deliveryPhotoUrl !== undefined && (
        // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL, never optimised or cached
        <img
          src={delivery.deliveryPhotoUrl}
          alt={t('deliveryPhotoAlt')}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="aspect-[3/4] w-full rounded-card bg-bg object-cover"
        />
      )}
      {!isDelivered && (
        <Card className="flex flex-col gap-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-body">
            <dt className="text-muted">{t('where')}</dt>
            <dd className="text-right font-semibold break-words">{stage.stopName}</dd>
            <dt className="text-muted">{t('expected')}</dt>
            <dd className="text-right font-semibold tabular-nums">
              {f.dateTime(stage.stopTime ?? stage.expectedArrivalAt)}
            </dd>
            {stage.revealed && delivery.seat !== undefined && (
              <>
                <dt className="text-muted">{t('seat')}</dt>
                <dd className="text-right font-semibold" data-testid="recipient-seat">
                  {[delivery.seat.coach, delivery.seat.seat, delivery.seat.seatPosition]
                    .filter(Boolean)
                    .join(' · ')}
                </dd>
              </>
            )}
            {stage.revealed && delivery.meetingPoint !== undefined && (
              <>
                <dt className="text-muted">{t('meetingPoint')}</dt>
                <dd className="text-right font-semibold break-words">
                  {delivery.meetingPoint.placeName}
                </dd>
              </>
            )}
            {delivery.codAmountPaise !== undefined && (
              <>
                <dt className="text-muted">{t('cod')}</dt>
                <dd className="text-right font-semibold tabular-nums">
                  {f.money(delivery.codAmountPaise)}
                </dd>
              </>
            )}
          </dl>
          {!stage.revealed && <p className="text-small text-muted">{t('beforeReveal')}</p>}
        </Card>
      )}
      {delivery.codAmountPaise !== undefined &&
        delivery.cashConfirmedAt !== undefined &&
        delivery.cashConfirmedAt !== null && (
          <CashConfirmed
            token={token}
            amount={f.money(delivery.codAmountPaise)}
            confirmedAt={delivery.cashConfirmedAt}
            name={t('theTraveler')}
          />
        )}
      {delivery.status === 'IN_TRANSIT' && !isDelivered && (
        <Card className="flex flex-col gap-4">
          <h2 className="text-h3">{t('codesTitle')}</h2>
          {outcome !== undefined && (
            <p role="alert" className="text-body text-danger-text">
              {t('savedCodeRefused')}
            </p>
          )}
          {showCodes || waiting ? (
            <CodeStep
              defaultMode="show"
              counterpartName={t('theTraveler')}
              showCode={async () => {
                const result = await call(
                  client.GET('/api/v1/recipient/{token}/codes', { params: { path: { token } } }),
                );
                if (!result.ok && result.status === 401) reload();
                return result;
              }}
              submitCode={(code) =>
                queue.submit({
                  kind: 'code',
                  deliveryId: RECIPIENT_ENTRY,
                  route: 'recipient-deliver',
                  code,
                })
              }
              waiting={waiting}
              locked={false}
              regenerate={{
                start: (k) =>
                  call(
                    client.POST('/api/v1/recipient/{token}/codes/regenerate', {
                      params: { path: { token } },
                      headers: { 'Idempotency-Key': k },
                      body: {},
                    }),
                  ),
                verify: (otpId, otpCode, k) =>
                  call(
                    client.POST('/api/v1/recipient/{token}/codes/regenerate', {
                      params: { path: { token } },
                      headers: { 'Idempotency-Key': k },
                      body: { otpId, otpCode },
                    }),
                  ),
              }}
              onVerified={() => {
                setDelivered(true);
                reload();
              }}
              onChanged={reload}
            />
          ) : (
            <Button
              size="lg"
              fullWidth
              onClick={() => {
                setShowCodes(true);
              }}
            >
              {t('tapToShowCodes')}
            </Button>
          )}
        </Card>
      )}
      {(open || isDelivered || delivery.status === 'EXCEPTION') && (
        <ReportProblem token={token} lostClaimFrom={delivery.lostClaimFrom} />
      )}
    </>
  );
}

/** "{name} confirmed ₹X received" and "That's not right" within 30 minutes (App Flow §7 "COD paid"). */
function CashConfirmed({
  token,
  amount,
  confirmedAt,
  name,
}: {
  token: string;
  amount: string;
  confirmedAt: string;
  name: string;
}) {
  const t = useTranslations('recipient');
  // Read the clock once on mount (render must stay pure); the 30-minute window is checked again by the server.
  const [openedAt] = useState(() => Date.now());
  const within = openedAt - Date.parse(confirmedAt) < 30 * 60_000;
  const [disputing, setDisputing] = useState(false);
  return (
    <Card className="flex flex-col gap-3">
      <p className="flex items-center gap-2 text-body font-semibold text-success-text">
        <CheckCircle2 aria-hidden="true" className="size-5" />
        {t('cashConfirmed', { name, amount })}
      </p>
      {within && !disputing && (
        <Button
          variant="outline"
          onClick={() => {
            setDisputing(true);
          }}
        >
          {t('notRight')}
        </Button>
      )}
      {disputing && (
        <ReportForm
          token={token}
          fixedType="CASH"
          lostClaimFrom={null}
          onDone={() => {
            setDisputing(false);
          }}
        />
      )}
    </Card>
  );
}

function ReportProblem({ token, lostClaimFrom }: { token: string; lostClaimFrom: string }) {
  const t = useTranslations('recipient');
  const [open, setOpen] = useState(false);
  return (
    <Card className="flex flex-col gap-3">
      {open ? (
        <ReportForm
          token={token}
          lostClaimFrom={lostClaimFrom}
          onDone={() => {
            setOpen(false);
          }}
        />
      ) : (
        <Button
          variant="outline"
          size="lg"
          fullWidth
          onClick={() => {
            setOpen(true);
          }}
        >
          {t('report.button')}
        </Button>
      )}
    </Card>
  );
}

const TYPES: readonly ReportType[] = [
  'CANNOT_FIND_TRAVELER',
  'DAMAGED',
  'MISSING_CONTENTS',
  'WRONG_PARCEL',
  'NOT_DELIVERED',
  'CASH',
  'MISDECLARED',
  'BEHAVIOUR_SAFETY',
  'OTHER',
];
const CLAIM_TYPES = new Set<ReportType>([
  'DAMAGED',
  'MISSING_CONTENTS',
  'NOT_DELIVERED',
  'WRONG_PARCEL',
  'CASH',
  'MISDECLARED',
  'BEHAVIOUR_SAFETY',
]);
const DESCRIPTION = { min: 10, max: 1000 } as const;

/** `POST /recipient/{token}/report` (custody spec §10.6): a claim type asks for a confirmation first (▣). */
function ReportForm({
  token,
  lostClaimFrom,
  fixedType,
  onDone,
}: {
  token: string;
  lostClaimFrom: string | null;
  fixedType?: ReportType;
  onDone: () => void;
}) {
  const t = useTranslations('recipient.report');
  const tc = useTranslations('common');
  const f = useFormat();
  const problem = useHandoverProblem();
  const [type, setType] = useState<ReportType | ''>(fixedType ?? '');
  const [description, setDescription] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ type?: string; description?: string }>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [tooEarly, setTooEarly] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [idem, setIdem] = useState(key);
  const [openedAt] = useState(() => Date.now());
  const lostFrom =
    tooEarly ??
    (lostClaimFrom !== null && Date.parse(lostClaimFrom) > openedAt ? lostClaimFrom : null);

  if (sent) {
    return (
      <p
        role="status"
        className="rounded-control bg-success-light px-4 py-3 text-body text-success-text"
      >
        {t('received')}
      </p>
    );
  }
  const submit = async () => {
    if (type === '') return;
    setBusy(true);
    setFailure(null);
    const result = await call(
      client.POST('/api/v1/recipient/{token}/report', {
        params: { path: { token } },
        headers: { 'Idempotency-Key': idem },
        body: { type, description: description.trim() },
      }),
    );
    setBusy(false);
    if (result.ok) {
      setSent(true);
      return;
    }
    if (!retryable(result)) setIdem(key());
    if (result.problem?.code === 'LOST_CLAIM_TOO_EARLY') {
      const from = result.problem['reportableFrom'];
      setTooEarly(typeof from === 'string' ? from : (lostClaimFrom ?? null));
      setType('');
      setConfirm(false);
      return;
    }
    setFailure(result);
  };
  const next = () => {
    const found: { type?: string; description?: string } = {};
    if (type === '') found.type = t('typeRequired');
    const length = description.trim().length;
    if (length < DESCRIPTION.min || length > DESCRIPTION.max)
      found.description = t('descriptionLength', DESCRIPTION);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    if (type !== '' && CLAIM_TYPES.has(type) && !confirm) {
      setConfirm(true);
      return;
    }
    void submit();
  };
  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        next();
      }}
    >
      <h2 className="text-h3">{t('title')}</h2>
      {fixedType === undefined && (
        <Select
          label={t('typeLabel')}
          value={type}
          onChange={(e) => {
            setType(e.target.value as ReportType | '');
            setConfirm(false);
          }}
          error={errors.type}
        >
          <option value="">{t('choose')}</option>
          {TYPES.filter((x) => x !== 'NOT_DELIVERED' || lostFrom === null).map((x) => (
            <option key={x} value={x}>
              {t(`type.${x}`)}
            </option>
          ))}
        </Select>
      )}
      {lostFrom !== null && fixedType === undefined && (
        <p className="text-small text-muted">{t('lostFrom', { time: f.dateTime(lostFrom) })}</p>
      )}
      <Textarea
        label={t('descriptionLabel')}
        hint={t('descriptionHint', DESCRIPTION)}
        value={description}
        maxLength={DESCRIPTION.max}
        onChange={(e) => {
          setDescription(e.target.value);
        }}
        error={errors.description}
      />
      {confirm && (
        <p
          role="status"
          className="rounded-control bg-warning-light px-4 py-3 text-body text-warning-text"
        >
          {t('claimConfirm')}
        </p>
      )}
      {failure !== null && (
        <p role="alert" className="text-body text-danger-text">
          {problem(failure)}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Button type="button" variant="outline" onClick={onDone}>
          {tc('back')}
        </Button>
        <Button type="submit" loading={busy} loadingText={tc('pleaseWait')}>
          {confirm ? t('confirmSend') : t('send')}
        </Button>
      </div>
    </form>
  );
}
