// The five destinations of the user app (App Flow §2.1, Design Brief §6): bottom tabs on mobile, the left
// sidebar from 768 px.
import { ClipboardList, House, Menu, Package, Route, type LucideIcon } from 'lucide-react';

export interface NavItem {
  href: string;
  /** Key under `nav` in messages/*.json. */
  label: 'home' | 'parcels' | 'trips' | 'bookings' | 'more';
  icon: LucideIcon;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { href: '/home', label: 'home', icon: House },
  { href: '/parcels', label: 'parcels', icon: Package },
  { href: '/trips', label: 'trips', icon: Route },
  { href: '/bookings', label: 'bookings', icon: ClipboardList },
  { href: '/more', label: 'more', icon: Menu },
];

/** A tab is active on its own route and every route below it. */
export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
