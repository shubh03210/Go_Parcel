// Input, Textarea and Select with a visible label, hint and error (Design Brief §10, §12: labels always
// visible). 48 px tall, radius 12, 16 px text so iOS does not zoom; focus = primary border + soft ring.
import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from './cn.js';

const CONTROL =
  'w-full rounded-control border bg-surface px-4 text-body-lg text-dark placeholder:text-muted ' +
  'focus:border-primary focus:ring-2 focus:ring-primary/15 focus:outline-none ' +
  'disabled:cursor-not-allowed disabled:bg-bg disabled:text-muted';

interface FieldProps {
  label: string;
  hint?: string | undefined;
  /** Error text from the copy file; makes the control invalid and announces the message. */
  error?: string | undefined;
  className?: string | undefined;
}

interface FieldIds {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
}

function Field({
  label,
  hint,
  error,
  className,
  children,
}: FieldProps & { children: (ids: FieldIds) => ReactNode }) {
  const id = useId();
  const hintId = hint === undefined ? undefined : `${id}-hint`;
  const errorId = error === undefined ? undefined : `${id}-error`;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-body font-semibold text-dark">
        {label}
      </label>
      {children({
        id,
        ...(describedBy === undefined ? {} : { 'aria-describedby': describedBy }),
        ...(error === undefined ? {} : { 'aria-invalid': true as const }),
      })}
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

const SELECT_ARROW =
  "bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2364748b' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")]";

const border = (error: string | undefined): string =>
  error === undefined ? 'border-border' : 'border-danger';

export type InputProps = FieldProps & Omit<InputHTMLAttributes<HTMLInputElement>, 'id'>;

export function Input({ label, hint, error, className, ...rest }: InputProps) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(ids) => <input {...ids} {...rest} className={cn(CONTROL, 'h-12', border(error))} />}
    </Field>
  );
}

export type TextareaProps = FieldProps & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'>;

export function Textarea({ label, hint, error, className, rows = 4, ...rest }: TextareaProps) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(ids) => (
        <textarea
          {...ids}
          rows={rows}
          {...rest}
          className={cn(CONTROL, 'min-h-24 py-3', border(error))}
        />
      )}
    </Field>
  );
}

export type SelectProps = FieldProps & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id'>;

/** A native select: accessible, light, and the phone's own picker on mobile. */
export function Select({ label, hint, error, className, children, ...rest }: SelectProps) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(ids) => (
        <select
          {...ids}
          {...rest}
          className={cn(
            CONTROL,
            'h-12 appearance-none bg-[length:16px] bg-[right_1rem_center] bg-no-repeat pr-10',
            SELECT_ARROW,
            border(error),
          )}
        >
          {children}
        </select>
      )}
    </Field>
  );
}
