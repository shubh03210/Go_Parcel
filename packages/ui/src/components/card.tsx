// Card, hero action card and stat tile (Design Brief §4.2, §7, §10).
import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn.js';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** Tappable card: lifts on hover with a teal border. */
  interactive?: boolean;
}

export function Card({ interactive = false, className, ...rest }: CardProps) {
  return (
    <div
      className={cn(
        'rounded-card border border-border bg-surface p-4 shadow-sm sm:p-5',
        interactive && 'transition-shadow hover:border-primary/30 hover:shadow-md',
        className,
      )}
      {...rest}
    />
  );
}

/** The one gradient in the product: Home "Send a parcel" / "Create trip". */
export function HeroCard({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  /** One white button with teal text (a Button with variant="outline"). */
  action: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 rounded-card bg-linear-135 from-primary to-hero-end p-5 text-white shadow-md">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="flex size-12 shrink-0 items-center justify-center rounded-control bg-white/15"
        >
          {icon}
        </span>
        <div className="flex flex-col gap-1">
          <p className="text-h2">{title}</p>
          {description !== undefined && <p className="text-body text-white/90">{description}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

export function StatTile({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="flex flex-col items-center gap-0.5 rounded-card border border-border bg-surface px-2 py-3 text-center shadow-sm">
      <span className="text-h2 font-extrabold tabular-nums">{value}</span>
      <span className="text-overline normal-case tracking-normal text-muted">{label}</span>
    </div>
  );
}
