// Envelope v1 for `<name>_enc bytea` columns (spike report §6; architecture §10.2). Self-contained, no key
// table:
//
//   offset  size  field
//   0       1     format version            0x01
//   1       1     KEK provider              0x01 = local (env key), 0x02 = AWS KMS
//   2       2     KEK version (uint16 BE)
//   4       2     wrapped-DEK length L (uint16 BE)
//   6       L     wrapped DEK               local: iv(12) | ct(32) | tag(16); KMS: CiphertextBlob
//   6+L     12    IV
//   18+L    n     ciphertext
//   end-16  16    GCM tag
//
// AAD = format byte || UTF-8 context "<table>.<column>:<rowId>": a value copied to another row or column fails
// to decrypt. The wrapped DEK is not in the AAD: a wrong DEK already fails the tag, and leaving it out lets a
// KEK change (rotation, local → KMS in P10-00a) rewrite only the header without decrypting the data.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Clock } from '../clock/clock.js';

export const FORMAT_V1 = 0x01;
export const KEK_PROVIDER = { LOCAL: 0x01, AWS_KMS: 0x02 } as const;
export type KekProvider = (typeof KEK_PROVIDER)[keyof typeof KEK_PROVIDER];

/** Data keys are reused by a process for at most 1 hour (architecture §10.2). */
export const DEK_TTL_MS = 60 * 60 * 1000;

/** Wraps and unwraps data keys: local KEKs now, an AWS KMS adapter with the same interface in P10-00a. */
export interface KeyWrapper {
  readonly provider: KekProvider;
  /** The version new wraps use. */
  readonly version: number;
  wrap(dek: Buffer): Promise<Buffer>;
  unwrap(wrapped: Buffer, version: number): Promise<Buffer>;
}

/** Local KEKs (`CRYPTO_LOCAL_KEKS`): the highest version wraps; every listed version unwraps. */
export class LocalKeyWrapper implements KeyWrapper {
  readonly provider = KEK_PROVIDER.LOCAL;
  readonly version: number;
  private readonly keks: ReadonlyMap<number, Buffer>;

  constructor(keks: ReadonlyMap<number, Buffer>) {
    if (keks.size === 0) throw new Error('crypto: no local KEK configured');
    for (const [v, k] of keks) {
      if (k.length !== 32) throw new Error(`crypto: local KEK v${String(v)} must be 32 bytes`);
    }
    this.keks = keks;
    this.version = Math.max(...keks.keys());
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- the KMS adapter is asynchronous
  async wrap(dek: Buffer): Promise<Buffer> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.kek(this.version), iv);
    cipher.setAAD(Buffer.from(`goparcel-dek-v${String(this.version)}`));
    return Buffer.concat([iv, cipher.update(dek), cipher.final(), cipher.getAuthTag()]);
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- the KMS adapter is asynchronous
  async unwrap(wrapped: Buffer, version: number): Promise<Buffer> {
    if (wrapped.length !== 60) throw new Error('crypto: malformed wrapped data key');
    const decipher = createDecipheriv('aes-256-gcm', this.kek(version), wrapped.subarray(0, 12));
    decipher.setAAD(Buffer.from(`goparcel-dek-v${String(version)}`));
    decipher.setAuthTag(wrapped.subarray(44, 60));
    return Buffer.concat([decipher.update(wrapped.subarray(12, 44)), decipher.final()]);
  }

  private kek(version: number): Buffer {
    const kek = this.keks.get(version);
    if (kek === undefined) throw new Error(`crypto: unknown local KEK version ${String(version)}`);
    return kek;
  }
}

interface Header {
  readonly provider: number;
  readonly kekVersion: number;
  readonly wrappedDek: Buffer;
  readonly length: number;
}

function parseHeader(envelope: Buffer): Header {
  if (envelope.length < 6 || envelope[0] !== FORMAT_V1)
    throw new Error('crypto: unknown envelope format');
  const wrappedLength = envelope.readUInt16BE(4);
  if (envelope.length < 6 + wrappedLength + 12 + 16) throw new Error('crypto: truncated envelope');
  return {
    provider: envelope[1] ?? 0,
    kekVersion: envelope.readUInt16BE(2),
    wrappedDek: envelope.subarray(6, 6 + wrappedLength),
    length: 6 + wrappedLength,
  };
}

