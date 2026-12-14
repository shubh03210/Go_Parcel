// Fixture data of the fake train-data and routing adapters (network spec §6.2, OP-23): made-up trains on the alpha
// seed corridor Indore – Bhopal – Satna (P3-02 seeds), so local development, CI and the Stage A demo can prefill
// stops and compute route distances before a vendor is chosen. Station codes are the seed's; train numbers,
// times and distances are invented (approximate) and are not real Indian Railways data.

/** One scheduled stop of a fixture train: day offset, times of day (IST, `HH:mm`) and km from the origin. */
export interface FixtureStop {
  readonly code: string;
  readonly day: number;
  readonly arr: string | null;
  readonly dep: string | null;
  readonly km: number;
}

export interface FixtureTrain {
  readonly number: string;
  /** Days of the week it starts on (0 = Sunday … 6 = Saturday, by the start date). */
  readonly runsOn: readonly number[];
  readonly stops: readonly FixtureStop[];
}

const DAILY = [0, 1, 2, 3, 4, 5, 6] as const;

/**
 * Fixture trains. `12345` runs Indore → Satna by day and stops at one station that is not on the master list
 * (`ZZQ`, to exercise OP-16); `54321` runs Satna → Indore overnight (day offsets). `99999` is not here: the fake
 * always answers it with ProviderUnavailable.
 */
export const FIXTURE_TRAINS: readonly FixtureTrain[] = [
  {
    number: '12345',
    runsOn: DAILY,
    stops: [
      { code: 'INDB', day: 0, arr: null, dep: '06:00', km: 0 },
      { code: 'DWX', day: 0, arr: '06:40', dep: '06:42', km: 38 },
      { code: 'ZZQ', day: 0, arr: '07:10', dep: '07:11', km: 70 },
      { code: 'MKC', day: 0, arr: '07:35', dep: '07:37', km: 102 },
      { code: 'SEH', day: 0, arr: '08:45', dep: '08:47', km: 178 },
      { code: 'BPL', day: 0, arr: '09:25', dep: '09:35', km: 215 },
      { code: 'BHS', day: 0, arr: '10:20', dep: '10:22', km: 269 },
      { code: 'BINA', day: 0, arr: '11:30', dep: '11:35', km: 353 },
      { code: 'SGO', day: 0, arr: '12:40', dep: '12:42', km: 428 },
      { code: 'DMO', day: 0, arr: '13:50', dep: '13:52', km: 506 },
      { code: 'KMZ', day: 0, arr: '15:20', dep: '15:25', km: 616 },
      { code: 'MYR', day: 0, arr: '16:15', dep: '16:17', km: 680 },
      { code: 'STA', day: 0, arr: '17:00', dep: null, km: 718 },
    ],
  },
  {
    number: '54321',
    runsOn: DAILY,
    stops: [
      { code: 'STA', day: 0, arr: null, dep: '21:00', km: 0 },
      { code: 'KTE', day: 0, arr: '22:20', dep: '22:30', km: 98 },
      { code: 'JBP', day: 0, arr: '23:40', dep: '23:50', km: 189 },
      { code: 'ET', day: 1, arr: '04:10', dep: '04:20', km: 434 },
      { code: 'RKMP', day: 1, arr: '05:40', dep: '05:45', km: 526 },
      { code: 'BPL', day: 1, arr: '06:00', dep: '06:10', km: 532 },
      { code: 'UJN', day: 1, arr: '09:15', dep: '09:20', km: 716 },
      { code: 'INDB', day: 1, arr: '10:45', dep: null, km: 795 },
    ],
  },
];

/** The fake always answers this train with ProviderUnavailable (network spec §6.2). */
export const UNAVAILABLE_TRAIN = '99999';

/**
 * Place pairs with no road route in the fake routing adapter (network spec §6.2), by coordinates as seeded:
 * Nadra Bus Stand (Bhopal) → Satna Bus Stand, so a bus trip on that pair shows the city-pair fallback and the
 * route-distance review locally.
 */
export const FIXTURE_NO_ROUTE: readonly (readonly [
  { readonly lat: number; readonly lon: number },
  { readonly lat: number; readonly lon: number },
])[] = [
  [
    { lat: 23.265, lon: 77.404 },
    { lat: 24.579, lon: 80.829 },
  ],
];
