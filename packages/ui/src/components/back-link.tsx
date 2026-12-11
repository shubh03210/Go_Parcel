// Back link on detail pages (Design Brief §10): arrow + label, muted → dark on hover. Pass the app's link
// component (next/link) as `as` so navigation stays client-side.
import type { ComponentType, ReactNode } from 'react';

interface LinkLikeProps {
  href: string;
  className?: string;
  children?: ReactNode;
}

export function BackLink({
  href,
  children,
  as: Link = 'a',
}: {
  href: string;
  children: string;
  as?: ComponentType<LinkLikeProps> | 'a';
}) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-11 items-center gap-1.5 text-body font-semibold text-muted hover:text-dark"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m12 19-7-7 7-7" />
        <path d="M19 12H5" />
      </svg>
      {children}
    </Link>
  );
}