function buildHeader(provider: KekProvider, kekVersion: number, wrappedDek: Buffer): Buffer {
  const header = Buffer.alloc(6);
  header[0] = FORMAT_V1;
  header[1] = provider;
  header.writeUInt16BE(kekVersion, 2);
  header.writeUInt16BE(wrappedDek.length, 4);
  return Buffer.concat([header, wrappedDek]);
}

const aad = (context: string): Buffer =>
  Buffer.concat([Buffer.from([FORMAT_V1]), Buffer.from(context, 'utf8')]);

const MAX_UNWRAPPED = 1_000;

/** Field encryption with envelope v1. `wrappers[0]` wraps new data keys; the others only unwrap. */
export class EnvelopeCrypto {
  private current: { dek: Buffer; header: Buffer; expires: number } | null = null;
  private readonly unwrapped = new Map<string, { dek: Buffer; expires: number }>();

  constructor(
    private readonly wrappers: readonly KeyWrapper[],
    private readonly clock: Clock,
    private readonly dekTtlMs = DEK_TTL_MS,
  ) {
    if (wrappers.length === 0) throw new Error('crypto: no key wrapper configured');
  }

  async encrypt(plaintext: Buffer, context: string): Promise<Buffer> {
    const { dek, header } = await this.currentDek();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dek, iv);
    cipher.setAAD(aad(context));
    return Buffer.concat([
      header,
      iv,
      cipher.update(plaintext),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
  }

  async decrypt(envelope: Buffer, context: string): Promise<Buffer> {
    const header = parseHeader(envelope);
    const dek = await this.dekFor(header);
    const iv = envelope.subarray(header.length, header.length + 12);
    const decipher = createDecipheriv('aes-256-gcm', dek, iv);
    decipher.setAAD(aad(context));
    decipher.setAuthTag(envelope.subarray(envelope.length - 16));
    return Buffer.concat([
      decipher.update(envelope.subarray(header.length + 12, envelope.length - 16)),
      decipher.final(),
    ]);
  }

  /** Does the envelope already use the writing wrapper's provider and KEK version? */
  isCurrent(envelope: Buffer): boolean {
    const header = parseHeader(envelope);
    return header.provider === this.writer.provider && header.kekVersion === this.writer.version;
  }

  /** Re-wraps the envelope's data key under the writing wrapper. IV, body and tag are unchanged. */
  async rewrap(envelope: Buffer): Promise<Buffer> {
    if (this.isCurrent(envelope)) return envelope;
    const header = parseHeader(envelope);
    const dek = await this.dekFor(header);
    const wrapped = await this.writer.wrap(dek);
    return Buffer.concat([
      buildHeader(this.writer.provider, this.writer.version, wrapped),
      envelope.subarray(header.length),
    ]);
  }

  private get writer(): KeyWrapper {
    const writer = this.wrappers[0];
    if (writer === undefined) throw new Error('crypto: no key wrapper configured');
    return writer;
  }

  private async currentDek(): Promise<{ dek: Buffer; header: Buffer }> {
    const now = this.clock.now().getTime();
    if (this.current === null || this.current.expires <= now) {
      const dek = randomBytes(32);
      const wrapped = await this.writer.wrap(dek);
      this.current = {
        dek,
        header: buildHeader(this.writer.provider, this.writer.version, wrapped),
        expires: now + this.dekTtlMs,
      };
    }
    return this.current;
  }

  private async dekFor(header: Header): Promise<Buffer> {
    const now = this.clock.now().getTime();
    const cacheKey = `${String(header.provider)}:${String(header.kekVersion)}:${header.wrappedDek.toString('base64')}`;
    const hit = this.unwrapped.get(cacheKey);
    if (hit !== undefined && hit.expires > now) return hit.dek;
    const wrapper = this.wrappers.find((w) => w.provider === header.provider);
    if (wrapper === undefined)
      throw new Error(`crypto: no wrapper for KEK provider ${String(header.provider)}`);
    const dek = await wrapper.unwrap(Buffer.from(header.wrappedDek), header.kekVersion);
    if (this.unwrapped.size >= MAX_UNWRAPPED) {
      for (const [k, v] of this.unwrapped) if (v.expires <= now) this.unwrapped.delete(k);
      if (this.unwrapped.size >= MAX_UNWRAPPED) this.unwrapped.clear();
    }
    this.unwrapped.set(cacheKey, { dek, expires: now + this.dekTtlMs });
    return dek;
  }
}
