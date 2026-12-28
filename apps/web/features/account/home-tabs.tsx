'use client';
// /home (App Flow §2.4, §6; USER-003; Design Brief W2): greeting, Send / Travel tabs (a segmented control,
// `?tab=travel` keeps the choice in the URL). Send: hero "Send a parcel" → /parcels/new (P3-09). Travel: hero
// "Create trip" → /trips/new (which sends a Travel Partner without the checklist to /travel/onboarding, App Flow §3.3)
// and the onboarding steps (App Flow §6.1); identity verification starts here, the car, cash and rules steps open the
// checklist (P3-09) and the payout account arrives with money (P5).
import { HeroCard, StatusBadge, type BadgeTone, buttonClasses } from '@goparcel/ui';
import { BadgeCheck, Car, CircleCheck, Landmark, Package, Route, Wallet } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type KeyboardEvent, type ReactNode, useId, useRef } from 'react';
import { withReturnTo } from '../auth/navigation';
import { useSession } from './session';

type Tab = 'send' | 'travel';
const TABS: readonly Tab[] = ['send', 'travel'];

const KYC_TONE: Readonly<Record<string, BadgeTone>> = {
  NOT_STARTED: 'neutral',
  PENDING: 'attention',
  IN_REVIEW: 'attention',
  VERIFIED: 'success',
  REJECTED: 'problem',
  REVERIFY_REQUIRED: 'attention',
};

export function HomeTabs({ tab }: { tab: Tab }) {
  const t = useTranslations('home');
  const router = useRouter();
  const { me } = useSession();
  const id = useId();
  const refs = useRef<Record<Tab, HTMLButtonElement | null>>({ send: null, travel: null });

  const select = (next: Tab, focus = false): void => {
    router.replace(next === 'send' ? '/home' : '/home?tab=travel', { scroll: false });
    if (focus) refs.current[next]?.focus();
  };

  // Arrow keys move between the two tabs (WAI-ARIA tabs pattern).
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    select(tab === 'send' ? 'travel' : 'send', true);
  };

  const name = me.profile.displayFirstName;
  return (
    <div className="flex animate-fade-in flex-col gap-6">
      <h1 className="text-h1">{name === null ? t('greetingNoName') : t('greeting', { name })}</h1>
      <div
        role="tablist"
        aria-label={t('modes')}
        className="grid grid-cols-2 gap-1 rounded-control border border-border bg-surface p-1"
      >
        {TABS.map((value) => (
          <button
            key={value}
            ref={(el) => {
              refs.current[value] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-${value}`}
            aria-selected={tab === value}
            aria-controls={`${id}-${value}-panel`}
            tabIndex={tab === value ? 0 : -1}
            onClick={() => {
              select(value);
            }}
            onKeyDown={onKeyDown}
            className={`press min-h-11 rounded-control text-body font-semibold ${
              tab === value ? 'bg-primary text-white shadow-primary' : 'text-muted hover:text-dark'
            }`}
          >
            {t(`tabs.${value}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}`}>
        {tab === 'send' ? <SendPanel /> : <TravelPanel kycStatus={me.kyc.status} />}
      </div>
    </div>
  );
}

function SendPanel() {
  const t = useTranslations('home');
  return (
    <div className="flex flex-col gap-4">
      <HeroCard
        icon={<Package className="size-6" />}
        title={t('send.title')}
        description={t('send.body')}
        action={
          <Link
            href="/parcels/new"
            className={buttonClasses({ variant: 'outline', size: 'lg', fullWidth: true })}
          >
            {t('send.action')}
          </Link>
        }
      />
    </div>
  );
}

interface Step {
  readonly key: 'kyc' | 'vehicle' | 'payout' | 'cash' | 'rules';
  readonly icon: ReactNode;
  readonly state: { tone: BadgeTone; label: string };
  readonly action?: ReactNode;
}

function TravelPanel({ kycStatus }: { kycStatus: string }) {
  const t = useTranslations('home');
  const tk = useTranslations('kyc');
  const verified = kycStatus === 'VERIFIED';
  const soon = { tone: 'neutral' as const, label: t('travel.stepSoon') };
  const setUp = { tone: 'neutral' as const, label: t('travel.stepSetUp') };
  const checklist = (
    <Link href="/travel/onboarding" className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
      {t('travel.open')}
    </Link>
  );
  const steps: readonly Step[] = [
    {
      key: 'kyc',
      icon: <BadgeCheck />,
      state: { tone: KYC_TONE[kycStatus] ?? 'neutral', label: tk(`statusName.${kycStatus}`) },
      ...(verified
        ? {}
        : {
            action: (
              <Link
                href={withReturnTo('/kyc', '/home?tab=travel')}
                className={buttonClasses({ variant: 'secondary', size: 'sm' })}
              >
                {t('travel.kycStart')}
              </Link>
            ),
          }),
    },
    { key: 'vehicle', icon: <Car />, state: setUp, action: checklist },
    { key: 'payout', icon: <Landmark />, state: soon },
    { key: 'cash', icon: <Wallet />, state: setUp, action: checklist },
    { key: 'rules', icon: <CircleCheck />, state: setUp, action: checklist },
  ];
  return (
    <div className="flex flex-col gap-5">
      <HeroCard
        icon={<Route className="size-6" />}
        title={t('travel.title')}
        description={t('travel.body')}
        action={
          <Link
            href="/trips/new"
            className={buttonClasses({ variant: 'outline', size: 'lg', fullWidth: true })}
          >
            {t('travel.action')}
          </Link>
        }
      />
      <section aria-labelledby="travel-steps" className="flex flex-col gap-3">
        <h2 id="travel-steps" className="text-h2">
          {t('travel.stepsTitle')}
        </h2>
        <ol className="flex flex-col gap-2" data-testid="travel-steps">
          {steps.map((step) => (
            <li
              key={step.key}
              className="flex items-center gap-3 rounded-card border border-border bg-surface p-4 shadow-sm"
            >
              <span
                aria-hidden="true"
                className="flex size-10 shrink-0 items-center justify-center rounded-control bg-primary-light text-primary [&_svg]:size-5"
              >
                {step.icon}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-body font-semibold">{t(`travel.steps.${step.key}`)}</span>
                <span>
                  <StatusBadge tone={step.state.tone}>{step.state.label}</StatusBadge>
                </span>
              </div>
              {step.action}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
