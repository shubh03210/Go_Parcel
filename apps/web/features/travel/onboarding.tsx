'use client';
// /travel/onboarding (App Flow §6.1; Design Brief W5 checklist variant; KYC-001/004/005, USER-003, PD-19, network
// spec §8.1, OP-24). Opening the checklist without a Travel Partner profile creates it ⇢* PATCH /me/travel-settings
// {}; while new sign-ups are paused (SWITCH-TRAVELER-ONBOARDING) that fails with SERVICE_PAUSED and the steps that
// need it are shown disabled. Steps: identity (KYC), car documents, payout account (P5), cash bookings, rules
// ("I understand" ⇢* PATCH { rulesAccepted: true }, needed before a trip or vehicle can be created), then
// "Create your first trip".
import { Button, StatusBadge, type BadgeTone, buttonClasses } from '@goparcel/ui';
import { BadgeCheck, Car, CircleCheck, Landmark, Wallet } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';
import { call, codeOf, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { withReturnTo } from '../auth/navigation';
import { SettingsSwitch } from '../account/notification-settings';
import { useSession } from '../account/session';
import { useMarketProblem } from '../data/problems';
import { FormMessage, LoadFailed, Loading, PageFrame } from '../data/ui';

type Settings = Schemas['TravelSettings'];

const KYC_TONE: Readonly<Record<string, BadgeTone>> = {
  NOT_STARTED: 'neutral',
  PENDING: 'attention',
  IN_REVIEW: 'attention',
  VERIFIED: 'success',
  REJECTED: 'problem',
  REVERIFY_REQUIRED: 'attention',
};

const HERE = '/travel/onboarding';

/** The checklist is done for trips once the profile exists and the rules are accepted (OP-24). */
export const travelReady = (s: Settings): boolean => s.exists && s.rulesAcceptedAt !== null;

type Load =
  | { kind: 'loading' }
  | { kind: 'error'; failure: Failure }
  | { kind: 'ready'; settings: Settings; paused: boolean };

export function TravelOnboarding() {
  const t = useTranslations('travel');
  const tl = useTranslations('loading');
  const tk = useTranslations('kyc');
  const tc = useTranslations('common');
  const problemText = useMarketProblem();
  const { me } = useSession();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState<'cash' | 'rules' | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    const alive = { current: true };
    const gone = (): boolean => !alive.current;
    void (async () => {
      const read = await call(api.GET('/api/v1/me/travel-settings'));
      if (gone()) return;
      if (!read.ok) {
        setLoad({ kind: 'error', failure: read });
        return;
      }
      if (read.data.exists) {
        setLoad({ kind: 'ready', settings: read.data, paused: false });
        return;
      }
      // First visit: create the Travel Partner profile (App Flow §6.1 first row).
      const created = await call(api.PATCH('/api/v1/me/travel-settings', { body: {} }));
      if (gone()) return;
      if (created.ok) setLoad({ kind: 'ready', settings: created.data, paused: false });
      else if (codeOf(created) === 'SERVICE_PAUSED')
        setLoad({ kind: 'ready', settings: read.data, paused: true });
      else {
        setLoad({ kind: 'ready', settings: read.data, paused: false });
        setError(problemText(created));
      }
    })();
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per retry
  }, [round]);

  const update = async (
    which: 'cash' | 'rules',
    body: Schemas['TravelSettingsUpdateRequest'],
  ): Promise<void> => {
    setBusy(which);
    setError(undefined);
    const result = await call(api.PATCH('/api/v1/me/travel-settings', { body }));
    setBusy(undefined);
    if (result.ok) setLoad({ kind: 'ready', settings: result.data, paused: false });
    else setError(problemText(result));
  };

  const frame = (children: ReactNode) => (
    <PageFrame title={t('onboarding.title')} intro={t('onboarding.intro')}>
      {children}
    </PageFrame>
  );

  if (load.kind === 'loading') return frame(<Loading label={tl('label')} rows={5} />);
  if (load.kind === 'error') {
    return frame(
      <LoadFailed
        failure={load.failure}
        onRetry={() => {
          setLoad({ kind: 'loading' });
          setRound((r) => r + 1);
        }}
      />,
    );
  }

  const { settings, paused } = load;
  const kycStatus = me.kyc.status;
  const verifiedVehicle = settings.vehicles.some((v) => v.status === 'VERIFIED');
  const pendingVehicle = settings.vehicles.some((v) => v.status === 'PENDING');
  const rulesDone = settings.rulesAcceptedAt !== null;
  const ready = travelReady(settings);

  const steps: readonly StepProps[] = [
    {
      step: 'kyc',
      icon: <BadgeCheck />,
      done: kycStatus === 'VERIFIED',
      badge: { tone: KYC_TONE[kycStatus] ?? 'neutral', label: tk(`statusName.${kycStatus}`) },
      ...(kycStatus === 'VERIFIED'
        ? {}
        : {
            action: (
              <Link
                href={kycStatus === 'IN_REVIEW' ? '/kyc/status' : withReturnTo('/kyc', HERE)}
                className={buttonClasses({ variant: 'secondary', size: 'sm' })}
              >
                {kycStatus === 'IN_REVIEW' ? t('onboarding.kycStatus') : t('onboarding.start')}
              </Link>
            ),
          }),
    },
    {
      step: 'vehicle',
      icon: <Car />,
      done: verifiedVehicle,
      badge: verifiedVehicle
        ? { tone: 'success', label: t('onboarding.vehicleVerified') }
        : pendingVehicle
          ? { tone: 'attention', label: t('onboarding.vehicleInReview') }
          : { tone: 'neutral', label: t('onboarding.optional') },
      action:
        settings.vehicles.length > 0 ? (
          <Link
            href="/travel/vehicles"
            className={buttonClasses({ variant: 'secondary', size: 'sm' })}
          >
            {t('onboarding.vehicles')}
          </Link>
        ) : paused ? (
          <button
            type="button"
            disabled
            className={buttonClasses({ variant: 'secondary', size: 'sm' })}
          >
            {t('onboarding.addVehicle')}
          </button>
        ) : (
          <Link
            href={withReturnTo('/travel/vehicles/new', HERE)}
            className={buttonClasses({ variant: 'secondary', size: 'sm' })}
          >
            {t('onboarding.addVehicle')}
          </Link>
        ),
    },
    {
      step: 'payout',
      icon: <Landmark />,
      done: false,
      badge: { tone: 'neutral', label: t('onboarding.soon') },
    },
    {
      step: 'cash',
      icon: <Wallet />,
      done: settings.cashOptIn,
      badge: settings.cashOptIn
        ? { tone: 'success', label: t('onboarding.on') }
        : { tone: 'neutral', label: t('onboarding.off') },
      body: (
        <SettingsSwitch
          label={t('onboarding.cashSwitch')}
          hint={t('onboarding.cashHint')}
          checked={settings.cashOptIn}
          disabled={busy !== undefined || paused}
          onChange={(v) => void update('cash', { cashOptIn: v })}
        />
      ),
    },
    {
      step: 'rules',
      icon: <CircleCheck />,
      done: rulesDone,
      badge: rulesDone
        ? { tone: 'success', label: t('onboarding.accepted') }
        : { tone: 'attention', label: t('onboarding.required') },
      body: (
        <div className="flex flex-col gap-3">
          <ul className="list-disc pl-5 text-body text-muted">
            <li>{t('onboarding.rule1')}</li>
            <li>{t('onboarding.rule2')}</li>
            <li>{t('onboarding.rule3')}</li>
          </ul>
          {!rulesDone && (
            <Button
              variant="secondary"
              loading={busy === 'rules'}
              loadingText={tc('pleaseWait')}
              disabled={paused || busy !== undefined}
              onClick={() => void update('rules', { rulesAccepted: true })}
              className="self-start"
            >
              {t('onboarding.understand')}
            </Button>
          )}
        </div>
      ),
    },
  ];

  return frame(
    <>
      {paused && <FormMessage tone="info">{t('onboarding.paused')}</FormMessage>}
      <FormMessage>{error}</FormMessage>
      <ol className="flex flex-col gap-3" data-testid="onboarding-steps">
        {steps.map((step) => (
          <Step key={step.step} {...step} />
        ))}
      </ol>
      {ready ? (
        <Link href="/trips/new" className={buttonClasses({ size: 'lg', fullWidth: true })}>
          {t('onboarding.firstTrip')}
        </Link>
      ) : (
        <p className="text-small text-muted">{t('onboarding.notReady')}</p>
      )}
    </>,
  );
}

interface StepProps {
  readonly step: 'kyc' | 'vehicle' | 'payout' | 'cash' | 'rules';
  readonly icon: ReactNode;
  readonly done: boolean;
  readonly badge: { tone: BadgeTone; label: string };
  readonly action?: ReactNode;
  readonly body?: ReactNode;
}

function Step({ step, icon, done, badge, action, body }: StepProps) {
  const t = useTranslations('travel');
  return (
    <li className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4 shadow-sm">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className={`flex size-10 shrink-0 items-center justify-center rounded-control [&_svg]:size-5 ${
            done ? 'bg-success-light text-success-text' : 'bg-primary-light text-primary'
          }`}
        >
          {icon}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="text-body font-semibold">{t(`onboarding.steps.${step}`)}</h2>
          <span>
            <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
          </span>
        </div>
        {action}
      </div>
      {body}
    </li>
  );
}
