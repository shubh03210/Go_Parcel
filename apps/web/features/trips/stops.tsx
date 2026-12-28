'use client';
// A trip's stops in order (W5 stop rows, W7 route card): place, times, halt with the short-halt badge (PD-24),
// and after publish the route distance with its source (PD-37).
import { StatusBadge } from '@goparcel/ui';
import { useLocale, useTranslations } from 'next-intl';
import type { Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { localName, type MasterData } from '../data/master-data';

type Stop = Schemas['TripStop'];

export function StopList({
  stops,
  master,
  showDistance = false,
}: {
  stops: readonly Stop[];
  master: MasterData;
  showDistance?: boolean;
}) {
  const t = useTranslations('trips');
  const locale = useLocale();
  const f = useFormat();
  return (
    <ol className="flex flex-col gap-0" data-testid="trip-stops">
      {stops.map((stop, i) => {
        const place = master.place(stop.placeId);
        const arrival = stop.schedArrival;
        const departure = stop.schedDeparture;
        const delayed =
          stop.estArrival !== null && arrival !== null && stop.estArrival !== arrival
            ? stop.estArrival
            : undefined;
        return (
          <li key={stop.id} className="flex gap-3 py-2 first:pt-0 last:pb-0">
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-light text-small font-bold text-primary"
            >
              {i + 1}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-body font-semibold">
                {localName(place, locale) ?? t('unknownPlace')}
                {place !== undefined && place.code !== null && (
                  <span className="ml-1 text-small text-muted">({place.code})</span>
                )}
              </span>
              <span className="text-small text-muted tabular-nums">
                {i === 0 && departure !== null
                  ? t('departs', { time: f.dateTime(departure) })
                  : arrival !== null
                    ? t('arrives', { time: f.dateTime(arrival) })
                    : t('timeNotSet')}
                {delayed !== undefined && (
                  <span className="ml-1 font-semibold text-warning-text">
                    {t('nowExpected', { time: f.time(delayed) })}
                  </span>
                )}
              </span>
              <span className="flex flex-wrap items-center gap-2 text-small text-muted">
                {stop.haltMinutes !== null && i > 0 && i < stops.length - 1 && (
                  <span>{t('halt', { minutes: stop.haltMinutes })}</span>
                )}
                {stop.shortHalt && i > 0 && i < stops.length - 1 && (
                  <StatusBadge tone="attention">{t('shortHalt')}</StatusBadge>
                )}
                {showDistance && stop.cumDistanceM !== null && i > 0 && (
                  <span>
                    {f.km(stop.cumDistanceM)}
                    {stop.distanceSource !== null &&
                      ` · ${t(`distanceSource.${stop.distanceSource}`)}`}
                  </span>
                )}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
