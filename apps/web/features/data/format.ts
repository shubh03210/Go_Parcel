'use client';
// Numbers, money and times on the trip and parcel screens (Design Brief §5): India time, rupees from paise with
// tabular figures, kilograms from grams. Form fields take India wall-clock time (`datetime-local`).
import { useFormatter } from 'next-intl';

const IST_OFFSET_MS = 330 * 60_000;

/** `YYYY-MM-DDTHH:mm` in India time → ISO instant; undefined when empty or malformed. */
export function istToIso(local: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return undefined;
  const ms = Date.parse(`${local}:00+05:30`);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/** ISO instant → `YYYY-MM-DDTHH:mm` in India time, for a `datetime-local` field. */
export function isoToIst(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 16);
}

/** Adds minutes to an ISO instant. */
export const plusMinutes = (iso: string, minutes: number): string =>
  new Date(Date.parse(iso) + minutes * 60_000).toISOString();

export const rupees = (paise: number): number => paise / 100;

export function useFormat() {
  const f = useFormatter();
  return {
    money: (paise: number): string =>
      f.number(paise / 100, {
        style: 'currency',
        currency: 'INR',
        maximumFractionDigits: paise % 100 === 0 ? 0 : 2,
      }),
    kg: (grams: number): string => `${f.number(grams / 1000, { maximumFractionDigits: 2 })} kg`,
    km: (metres: number): string => `${f.number(metres / 1000, { maximumFractionDigits: 0 })} km`,
    dateTime: (iso: string): string =>
      f.dateTime(new Date(iso), {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }),
    date: (iso: string): string =>
      f.dateTime(new Date(iso), { day: 'numeric', month: 'short', year: 'numeric' }),
    time: (iso: string): string =>
      f.dateTime(new Date(iso), { hour: '2-digit', minute: '2-digit' }),
  };
}

export type Format = ReturnType<typeof useFormat>;
