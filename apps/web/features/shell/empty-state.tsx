// Empty state (Design Brief §7): radius 16, dashed border. Used by screens that have nothing to show yet.
import type { ReactNode } from 'react';

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-card border border-dashed border-border bg-surface px-6 py-10 text-center">
      <p className="text-h3">{title}</p>
      {children && <div className="text-body text-muted">{children}</div>}
    </div>
  );
}
