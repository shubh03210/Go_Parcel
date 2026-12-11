// Design tokens (DD-2) as data: the single source the CSS theme in tokens.css is checked against.
// Values are Design Brief §4–§9; change them there first (docs lifecycle), then here and in tokens.css.

/** Light theme colours (Design Brief §4.1, TD-08). Hex, lower case. */
export const colors = {
  primary: '#00605b',
  'primary-dark': '#004a46',
  'primary-light': '#d5efed',
  accent: '#f2a51a',
  dark: '#0f172a',
  muted: '#64748b',
  bg: '#f8fafc',
  surface: '#ffffff',
  border: '#e2e8f0',
  success: '#16a34a',
  'success-text': '#15803d',
  'success-light': '#dcfce7',
  warning: '#e88900',
  'warning-text': '#b45309',
  'warning-light': '#fef3c7',
  danger: '#dc2626',
  'danger-text': '#b91c1c',
  'danger-light': '#fef2f2',
  'info-text': '#00605b',
  /** Second stop of the one gradient, the hero action card (§4.2). */
  'hero-end': '#115e59',
} as const;

export type ColorToken = keyof typeof colors;

/**
 * Text/background pairs the interface uses, with the minimum ratio each must meet (WCAG 2.1 AA:
 * 4.5 for body text). Design Brief §4.3; every new pair is added here before it is used.
 */
export const textPairs: readonly { text: ColorToken; on: ColorToken; min: number }[] = [
  { text: 'dark', on: 'surface', min: 4.5 },
  { text: 'dark', on: 'bg', min: 4.5 },
  { text: 'primary', on: 'surface', min: 4.5 },
  { text: 'surface', on: 'primary', min: 4.5 },
  { text: 'surface', on: 'dark', min: 4.5 },
  { text: 'muted', on: 'surface', min: 4.5 },
  { text: 'muted', on: 'bg', min: 4.5 },
  { text: 'danger', on: 'surface', min: 4.5 },
  { text: 'danger-text', on: 'danger-light', min: 4.5 },
  { text: 'surface', on: 'danger', min: 4.5 },
  { text: 'success-text', on: 'surface', min: 4.5 },
  { text: 'success-text', on: 'success-light', min: 4.5 },
  { text: 'warning-text', on: 'surface', min: 4.5 },
  { text: 'warning-text', on: 'warning-light', min: 4.5 },
  { text: 'info-text', on: 'primary-light', min: 4.5 },
  { text: 'primary', on: 'primary-light', min: 4.5 },
  // Status badges (§10.1) and banners (§10.2) as built in components/badge.tsx and banner.tsx.
  { text: 'dark', on: 'border', min: 4.5 },
  { text: 'danger-text', on: 'surface', min: 4.5 },
  { text: 'danger', on: 'bg', min: 4.5 },
];

/** Fills that must never carry text on white (Design Brief §4.3: use the `-text` token instead). */
export const fillOnly: readonly ColorToken[] = ['success', 'warning', 'accent'];

/** Pairs the brief forbids for text because they fail AA (Design Brief v1.2 §4.3). */
export const failingPairs: readonly { text: ColorToken; on: ColorToken }[] = [
  { text: 'danger', on: 'danger-light' },
];

/** Breakpoints in px (Design Brief §6): the sidebar appears at `md`, the staff console targets `xl`. */
export const breakpoints = { sm: 640, md: 768, lg: 1024, xl: 1280 } as const;

/** Relative luminance of an sRGB hex colour (WCAG 2.1). */
export function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m?.[1]) throw new Error(`not a #rrggbb colour: ${hex}`);
  const n = Number.parseInt(m[1], 16);
  const channel = (shift: number): number => {
    const c = ((n >> shift) & 0xff) / 255;
    return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

/** WCAG contrast ratio between two hex colours, 1–21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
