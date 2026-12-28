'use client';
// Small building blocks shared by the trip, vehicle and parcel screens (Design Brief §10, §11: W3 list card, W4
// grouped form card, W5 step dots, W7 sticky action bar), on top of the @goparcel/ui components.
import { Card, cn, EmptyState, Skeleton } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { Failure } from '../auth/call';
import { useProblemText } from '../auth/problem-text';

/** Skeleton while loading; the problem with "Try again" after a failed read (App Flow §9). */
export function LoadFailed({ failure, onRetry }: { failure: Failure; onRetry: () => void }) {
  const t = useTranslations('errors');
  const problemText = useProblemText();
  if (failure.status === 404) {
    return <EmptyState title={t('notFoundTitle')}>{problemText(failure)}</EmptyState>;
  }
  return (
    <div className="flex flex-col items-center gap-3 rounded-card border border-border bg-surface px-6 py-8 text-center">
      <p role="alert" className="text-body">
        {problemText(failure)}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="press min-h-11 rounded-control bg-primary px-5 text-body font-semibold text-white"
      >
        {t('tryAgain')}
      </button>
    </div>
  );
}

export function Loading({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-3">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-20 w-full rounded-card" />
      ))}
    </div>
  );
}

/** Page frame of these screens: back link slot, H1 (focusable for step changes), optional intro. */
export function PageFrame({
  back,
  title,
  intro,
  badge,
  action,
  children,
  wide = false,
}: {
  back?: ReactNode;
  title: string;
  intro?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={cn('flex animate-fade-in flex-col gap-5', !wide && 'max-w-task')}>
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          {badge}
          <h1 tabIndex={-1} className="text-h1 focus:outline-none">
            {title}
          </h1>
          {intro !== undefined && <p className="text-body text-muted">{intro}</p>}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

/** A grouped form or facts card with a heading (W4, W7). */
export function Section({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn('flex flex-col gap-4', className)}>
      <h2 className="text-h3">{title}</h2>
      {children}
    </Card>
  );
}

/** Label / value rows of a facts card. */
export function Facts({ rows }: { rows: readonly (readonly [string, ReactNode] | false)[] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-body">
      {rows
        .filter((r): r is readonly [string, ReactNode] => r !== false)
        .map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="text-right font-semibold tabular-nums break-words">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** Sticky bottom action bar on mobile (W4, W5, W7), above the bottom tabs; inline from 768 px. */
export function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 -mx-4 flex items-center gap-3 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6 md:static md:mx-0 md:border-0 md:bg-transparent md:p-0">
      {children}
    </div>
  );
}

/** A form message: error (role alert) or success (status). Empty renders nothing visible. */
export function FormMessage({
  tone = 'error',
  children,
}: {
  tone?: 'error' | 'success' | 'info';
  children?: ReactNode;
}) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'text-body empty:hidden',
        tone === 'error' && 'rounded-control bg-danger-light px-4 py-3 text-danger-text',
        tone === 'success' && 'rounded-control bg-success-light px-4 py-3 text-success-text',
        tone === 'info' && 'rounded-control bg-primary-light px-4 py-3 text-primary',
      )}
    >
      {children}
    </div>
  );
}

/** Radio chips (W4 "segmented chips"): one choice, keyboard and screen-reader friendly. */
export function ChoiceChips<V extends string>({
  legend,
  name,
  value,
  options,
  onChange,
  error,
  hint,
  columns = 3,
}: {
  legend: string;
  name: string;
  value: V | null | undefined;
  options: readonly { value: V; label: string; detail?: string; disabled?: boolean }[];
  onChange: (value: V) => void;
  error?: string | undefined;
  hint?: string | undefined;
  columns?: 1 | 2 | 3;
}) {
  return (
    <fieldset className="flex flex-col gap-2" aria-invalid={error === undefined ? undefined : true}>
      <legend className="mb-1.5 text-body font-semibold text-dark">{legend}</legend>
      {hint !== undefined && <p className="-mt-1 text-small text-muted">{hint}</p>}
      <div
        className={cn(
          'grid gap-2',
          columns === 3 && 'grid-cols-3',
          columns === 2 && 'grid-cols-2',
          columns === 1 && 'grid-cols-1',
        )}
      >
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              'flex min-h-12 cursor-pointer flex-col justify-center rounded-control border px-3 py-2 text-body font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/30',
              value === o.value
                ? 'border-primary bg-primary-light text-primary'
                : 'border-border bg-surface',
              o.disabled === true && 'cursor-not-allowed opacity-50',
            )}
          >
            <span className="flex items-center gap-2">
              <input
                type="radio"
                name={name}
                value={o.value}
                checked={value === o.value}
                disabled={o.disabled}
                onChange={() => {
                  onChange(o.value);
                }}
                className="size-4 accent-primary"
              />
              {o.label}
            </span>
            {o.detail !== undefined && (
              // Muted grey fails contrast on the selected chip's tint; the selected chip uses its primary text.
              <span
                className={cn(
                  'text-small font-normal',
                  value === o.value ? 'text-primary' : 'text-muted',
                )}
              >
                {o.detail}
              </span>
            )}
          </label>
        ))}
      </div>
      <p aria-live="polite" className="text-small text-danger empty:hidden">
        {error}
      </p>
    </fieldset>
  );
}

/** A checkbox with its label and optional hint and error. */
export function Checkbox({
  label,
  hint,
  checked,
  onChange,
  error,
  disabled,
}: {
  label: ReactNode;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  error?: string | undefined;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-11 cursor-pointer items-start gap-3 text-body">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-invalid={error === undefined ? undefined : true}
          onChange={(e) => {
            onChange(e.target.checked);
          }}
          className="mt-1 size-5 shrink-0 accent-primary"
        />
        <span className="flex flex-col gap-0.5">
          <span className="font-semibold">{label}</span>
          {hint !== undefined && <span className="text-small text-muted">{hint}</span>}
        </span>
      </label>
      <p aria-live="polite" className="text-small text-danger empty:hidden">
        {error}
      </p>
    </div>
  );
}

/** Moves focus to the first invalid control (after a failed submit) or to the page heading. */
export function focusFirstInvalid(): void {
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(
      '#content [aria-invalid="true"]:not(fieldset), #content fieldset[aria-invalid="true"] input',
    );
    el?.focus();
  });
}

export function focusHeading(): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>('#content h1')?.focus();
  });
}
