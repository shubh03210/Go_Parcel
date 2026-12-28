// The projection of the two pricing config keys into one effective set of bands and prices (shipments spec §8.2,
// OP-10). `config:apply` validates each key alone (bands contiguous from 0, prices positive); this adds the checks
// across the two keys before anything is written. Problems name codes and size classes, never prices.
import type { ConfigValue } from '@goparcel/contracts';
import type { PriceBand, PriceEntry } from './price.js';

export interface PriceSet {
  readonly bands: readonly PriceBand[];
  readonly prices: readonly PriceEntry[];
}

export type Projection = PriceSet | { readonly problems: readonly string[] };

export function projectPriceConfig(
  bands: ConfigValue<'CFG-DISTANCE-BANDS'>,
  table: ConfigValue<'PRICE_TABLE'>,
): Projection {
  const problems: string[] = [];
  const codes = new Set<string>();
  for (const band of bands) {
    if (codes.has(band.code)) problems.push(`CFG-DISTANCE-BANDS: band ${band.code} appears twice`);
    codes.add(band.code);
  }
  const seen = new Set<string>();
  for (const entry of table) {
    const key = `${entry.sizeClass}×${entry.band}`;
    if (!codes.has(entry.band)) {
      problems.push(`PRICE_TABLE: ${key} names a band that CFG-DISTANCE-BANDS does not have`);
    }
    if (seen.has(key)) problems.push(`PRICE_TABLE: ${key} appears twice`);
    seen.add(key);
  }
  if (problems.length > 0) return { problems };
  return {
    bands: bands.map((b) => ({ code: b.code, minM: b.fromM, maxM: b.toM })),
    prices: table.map((p) => ({ sizeClass: p.sizeClass, band: p.band, pricePaise: p.pricePaise })),
  };
}
