import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { colors, contrastRatio, failingPairs, fillOnly, textPairs } from '../src/tokens.js';

const css = readFileSync(resolve(import.meta.dirname, '../src/tokens.css'), 'utf8');

/** `--color-x: #hex;` declarations of the theme, lower-cased. */
function cssColors(): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.matchAll(/--color-([a-z-]+):\s*(#[0-9a-fA-F]{6});/g)) {
    if (m[1] && m[2]) out.set(m[1], m[2].toLowerCase());
  }
  return out;
}

describe('design tokens (DD-2, Design Brief §4)', () => {
  it('declares every colour token in the Tailwind theme with the same value', () => {
    const declared = cssColors();
    for (const [name, hex] of Object.entries(colors)) {
      expect(declared.get(name), `--color-${name}`).toBe(hex);
    }
  });

  it('declares no colour that is not a token (white and black aside)', () => {
    const extra = [...cssColors().keys()].filter(
      (k) => !(k in colors) && k !== 'white' && k !== 'black',
    );
    expect(extra).toEqual([]);
  });

  it.each(textPairs)('$text on $on meets WCAG AA ($min : 1)', ({ text, on, min }) => {
    expect(contrastRatio(colors[text], colors[on])).toBeGreaterThanOrEqual(min);
  });

  it('keeps fill-only colours below AA on white, so they are never used for text (§4.3)', () => {
    for (const token of fillOnly) {
      expect(contrastRatio(colors[token], colors.surface), token).toBeLessThan(4.5);
    }
  });

  it.each(failingPairs)(
    '$text on $on stays below AA, so the -text token is used (§4.3)',
    ({ text, on }) => {
      expect(contrastRatio(colors[text], colors[on])).toBeLessThan(4.5);
    },
  );

  it('matches the ratios quoted in the brief (§4.3)', () => {
    expect(contrastRatio(colors.dark, colors.surface)).toBeCloseTo(17.9, 0);
    expect(contrastRatio(colors.primary, colors.surface)).toBeCloseTo(7.4, 0);
    expect(contrastRatio(colors.muted, colors.surface)).toBeCloseTo(4.8, 0);
    expect(contrastRatio(colors['danger-text'], colors['danger-light'])).toBeCloseTo(5.9, 0);
  });

  it('removes Tailwind defaults so only the brief tokens exist', () => {
    expect(css).toContain('--color-*: initial;');
    expect(css).toContain('--text-*: initial;');
    expect(css).toContain('--radius-*: initial;');
  });

  it('turns motion off for prefers-reduced-motion (§9)', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });
});
