'use client';
// The master list for the trip and parcel screens (network spec §10.1; ROUTE-001, ROUTE-002): cities for the parcel
// form and every active place (stations, bus stands, public meeting points) for trip stops and names. Read once per
// tab and shared by every screen; a failed read is tried again on the next screen that needs it.
import { useEffect, useState } from 'react';
import { call, type Failure } from '../auth/call';
import { api, type Schemas } from '../auth/client';

export type City = Schemas['City'];
export type Place = Schemas['Place'];

export interface MasterData {
  readonly cities: readonly City[];
  readonly places: readonly Place[];
  readonly city: (id: string | null | undefined) => City | undefined;
  readonly place: (id: string | null | undefined) => Place | undefined;
}

let pending: Promise<MasterData | Failure> | undefined;

function load(): Promise<MasterData | Failure> {
  pending ??= Promise.all([call(api.GET('/api/v1/cities')), call(api.GET('/api/v1/places'))]).then(
    ([cities, places]) => {
      if (!cities.ok || !places.ok) {
        pending = undefined;
        return cities.ok ? (places as Failure) : cities;
      }
      const cityById = new Map(cities.data.items.map((c) => [c.id, c]));
      const placeById = new Map(places.data.items.map((p) => [p.id, p]));
      return {
        cities: cities.data.items,
        places: places.data.items,
        city: (id) => (id === null || id === undefined ? undefined : cityById.get(id)),
        place: (id) => (id === null || id === undefined ? undefined : placeById.get(id)),
      };
    },
  );
  return pending;
}

export type MasterState =
  { kind: 'loading' } | { kind: 'error'; failure: Failure } | { kind: 'ready'; data: MasterData };

export function useMasterData(): { state: MasterState; retry: () => void } {
  const [state, setState] = useState<MasterState>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    void load().then((result) => {
      if (!live) return;
      setState(
        'ok' in result ? { kind: 'error', failure: result } : { kind: 'ready', data: result },
      );
    });
    return () => {
      live = false;
    };
  }, [round]);
  return {
    state,
    retry: () => {
      setState({ kind: 'loading' });
      setRound((r) => r + 1);
    },
  };
}

/** The place or city name in the chosen language: the Hindi name only where a native speaker wrote one. */
export function localName(
  item: { name: string; nameHi: string | null } | undefined,
  locale: string,
): string | undefined {
  if (item === undefined) return undefined;
  return locale === 'hi' && item.nameHi !== null ? item.nameHi : item.name;
}
