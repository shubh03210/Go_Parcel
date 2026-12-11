// Button (Design Brief §10). Five variants, three sizes; loading shows a spinner and the caller's
// "Please wait…" text; disabled is 50 % opacity. Every size keeps a 44 × 44 touch target (§12): `sm` is
// 36 px tall and extends its hit area with an invisible margin.
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from './cn.js';
import { Spinner } from './spinner.js';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-white shadow-primary hover:bg-primary-dark',
  secondary: 'bg-primary-light text-primary hover:bg-primary-light/70',
  outline: 'border border-border bg-surface text-dark hover:border-primary/30 hover:bg-bg',
  ghost: 'bg-transparent text-primary hover:bg-primary-light',
  danger: 'bg-danger text-white hover:bg-danger-text',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-9 px-3 text-body font-semibold relative before:absolute before:-inset-y-1 before:inset-x-0 before:content-[""]',
  md: 'h-11 px-4 text-body font-semibold',
  lg: 'h-13 px-6 text-h3',
};

export interface ButtonStyle {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  /** Full width: handover and recipient primary actions are always `lg` and full width. */
  fullWidth?: boolean | undefined;
}

/** The button look as classes, for links that must look like buttons. */
export function buttonClasses({
  variant = 'primary',
  size = 'md',
  fullWidth = false,
}: ButtonStyle = {}): string {
  return cn(
    'press inline-flex min-w-11 items-center justify-center gap-2 rounded-control text-center transition-colors',
    'disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50',
    VARIANTS[variant],
    SIZES[size],
    fullWidth && 'w-full',
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, ButtonStyle {
  /** Shows the spinner and `loadingText`, and blocks presses. */
  loading?: boolean;
  /** "Please wait…" from the copy file; required with `loading`. */
  loadingText?: string;
  icon?: ReactNode;
}

export function Button({
  variant,
  size,
  fullWidth,
  loading = false,
  loadingText,
  icon,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled === true || loading}
      aria-busy={loading || undefined}
      className={cn(buttonClasses({ variant, size, fullWidth }), className)}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {loading && loadingText !== undefined ? loadingText : children}
    </button>
  );
}
