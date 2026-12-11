// Generates the favicon and PWA icons (Design Brief §3.1) from the mark SVG. Run after the mark changes
// (`pnpm --filter @goparcel/web brand:icons`) and commit public/icons/. The mark is the interim flat
// redraw; the design pass (DD-1) replaces public/brand/goparcel-mark.svg and this script is run again.
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';

const root = resolve(import.meta.dirname, '..');
const mark = readFileSync(resolve(root, 'public/brand/goparcel-mark.svg'));
const out = resolve(root, 'public/icons');
mkdirSync(out, { recursive: true });

const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

/** The mark at `share` of a `size` square, centred on `background`. */
async function icon(
  file: string,
  size: number,
  share: number,
  background: typeof WHITE,
): Promise<void> {
  const inner = Math.round(size * share);
  const art = await sharp(mark, { density: 1200 }).resize(inner, inner).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background } })
    .composite([{ input: art, gravity: 'center' }])
    .png({ compressionLevel: 9, palette: size <= 64 })
    .toFile(resolve(out, file));
  process.stdout.write(`${file} ${String(size)}×${String(size)}\n`);
}

await icon('icon-16.png', 16, 1, CLEAR);
await icon('icon-32.png', 32, 1, CLEAR);
await icon('apple-touch-icon.png', 180, 0.78, WHITE);
await icon('icon-192.png', 192, 0.9, CLEAR);
await icon('icon-512.png', 512, 0.9, CLEAR);
// Maskable: the mark stays inside the 80 % safe circle on a solid background.
await icon('icon-maskable-512.png', 512, 0.6, WHITE);
