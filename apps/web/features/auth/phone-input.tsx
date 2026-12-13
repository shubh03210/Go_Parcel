'use client';
// Mobile number field with a fixed "+91" prefix (Design Brief W1): visible label, hint and error wired to the
// input for screen readers, 16 px text so iOS does not zoom.
import { cn } from '@goparcel/ui';
import { useId } from 'react';

export function PhoneInput({
  label,
  value,
  onChange,
  error,
  hint,
  autoFocus = false,
  disabled = false,
  name,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  hint?: string | undefined;
  autoFocus?: boolean;
  disabled?: boolean;
  name: string;
}) {
  const id = useId();
  const hintId = hint === undefined ? undefined : `${id}-hint`;
  const errorId = error === undefined ? undefined : `${id}-error`;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-1.5 text-left">
      <label htmlFor={id} className="text-body font-semibold text-dark">
        {label}
      </label>
      <div
        className={cn(
          'flex h-12 items-center rounded-control border bg-surface focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15',
          error === undefined ? 'border-border' : 'border-danger',
        )}
      >
        <span aria-hidden="true" className="pl-4 pr-2 text-body-lg font-semibold text-muted">
          +91
        </span>
        <input
          id={id}
          name={name}
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          maxLength={16}
          autoFocus={autoFocus}
          disabled={disabled}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
          aria-describedby={describedBy}
          aria-invalid={error === undefined ? undefined : true}
          className="h-full min-w-0 flex-1 rounded-r-control bg-transparent pr-4 text-body-lg text-dark tabular-nums placeholder:text-muted focus:outline-none disabled:text-muted"
          placeholder="98765 43210"
        />
      </div>
      {hint !== undefined && (
        <p id={hintId} className="text-small text-muted">
          {hint}
        </p>
      )}
      <p id={errorId} aria-live="polite" className="text-small text-danger empty:hidden">
        {error}
      </p>
    </div>
  );
}
