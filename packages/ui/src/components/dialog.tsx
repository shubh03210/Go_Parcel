'use client';
// Dialog / bottom sheet for every confirmation (Design Brief §10, W16): a bottom sheet with a grab handle
// on mobile, a centred dialog (max 448 px) from 640 px, over a 40 % black scrim. Radix provides the focus
// trap, Escape, scroll lock and labelling. Destructive confirms use a `danger` Button and state the
// consequence and any fee in the body.
import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';

export const Dialog = RadixDialog.Root;
export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;

export function DialogContent({
  title,
  description,
  children,
  actions,
  onCloseAutoFocus,
}: {
  title: string;
  /** The consequence in plain words ("You'll be refunded ₹170."). */
  description?: ReactNode;
  children?: ReactNode;
  /** Primary first, then secondary; stacked on mobile. */
  actions: ReactNode;
  /** Where focus goes on close when the dialog has no `DialogTrigger` (a controlled dialog); call `preventDefault`. */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/40 animate-fade-in" />
      <RadixDialog.Content
        {...(description === undefined ? { 'aria-describedby': undefined } : {})}
        {...(onCloseAutoFocus === undefined ? {} : { onCloseAutoFocus })}
        className={
          'fixed inset-x-0 bottom-0 z-50 flex max-h-[90dvh] flex-col gap-4 overflow-y-auto rounded-t-card bg-surface ' +
          'px-5 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-xl animate-scale-in focus:outline-none ' +
          'sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[calc(100%-2rem)] sm:max-w-task ' +
          'sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-card sm:p-6'
        }
      >
        <div aria-hidden="true" className="mx-auto h-1.5 w-10 rounded-full bg-border sm:hidden" />
        <RadixDialog.Title className="text-h2 font-extrabold">{title}</RadixDialog.Title>
        {description !== undefined && (
          <RadixDialog.Description className="text-body text-muted">
            {description}
          </RadixDialog.Description>
        )}
        {children}
        <div className="flex flex-col gap-2 sm:flex-row-reverse">{actions}</div>
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}
