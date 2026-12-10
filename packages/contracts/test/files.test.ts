// Stored-file contract (P1-15; platform spec §8): object keys and purposes.
import { describe, expect, it } from 'vitest';
import { EVENTS } from '../src/events.js';
import { FILE_PURPOSES, parseObjectKey, SHA256_HEX } from '../src/files.js';

const ENTITY = '0193b0a0-0000-7000-8000-0000000000e1';
const FILE = '0193b0a0-0000-7000-8000-000000000001';

describe('files contract', () => {
  it('parses <purpose>/<entity id>/<uuidv7>.<ext>', () => {
    expect(parseObjectKey(`evidence/${ENTITY}/${FILE}.jpg`)).toEqual({
      purpose: 'evidence',
      entityId: ENTITY,
      fileId: FILE,
      contentType: 'image/jpeg',
    });
    expect(parseObjectKey(`evidence/${ENTITY}/${FILE}.webp`)?.contentType).toBe('image/webp');
  });

  it('refuses anything else', () => {
    for (const key of [
      `evidence/${ENTITY}/${FILE}.png`,
      `evidence/${ENTITY}/${FILE}.JPG`,
      `photos/${ENTITY}/${FILE}.jpg`,
      `evidence/${ENTITY}/0193b0a0-0000-4000-8000-000000000001.jpg`, // not v7
      `evidence/${ENTITY}/../${FILE}.jpg`,
      `/evidence/${ENTITY}/${FILE}.jpg`,
      `evidence/${ENTITY}/${FILE}.jpg/x`,
    ]) {
      expect(parseObjectKey(key), key).toBeNull();
    }
  });

  it('evidence takes JPEG and WebP up to 10 MB', () => {
    expect(FILE_PURPOSES.evidence).toEqual({
      contentTypes: ['image/jpeg', 'image/webp'],
      maxBytes: 10 * 1024 * 1024,
    });
  });

  it('platform.file.verified accepts only a valid key and a hex SHA-256', () => {
    const sha256 = 'a'.repeat(64);
    expect(SHA256_HEX.test(sha256)).toBe(true);
    const event = EVENTS['platform.file.verified'];
    expect(
      event.safeParse({ purpose: 'evidence', objectKey: `evidence/${ENTITY}/${FILE}.jpg`, sha256 })
        .success,
    ).toBe(true);
    expect(event.safeParse({ purpose: 'evidence', objectKey: '../x', sha256 }).success).toBe(false);
    expect(
      event.safeParse({
        purpose: 'evidence',
        objectKey: `evidence/${ENTITY}/${FILE}.jpg`,
        sha256: 'A'.repeat(64),
      }).success,
    ).toBe(false);
  });
});
