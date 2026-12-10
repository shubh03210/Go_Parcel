// Event catalogue (architecture §7.5; platform spec §5.1, test T-EVT-01).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EVENTS, FORBIDDEN_PAYLOAD_WORDS, isEventName } from '../src/events.js';

const DOCS = ['architecture/GOPARCEL_ARCHITECTURE.md', 'modules/platform.md']
  .map((p) => readFileSync(resolve(__dirname, '../../../docs/approved', p), 'utf8'))
  .join('\n');

/** Every field path of a schema, through objects, optionals, nullables and arrays. */
function fieldPaths(schema: z.ZodType, prefix = ''): string[] {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    return fieldPaths(schema.unwrap() as z.ZodType, prefix);
  }
  if (schema instanceof z.ZodArray) return fieldPaths(schema.element as z.ZodType, prefix);
  if (schema instanceof z.ZodObject) {
    return Object.entries(schema.shape as Record<string, z.ZodType>).flatMap(([key, child]) => [
      `${prefix}${key}`,
      ...fieldPaths(child, `${prefix}${key}.`),
    ]);
  }
  return [];
}

const words = (field: string): string[] =>
  field
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_\W]+/)
    .filter(Boolean);

describe('event catalogue', () => {
  it('names are <module>.<aggregate>.<fact> and appear in the approved documents', () => {
    for (const name of Object.keys(EVENTS)) {
      expect(name).toMatch(/^[a-z]+\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/);
      expect(DOCS, `${name} is not named in the approved documents`).toContain(`\`${name}\``);
    }
  });

  it('T-EVT-01: no payload field carries personal data', () => {
    const forbidden = new Set<string>(FORBIDDEN_PAYLOAD_WORDS);
    for (const [name, schema] of Object.entries(EVENTS)) {
      for (const field of fieldPaths(schema)) {
        const last = field.split('.').pop() ?? field;
        const bad = words(last).filter((w) => forbidden.has(w));
        expect(bad, `${name}: field ${field}`).toEqual([]);
      }
    }
  });

  it('the forbidden-word check catches personal fields', () => {
    const probe = z.object({
      recipientPhone: z.string(),
      nested: z.object({ otp_code: z.string() }),
    });
    const flagged = fieldPaths(probe).filter((f) =>
      words(f.split('.').pop() ?? f).some((w) =>
        (FORBIDDEN_PAYLOAD_WORDS as readonly string[]).includes(w),
      ),
    );
    expect(flagged).toEqual(['recipientPhone', 'nested.otp_code']);
  });

  it('payloads are strict and validated', () => {
    expect(isEventName('platform.config.changed')).toBe(true);
    expect(isEventName('nope.nope.nope')).toBe(false);
    expect(() =>
      EVENTS['platform.config.changed'].parse({ key: 'K', version: 1, extra: 1 }),
    ).toThrow();
  });
});
