// P0-08: kernel `crypto` local adapter design (architecture §10.2, AD-16 interim row in §14.2a).
//
// Envelope v1 — stored as `<name>_enc bytea` (schema §2). Self-contained: no key table needed.
//
//   offset  size  field
//   0       1     format version            0x01
//   1       1     KEK provider              0x01 = local (env key), 0x02 = aws-kms
//   2       2     KEK version (uint16 BE)
//   4       2     wrapped-DEK length L (uint16 BE)
//   6       L     wrapped DEK               local: iv(12) | ct(32) | tag(16); kms: KMS CiphertextBlob
//   6+L     12    IV
//   18+L    n     ciphertext
//   end-16  16    GCM tag
//
// AAD = format byte || UTF-8 context. The context is "<table>.<column>:<rowId>", so a ciphertext copied to
// another row or column fails to decrypt. The wrapped DEK is deliberately NOT in the AAD: a wrong DEK already
// fails the GCM tag, and keeping it out lets a KEK change rewrite only the header.
//
// The DEK is random, reused by a process for at most `dekTtlMs` (architecture: cached ≤ 1 h), and stored
// wrapped inside every envelope. KEK rotation and the move to KMS (P10-00a) = unwrap the DEK with the old
// KEK, wrap it with the new one, swap the header. The data is never decrypted. `platform.kms-reencrypt` runs
// it in batches.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const FORMAT_V1 = 0x01;
export enum KekProvider { Local = 0x01, AwsKms = 0x02 }

/** Wraps and unwraps data keys. Local adapter now; an AWS KMS adapter with the same interface in P10-00a. */
export interface KeyWrapper {
  readonly provider: KekProvider;
  readonly version: number;
  wrap(dek: Buffer): Promise<Buffer>;
  unwrap(wrapped: Buffer, version: number): Promise<Buffer>;
}

/** Local KEKs from env, e.g. CRYPTO_LOCAL_KEKS="1:<base64 32 bytes>,2:<base64 32 bytes>"; newest version wraps. */
export class LocalKeyWrapper implements KeyWrapper {
  readonly provider = KekProvider.Local;
  readonly version: number;
  private readonly keks: Map<number, Buffer>;

  constructor(keks: Map<number, Buffer>) {
    if (keks.size === 0) throw new Error('crypto: no local KEK configured');
    for (const [v, k] of keks) if (k.length !== 32) throw new Error(`crypto: local KEK v${v} must be 32 bytes`);
    this.keks = keks;
    this.version = Math.max(...keks.keys());
  }

  static fromEnv(value: string): LocalKeyWrapper {
    return new LocalKeyWrapper(new Map(value.split(',').map((p) => {
      const [v, b64] = p.split(':');
      return [Number(v), Buffer.from(b64!, 'base64')] as [number, Buffer];
    })));
  }

  async wrap(dek: Buffer): Promise<Buffer> {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.keks.get(this.version)!, iv);
    c.setAAD(Buffer.from(`goparcel-dek-v${this.version}`));
    return Buffer.concat([iv, c.update(dek), c.final(), c.getAuthTag()]);
  }

  async unwrap(wrapped: Buffer, version: number): Promise<Buffer> {
    const kek = this.keks.get(version);
    if (!kek) throw new Error(`crypto: unknown local KEK version ${version}`);
    const d = createDecipheriv('aes-256-gcm', kek, wrapped.subarray(0, 12));
    d.setAAD(Buffer.from(`goparcel-dek-v${version}`));
    d.setAuthTag(wrapped.subarray(44, 60));
    return Buffer.concat([d.update(wrapped.subarray(12, 44)), d.final()]);
  }
}

type Header = { provider: KekProvider; kekVersion: number; wrappedDek: Buffer; headerLen: number };

function parseHeader(env: Buffer): Header {
  if (env.length < 6 || env[0] !== FORMAT_V1) throw new Error('crypto: unknown envelope format');
  const L = env.readUInt16BE(4);
  if (env.length < 6 + L + 12 + 16) throw new Error('crypto: truncated envelope');
  return { provider: env[1] as KekProvider, kekVersion: env.readUInt16BE(2), wrappedDek: env.subarray(6, 6 + L), headerLen: 6 + L };
}

