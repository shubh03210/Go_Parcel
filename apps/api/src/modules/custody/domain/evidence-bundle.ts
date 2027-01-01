// The evidence-export bundle format (custody spec §9.6, OP-13; arch §8.10 step 7; P6-06). Pure functions, no I/O.
// - Canonical JSON (RFC 8785 subset: sorted keys, no whitespace, integers only), so the signed manifest bytes are the
//   same whatever produced them and a verifier can re-derive them.
// - A ZIP (PKWARE APPNOTE 6.3) with every entry STORED (no compression): photos are already compressed, and stored
//   entries keep each original byte-identical and checkable by its SHA-256. No ZIP64 (the purpose limit is 100 MiB).
//   Entry times are the export's creation time, so the same export always gives the same bytes.
// The verifier (`scripts/evidence-verify.mts`) is written separately on purpose: it reads the ZIP with its own code, so a
// bug here cannot hide itself from verification.
import { crc32 } from 'node:zlib';

export type CanonicalValue =
  | string
  | number
  | boolean
  | null
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

/** RFC 8785-style canonical JSON for strings, integers, booleans, null, arrays and objects. */
export function canonicalJson(value: CanonicalValue): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('canonical JSON takes safe integers only');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${(value as readonly CanonicalValue[]).map((v) => canonicalJson(v)).join(',')}]`;
  }
  const object = value as { readonly [key: string]: CanonicalValue };
  // Default sort compares UTF-16 code units, as RFC 8785 §3.2.3 requires.
  const keys = Object.keys(object).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(object[k] ?? null)}`).join(',')}}`;
}

export interface ZipEntry {
  /** Path inside the archive (ASCII, `/`-separated). */
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** MS-DOS date and time of `at` (UTC). */
function dosDateTime(at: Date): { time: number; date: number } {
  const year = Math.max(1980, at.getUTCFullYear());
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  };
}

const UTF8_NAMES = 0x0800;
const VERSION = 20;

/** A ZIP of `entries` in order, every entry STORED. */
export function buildZip(entries: readonly ZipEntry[], at: Date): Buffer {
  const { time, date } = dosDateTime(at);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.name) || !/^[A-Za-z0-9._/-]+$/.test(entry.name)) {
      throw new Error(`zip: bad or repeated entry name ${entry.name}`);
    }
    seen.add(entry.name);
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.bytes);
    const size = entry.bytes.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(0, 8); // STORED
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(VERSION, 4);
    central.writeUInt16LE(VERSION, 6);
    central.writeUInt16LE(UTF8_NAMES, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, Buffer.from(entry.bytes));
    centrals.push(central, name);
    offset += local.length + name.length + size;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  if (offset > 0xffffffff || entries.length > 0xffff)
    throw new Error('zip: too large without ZIP64');
  return Buffer.concat([...locals, directory, end]);
}
