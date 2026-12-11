'use client';
// Six-box code entry for the login OTP and handover codes (Design Brief §10, §12). One group label
// ("6-digit code"); each box announces "digit N of 6"; digits only; typing moves forward, Backspace moves
// back, arrows move, and pasting fills every box. The first box carries autocomplete="one-time-code" so
// phones can offer a received code (WhatsApp's copy-code button puts it on the clipboard; PD-59).
import { useId, useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import { cn } from './cn.js';

export interface OtpInputProps {
  /** The digits entered so far (0 … length characters). */
  value: string;
  onChange: (value: string) => void;
  /** Called once all boxes are filled. */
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

const onlyDigits = (s: string): string => s.replace(/\D/g, '');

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

  const focus = (i: number): void => boxes.current[Math.max(0, Math.min(length - 1, i))]?.focus();

  const commit = (next: string): void => {
    const clean = onlyDigits(next).slice(0, length);
    onChange(clean);
    if (clean.length === length) onComplete?.(clean);
  };

  const setAt = (i: number, digit: string): void => {
    const chars = digits.padEnd(length, ' ').split('');
    chars[i] = digit;
    commit(chars.join('').replace(/ +$/, '').replace(/ /g, ''));
  };

  const onInput = (i: number, raw: string): void => {
    const typed = onlyDigits(raw);
    if (typed.length === 0) return;
    if (typed.length > 1) {
      // Autofill or a fast keyboard: treat it as a paste from this box on.
      commit(digits.slice(0, i) + typed);
      focus(i + typed.length);
      return;
    }
    setAt(i, typed);
    focus(i + 1);
  };

  const onKeyDown = (i: number, e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Backspace') {
      e.preventDefault();
      if (digits[i] !== undefined) setAt(i, '');
      else if (i > 0) {
        setAt(i - 1, '');
        focus(i - 1);
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      focus(i - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      focus(i + 1);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>): void => {
    const pasted = onlyDigits(e.clipboardData.getData('text'));
    if (pasted.length === 0) return;
    e.preventDefault();
    commit(pasted);
    focus(pasted.length);
  };

  const errorId = error === undefined ? undefined : `${id}-error`;
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label={label} aria-describedby={errorId} className="flex gap-2">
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
            value={digits[i] ?? ''}
            onChange={(e) => {
              onInput(i, e.target.value);
            }}
            onKeyDown={(e) => {
              onKeyDown(i, e);
            }}
            onPaste={onPaste}
            onFocus={(e) => {
              e.target.select();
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
      <p id={errorId} aria-live="polite" className="text-small text-danger empty:hidden">
        {error}
      </p>
    </div>
  );
}
