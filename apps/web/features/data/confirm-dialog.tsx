'use client';
// The dialog behind `Confirm` (confirm.tsx), in its own chunk.
import { buttonClasses, Dialog, DialogClose, DialogContent } from '@goparcel/ui';
import type { ReactNode } from 'react';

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
