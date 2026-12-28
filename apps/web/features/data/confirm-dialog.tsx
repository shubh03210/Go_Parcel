'use client';
// The dialog behind `Confirm` (confirm.tsx), in its own chunk.
//
// The dialog's scroll lock adds a <style> element. Under the staff console's strict CSP (style-src with a nonce,
// architecture §9.4) it needs the page's nonce: `get-nonce` is where that library looks for it, so the nonce of
// Next's own scripts (readable as the `nonce` property, not the hidden attribute) is handed over before any dialog
// mounts. Pages without that CSP have no nonce and nothing changes.
import { buttonClasses, Dialog, DialogClose, DialogContent } from '@goparcel/ui';
import { setNonce } from 'get-nonce';
import type { ReactNode } from 'react';

if (typeof document !== 'undefined') {
  const nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce;
  if (nonce !== undefined && nonce !== '') setNonce(nonce);
}

export interface ConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  /** The primary (or danger) action button. */
  action: ReactNode;
  /** The label of the secondary button that closes the dialog. */
  closeLabel: string;
}

export type ConfirmDialogProps = ConfirmProps & { opener: { current: HTMLElement | null } };

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  action,
  closeLabel,
  opener,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={title}
        description={description}
        onCloseAutoFocus={(event) => {
          if (opener.current === null) return;
          event.preventDefault();
          opener.current.focus();
        }}
        actions={
          <>
            {action}
            <DialogClose className={buttonClasses({ variant: 'outline' })}>
              {closeLabel}
            </DialogClose>
          </>
        }
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}
