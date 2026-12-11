// Staff console menu (App Flow §11.1, Design Brief §11.17). Paths are as staff see them on the admin host,
// where `/x` is served from app/(admin)/admin/x (proxy.ts). The config, master-data and audit editors are
// [2] (pilot: reviewed changes and SQL views), so they have no entry.
import {
  BadgeCheck,
  Banknote,
  ClipboardCheck,
  Headset,
  LayoutDashboard,
  type LucideIcon,
  MapPinned,
  Package,
  Route,
  Scale,
  ShieldAlert,
  ShieldCheck,
  ToggleRight,
  Truck,
  UserCog,
  Users,
  Ticket,
  Undo2,
} from 'lucide-react';

export type ConsoleSection =
  | 'kyc'
  | 'tickets'
  | 'routes'
  | 'deliveries'
  | 'trips'
  | 'parcels'
  | 'cancellation-reviews'
  | 'disputes'
  | 'custody'
  | 'risk'
  | 'users'
  | 'support'
  | 'finance'
  | 'switches'
  | 'approvals'
  | 'staff';

export interface ConsoleItem {
  /** Route segment under /admin, or '' for the dashboard. */
  slug: ConsoleSection | '';
  icon: LucideIcon;
  /** Shown as a queue tile on the dashboard (Design Brief §11.17 dashboard variant). */
  queue?: true;
}

export interface ConsoleGroup {
  key: 'overview' | 'review' | 'monitor' | 'people' | 'controls';
  items: readonly ConsoleItem[];
}

export const CONSOLE_GROUPS: readonly ConsoleGroup[] = [
  { key: 'overview', items: [{ slug: '', icon: LayoutDashboard }] },
  {
    key: 'review',
    items: [
      { slug: 'kyc', icon: BadgeCheck, queue: true },
      { slug: 'tickets', icon: Ticket, queue: true },
      { slug: 'routes', icon: MapPinned, queue: true },
      { slug: 'cancellation-reviews', icon: Undo2, queue: true },
      { slug: 'disputes', icon: Scale, queue: true },
      { slug: 'custody', icon: ShieldCheck, queue: true },
      { slug: 'risk', icon: ShieldAlert, queue: true },
    ],
  },
  {
    key: 'monitor',
    items: [
      { slug: 'deliveries', icon: Truck, queue: true },
      { slug: 'trips', icon: Route },
      { slug: 'parcels', icon: Package },
    ],
  },
  {
    key: 'people',
    items: [
      { slug: 'users', icon: Users },
      { slug: 'support', icon: Headset, queue: true },
      { slug: 'finance', icon: Banknote, queue: true },
    ],
  },
  {
    key: 'controls',
    items: [
      { slug: 'switches', icon: ToggleRight },
      { slug: 'approvals', icon: ClipboardCheck, queue: true },
      { slug: 'staff', icon: UserCog },
    ],
  },
];

export const CONSOLE_ITEMS: readonly ConsoleItem[] = CONSOLE_GROUPS.flatMap((g) => g.items);

export const CONSOLE_SECTIONS: ReadonlySet<string> = new Set(
  CONSOLE_ITEMS.map((i) => i.slug).filter((s) => s !== ''),
);

/** Message key under `admin.nav` for an item. */
export function navKey(slug: ConsoleItem['slug']): string {
  return slug === '' ? 'dashboard' : slug;
}

/** Visible path on the admin host. */
export function consoleHref(slug: ConsoleItem['slug']): string {
  return `/${slug}`;
}

/**
 * Active item for a pathname. Accepts both the visible path (/kyc) and the internal one (/admin/kyc), since
 * the rewrite in proxy.ts can surface either.
 */
export function isConsoleActive(pathname: string, slug: ConsoleItem['slug']): boolean {
  const path = pathname.replace(/^\/admin(?=\/|$)/, '') || '/';
  if (slug === '') return path === '/';
  return path === `/${slug}` || path.startsWith(`/${slug}/`);
}
