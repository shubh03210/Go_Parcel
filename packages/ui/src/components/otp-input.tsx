'use client';
// Six-box code entry for the login OTP and handover codes (Design Brief §10, §12; App Flow §3.1). One group
// label ("6-digit code"); each box announces "digit N of 6"; digits only; typing moves forward, Backspace
// moves back, arrows / Home / End move, and pasting (spaces and dashes dropped) fills every box. The first box
// carries autocomplete="one-time-code" so phones can offer a received code (WhatsApp's copy-code button puts
// it on the clipboard; PD-59). The error under the boxes is a polite live region linked to the group and
// to every box. When the input is enabled again with no digits (after a wrong code or a resend), the first
// box takes focus. Editing rules: ./otp-edit.ts.
import { useEffect, useId, useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import { cn } from './cn.js';
import { backspaceAt, focusableBox, onlyDigits, pasteCode, typeAt } from './otp-edit.js';

export interface OtpInputProps {
  /** The digits entered so far (0 … length characters). */
  value: string;
  onChange: (value: string) => void;
  /** Called when the last box is filled (not while disabled). */
  onComplete?: (value: string) => void;
  length?: number;
  /** Accessible name of the group, e.g. "6-digit code". */
  label: string;
  /** Accessible name of each box, e.g. (n, total) => `Digit ${n} of ${total}`. */
  digitLabel: (n: number, total: number) => string;
  error?: string | undefined;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Larger boxes (48 × 56 from 640 px) are the default; `compact` keeps 44 × 52. */
  compact?: boolean;
}

export function OtpInput({
  value,
  onChange,
  onComplete,
  length = 6,
  label,
  digitLabel,
  error,
  disabled = false,
  autoFocus = false,
  compact = false,
}: OtpInputProps) {
  const id = useId();
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const digits = onlyDigits(value).slice(0, length);
  // The value as of the last edit: focus moves inside the same event, before the parent re-renders.
  const latest = useRef(digits);
  latest.current = digits;

  const focus = (i: number): void => boxes.current[i]?.focus();

  // Disabled while a code is checked; a wrong code clears the boxes. Give focus back to the first box then.
  const wasDisabled = useRef(disabled);
  useEffect(() => {
    if (wasDisabled.current && !disabled && digits.length === 0) boxes.current[0]?.focus();
    wasDisabled.current = disabled;
  }, [disabled, digits.length]);

  const apply = (edit: { value: string; focus: number } | undefined): void => {
    if (edit === undefined) return;
    const before = latest.current;
    latest.current = edit.value;
    onChange(edit.value);
    focus(edit.focus);
    // Once per new complete code: re-entering the same six digits does not submit again.
    if (edit.value.length === length && edit.value !== before && !disabled)
      onComplete?.(edit.value);
  };

  const onKeyDown = (i: number, e: KeyboardEvent<HTMLInputElement>): void => {
    const moves: Record<string, number> = {
      ArrowLeft: i - 1,
      ArrowRight: focusableBox(digits, i + 1, length),
      Home: 0,
      End: focusableBox(digits, length - 1, length),
    };
    if (e.key === 'Backspace') {
      e.preventDefault();
      apply(backspaceAt(latest.current, i, length));
    } else if (e.key in moves) {
      e.preventDefault();
      focus(Math.max(0, moves[e.key] ?? i));
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>): void => {
    const edit = pasteCode(e.clipboardData.getData('text'), length);
    if (edit === undefined) return;
    e.preventDefault();
    apply(edit);
  };

  const errorId = `${id}-error`;
  const describedBy = error === undefined ? undefined : errorId;
  return (
    <div className="flex flex-col">
      <div role="group" aria-label={label} aria-describedby={describedBy} className="flex gap-2">
        {Array.from({ length }, (_, i) => (
          <input
            key={i}
            ref={(el) => {
              boxes.current[i] = el;
            }}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={length}
            autoComplete={i === 0 ? 'one-time-code' : 'off'}
            autoFocus={autoFocus && i === 0}
            disabled={disabled}
            aria-label={digitLabel(i + 1, length)}
            aria-invalid={error === undefined ? undefined : true}
            aria-describedby={describedBy}
            value={digits[i] ?? ''}
            onChange={(e) => {
              apply(typeAt(latest.current, i, e.target.value, length));
            }}
            onKeyDown={(e) => {
              onKeyDown(i, e);
            }}
            onPaste={onPaste}
            onFocus={(e) => {
              const allowed = focusableBox(latest.current, i, length);
              if (allowed !== i) focus(allowed);
              else e.target.select();
            }}
            className={cn(
              'h-13 w-11 rounded-control border bg-surface text-center text-h2 font-bold tabular-nums text-dark',
              !compact && 'sm:h-14 sm:w-12',
              'focus:border-primary focus:ring-2 focus:ring-primary/15 focus:outline-none disabled:bg-bg',
              error === undefined ? 'border-border' : 'border-danger',
            )}
          />
        ))}
      </div>
      {/* Always in the page, so screen readers announce the text when it appears. */}
      <p
        id={errorId}
        aria-live="polite"
        className={cn('text-small text-danger', error !== undefined && 'mt-2')}
      >
        {error}
      </p>
    </div>
  );
}
