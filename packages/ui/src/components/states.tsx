// Empty state and skeleton (Design Brief §10, PRD §5.7).
import type { ReactNode } from 'react';
import { cn } from './cn.js';

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon?: ReactNode;
  title: string;
  /** One line of help. */
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-card border border-dashed border-border bg-surface px-6 py-10 text-center">
      {icon !== undefined && (
        <span
          aria-hidden="true"
          className="flex size-14 items-center justify-center rounded-control bg-primary-light text-primary [&_svg]:size-7"
        >
          {icon}
        </span>
      )}
      <p className="text-h3">{title}</p>
      {children !== undefined && <div className="text-body text-muted">{children}</div>}
      {action}
    </div>
  );
}

/** A block matching the final layout; the pulse stops under reduced motion. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'animate-pulse rounded-control bg-border motion-reduce:animate-none',
        className,
      )}
    />
  );
}
