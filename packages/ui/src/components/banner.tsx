// In-page banner (Design Brief §10, §10.2): radius 12, icon left, text, optional action right. The
// `system` tone (dark, amber stripe) is reserved for SIMULATION.
import type { ReactNode } from 'react';
import { cn } from './cn.js';

export type BannerTone = 'info' | 'success' | 'warning' | 'error' | 'system';

const TONES: Record<BannerTone, string> = {
  info: 'bg-primary-light text-info-text',
  success: 'bg-success-light text-success-text',
  warning: 'bg-warning-light text-warning-text',
  error: 'bg-danger-light text-danger-text',
  system: 'border-l-4 border-accent bg-dark text-white',
};

export function Banner({
  tone,
  icon,
  action,
  children,
  live = false,
}: {
  tone: BannerTone;
  icon?: ReactNode;
  /** A link or small button, e.g. "Pay dues". */
  action?: ReactNode;
  children: ReactNode;
  /** Announce when it appears (errors raised by an action). */
  live?: boolean;
}) {
  return (
    <div
      role={live ? 'alert' : undefined}
      className={cn(
        'flex items-start gap-3 rounded-control px-4 py-3 text-body font-semibold',
        TONES[tone],
      )}
    >
      {icon !== undefined && (
        <span aria-hidden="true" className="mt-0.5 shrink-0 [&_svg]:size-4">
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">{children}</div>
      {action !== undefined && <div className="shrink-0">{action}</div>}
    </div>
  );
}
