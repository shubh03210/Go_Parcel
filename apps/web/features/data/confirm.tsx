'use client';
// Confirmation dialogs loaded on first use (Design Brief §10, W16): the dialog code (Radix, about 14 KB gzip) stays
// out of the first load of the trip and parcel screens (170 KB budget, TRD TD-13) and arrives when one opens.
// Controlled: the page keeps `open`, so a failed action can keep the dialog open or close it. Focus goes back to
// the element that opened it.
import { type ComponentType, useLayoutEffect, useRef, useState } from 'react';
import type { ConfirmDialogProps, ConfirmProps } from './confirm-dialog';

export type { ConfirmProps };

export function Confirm(props: ConfirmProps) {
  const [Dialog, setDialog] = useState<ComponentType<ConfirmDialogProps> | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  // Before the dialog moves focus in (its effects run after layout effects), remember the opener.
  useLayoutEffect(() => {
    if (!props.open) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (Dialog === null) {
      void import('./confirm-dialog').then((m) => {
        setDialog(() => m.ConfirmDialog);
      });
    }
  }, [props.open, Dialog]);
  return Dialog === null ? null : <Dialog {...props} opener={opener} />;
}
