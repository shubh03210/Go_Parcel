// Status badge (Design Brief §10, §10.1): a pill with a word, never colour alone. Callers map a state to
// its tone with the §10.1 table and pass the plain words from the copy file, never the raw state name.
import type { ReactNode } from 'react';
import { cn } from './cn.js';

export type BadgeTone = 'neutral' | 'attention' | 'active' | 'success' | 'problem';

const TONES: Record<BadgeTone, string> = {
  neutral: 'bg-border text-dark',
  attention: 'bg-warning-light text-warning-text',
  active: 'bg-primary-light text-primary',
  success: 'bg-success-light text-success-text',
  problem: 'bg-danger-light text-danger-text',
};

export function StatusBadge({
  tone,
  icon,
  children,
}: {
  tone: BadgeTone;
  icon?: ReactNode;
  children: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-overline uppercase whitespace-nowrap',
        TONES[tone],
      )}
    >
      {icon}
      {children}
    </span>
  );
}