const aad = (context: string) => Buffer.concat([Buffer.from([FORMAT_V1]), Buffer.from(context, 'utf8')]);

function buildHeader(provider: KekProvider, kekVersion: number, wrappedDek: Buffer): Buffer {
  const h = Buffer.alloc(6);
  h[0] = FORMAT_V1;
  h[1] = provider;
  h.writeUInt16BE(kekVersion, 2);
  h.writeUInt16BE(wrappedDek.length, 4);
  return Buffer.concat([h, wrappedDek]);
}

export class FieldCrypto {
  private current: { dek: Buffer; header: Buffer; expires: number } | null = null;
  private readonly unwrapped = new Map<string, { dek: Buffer; expires: number }>();

  constructor(
    private readonly wrappers: KeyWrapper[], // [0] is used for new writes; the rest only decrypt
    private readonly dekTtlMs = 60 * 60 * 1000,
  ) {}

  private writer(): KeyWrapper { return this.wrappers[0]!; }

  private wrapperFor(p: KekProvider): KeyWrapper {
    const w = this.wrappers.find((x) => x.provider === p);
    if (!w) throw new Error(`crypto: no wrapper for provider ${p}`);
    return w;
  }

  private async currentDek() {
    const now = Date.now();
    if (!this.current || this.current.expires <= now) {
      const dek = randomBytes(32);
      const w = this.writer();
      this.current = { dek, header: buildHeader(w.provider, w.version, await w.wrap(dek)), expires: now + this.dekTtlMs };
    }
    return this.current;
  }

  private async dekFor(h: Header): Promise<Buffer> {
    const cacheKey = `${h.provider}:${h.kekVersion}:${h.wrappedDek.toString('base64')}`;
    const hit = this.unwrapped.get(cacheKey);
    if (hit && hit.expires > Date.now()) return hit.dek;
    const dek = await this.wrapperFor(h.provider).unwrap(Buffer.from(h.wrappedDek), h.kekVersion);
    this.unwrapped.set(cacheKey, { dek, expires: Date.now() + this.dekTtlMs });
    return dek;
  }

  async encrypt(plaintext: string, context: string): Promise<Buffer> {
    const { dek, header } = await this.currentDek();
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', dek, iv);
    c.setAAD(aad(context));
    return Buffer.concat([header, iv, c.update(plaintext, 'utf8'), c.final(), c.getAuthTag()]);
  }

  async decrypt(envelope: Buffer, context: string): Promise<string> {
    const h = parseHeader(envelope);
    const dek = await this.dekFor(h);
    const iv = envelope.subarray(h.headerLen, h.headerLen + 12);
    const d = createDecipheriv('aes-256-gcm', dek, iv);
    d.setAAD(aad(context));
    d.setAuthTag(envelope.subarray(envelope.length - 16));
    return Buffer.concat([d.update(envelope.subarray(h.headerLen + 12, envelope.length - 16)), d.final()]).toString('utf8');
  }

  /** Does this envelope already use the current writer's provider and KEK version? */
  isCurrent(envelope: Buffer): boolean {
    const h = parseHeader(envelope);
    return h.provider === this.writer().provider && h.kekVersion === this.writer().version;
  }

  /** Re-wraps the envelope's DEK under the current writer (KEK rotation, or local → KMS). Body untouched. */
  async rewrap(envelope: Buffer): Promise<Buffer> {
    if (this.isCurrent(envelope)) return envelope;
    const h = parseHeader(envelope);
    const dek = await this.dekFor(h);
    const w = this.writer();
    return Buffer.concat([buildHeader(w.provider, w.version, await w.wrap(dek)), envelope.subarray(h.headerLen)]);
  }
}

/** HMAC-SHA256 blind index with its own key (separate from the KEKs); one shared phone key (schema §2). */
export function blindIndex(key: Buffer, normalisedValue: string): Buffer {
  return createHmac('sha256', key).update(normalisedValue, 'utf8').digest();
}

export function blindIndexEquals(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}
