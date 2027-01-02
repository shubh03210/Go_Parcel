'use client';
// /r/:token — the recipient page (App Flow §7; custody spec §10, §10.7; PD-12, TD-12; P6-09). One page, no login, no
// third-party script, font or image, no error-reporting SDK. The server sends a static shell; everything personal comes
// by `fetch` after the WhatsApp OTP (session cookie `gp_rs`, path-bound to this link). States: generic page (invalid or
// expired link), OTP gate with the privacy notice, delivery status (before / after the reveal), codes after a tap
// ("My code" · "Enter their code instead", "Get new codes" after a lockout), COD cash confirmation, delivered with the
// photo, and "Report a problem". Call, quick message, location and the missed-delivery choice arrive with P7 (custody
// OP-19).
//
// This file uses a plain API client (no user session code) and never logs or stores the token; the offline queue keeps
// only its SHA-256 (custody spec §12.1).
import { createApiClient } from '@goparcel/api-client';
import { Button, Card, OtpInput, Select, StatusBadge, Textarea } from '@goparcel/ui';
import { CheckCircle2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { call, type Failure } from '../auth/call';
import type { Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { CodeStep } from '../handover/code-entry';
import { useOfflineQueue, useReadAgainWhenSettled } from '../handover/offline-queue';
import { Done, retryable, useHandoverProblem } from '../handover/shared';

type View = Schemas['RecipientView'];
type Delivery = NonNullable<View['delivery']>;
type ReportType = Schemas['RecipientReportRequest']['type'];

/** The page's own client: same-origin `/api/v1`, cookies only (no Authorization header, no session refresh). */
const client = createApiClient();

const key = (): string => crypto.randomUUID();
const RECIPIENT_ENTRY = 'recipient';

export function RecipientPage({ token }: { token: string }) {
  const t = useTranslations('recipient');
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'error'; failure: Failure } | { kind: 'ready'; view: View }
  >({ kind: 'loading' });
  const [round, setRound] = useState(0);
  const reload = useCallback(() => {
    setRound((r) => r + 1);
  }, []);

  useEffect(() => {
    let live = true;
    void call(client.GET('/api/v1/recipient/{token}', { params: { path: { token } } })).then(
      (result) => {
        if (!live) return;
        setState(
          result.ok ? { kind: 'ready', view: result.data } : { kind: 'error', failure: result },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [token, round]);

  return (
    <main
      id="content"
      className="mx-auto flex min-h-dvh w-full max-w-task flex-col gap-5 px-4 py-6"
    >
      <p className="text-small font-semibold tracking-wide text-primary uppercase">{t('brand')}</p>
      {state.kind === 'loading' ? (
        <p role="status" className="text-body text-muted">
          {t('loading')}
        </p>
      ) : state.kind === 'error' ? (
        <Unavailable failure={state.failure} onRetry={reload} />
      ) : state.view.state === 'UNAVAILABLE' ? (
        <Unavailable />
      ) : state.view.state === 'OTP_REQUIRED' || state.view.delivery === undefined ? (
        <OtpGate token={token} onVerified={reload} />
      ) : (
        <Ready token={token} view={state.view} delivery={state.view.delivery} reload={reload} />
      )}
    </main>
  );
}

function Unavailable({ failure, onRetry }: { failure?: Failure; onRetry?: () => void }) {
  const t = useTranslations('recipient');
  const problem = useHandoverProblem();
  // A network failure offers "Try again"; anything else is the generic page (no hint whether the link ever existed).
  if (failure !== undefined && retryable(failure) && onRetry !== undefined) {
    return (
      <Card className="flex flex-col gap-3">
        <p role="alert" className="text-body">
          {problem(failure)}
        </p>
        <Button onClick={onRetry}>{t('tryAgain')}</Button>
      </Card>
    );
  }
  return (
    <Card className="flex flex-col gap-2">
      <h1 className="text-h1">{t('unavailableTitle')}</h1>
      <p className="text-body text-muted">{t('unavailableBody')}</p>
    </Card>
  );
}

/** Privacy notice + WhatsApp OTP (App Flow §7 "OTP gate"; custody spec §10.2). */
function OtpGate({ token, onVerified }: { token: string; onVerified: () => void }) {
  const t = useTranslations('recipient');
  const tc = useTranslations('common');
  const problem = useHandoverProblem();
  const [sent, setSent] = useState<{ maskedPhone: string; resendAt: number } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [keys, setKeys] = useState({ send: key(), verify: key() });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (sent === null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [sent]);

  const send = async () => {
    setBusy(true);
    setError(null);
    const result = await call(
      client.POST('/api/v1/recipient/{token}/otp', {
        params: { path: { token } },
        headers: { 'Idempotency-Key': keys.send },
        body: {},
      }),
    );
    setBusy(false);
    if (!result.ok) {
      setError(result);
      if (!retryable(result)) setKeys((k) => ({ ...k, send: key() }));
      return;
    }
    setKeys((k) => ({ ...k, send: key() }));
    if ('maskedPhone' in result.data) {
      setSent({
        maskedPhone: result.data.maskedPhone,
        resendAt: Date.now() + result.data.resendAfterSeconds * 1000,
      });
      setNow(Date.now());
    }
  };

  const verify = async (value: string) => {
    if (busy || value.length !== 6) return;
    setBusy(true);
    setError(null);
    const result = await call(
      client.POST('/api/v1/recipient/{token}/otp', {
        params: { path: { token } },
        headers: { 'Idempotency-Key': keys.verify },
        body: { code: value },
      }),
    );
    setBusy(false);
    if (!result.ok) {
      setError(result);
      setCode('');
      if (!retryable(result)) setKeys((k) => ({ ...k, verify: key() }));
      return;
    }
    setKeys((k) => ({ ...k, verify: key() }));
    onVerified();
  };

  const wait = sent === null ? 0 : Math.max(0, Math.ceil((sent.resendAt - now) / 1000));
  return (
    <>
      <h1 className="text-h1">{t('title')}</h1>
      <Card className="flex flex-col gap-3">
        <h2 className="text-h3">{t('privacyTitle')}</h2>
        <p className="text-body">{t('privacyNotice')}</p>
        <Link
          href="/legal/recipient-privacy"
          className="text-body font-semibold text-primary underline underline-offset-2"
        >
          {t('privacyLink')}
        </Link>
      </Card>
      <Card className="flex flex-col gap-4">
        {sent === null ? (
          <>
            <p className="text-body">{t('otpIntro')}</p>
            <Button
              size="lg"
              fullWidth
              loading={busy}
              loadingText={tc('pleaseWait')}
              onClick={() => void send()}
            >
              {t('sendCode')}
            </Button>
            {error !== null && (
              <p role="alert" className="text-body text-danger-text">
                {problem(error)}
              </p>
            )}
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void verify(code);
            }}
          >
            <p className="text-body">{t('otpSent', { phone: sent.maskedPhone })}</p>
            <OtpInput
              value={code}
              onChange={setCode}
              onComplete={(value) => void verify(value)}
              label={tc('codeLabel')}
              digitLabel={(n, total) => tc('digitLabel', { n, total })}
              error={error === null ? undefined : problem(error)}
              disabled={busy}
              autoFocus
            />
            <Button
              type="submit"
              size="lg"
              fullWidth
              disabled={code.length !== 6}
              loading={busy}
              loadingText={tc('pleaseWait')}
            >
              {t('verify')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={wait > 0 || busy}
              onClick={() => void send()}
            >
              {wait > 0 ? t('resendIn', { seconds: wait }) : t('resend')}
            </Button>
          </form>
        )}
      </Card>
    </>
  );
}

function Ready({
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
