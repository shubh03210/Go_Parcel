// Verifies a GoParcel evidence export (custody spec §9.6 step 5, OP-13; T-EVD-07):
//   pnpm --filter @goparcel/api evidence:verify <export.zip> [--public-key <spki.pem>]
// Checks, with its own ZIP reader (independent of the code that wrote the export):
//   1. the archive is well formed, every entry STORED with a matching CRC-32, no duplicate or unexpected entry;
//   2. manifest.sig is an Ed25519 signature over the exact bytes of manifest.json, made by the key id it names, and that
//      key id is the one the manifest names;
//   3. the public key: the one given with --public-key (the trusted, published key — recommended), else the one in
//      PUBLIC_KEY.txt (the bundle's own copy: proves integrity, not origin; a warning says so);
//   4. every file listed in the manifest is present with the listed size and SHA-256, and nothing else is in the ZIP.
// Exit code 0 only when everything holds. Prints ids and results only, never file contents.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

export interface VerifyResult {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly keyId: string | null;
  readonly exportId: string | null;
  readonly fileCount: number;
  /** True when the signature was checked against the caller's trusted key, not the bundle's own copy. */
  readonly trustedKey: boolean;
}

const META = ['manifest.json', 'manifest.sig', 'PUBLIC_KEY.txt'] as const;

/** Reads a STORED-only ZIP through its central directory. Throws on anything malformed. */
export function readStoredZip(zip: Uint8Array): Map<string, Buffer> {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('not a ZIP (no end of central directory)');
  const count = buf.readUInt16LE(end + 10);
  const dirSize = buf.readUInt32LE(end + 12);
  const dirOffset = buf.readUInt32LE(end + 16);
  if (dirOffset + dirSize > end) throw new Error('central directory out of bounds');
  const entries = new Map<string, Buffer>();
  let at = dirOffset;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory entry');
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const compressed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    const localOffset = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + nameLength + extraLength + commentLength;
    if (method !== 0 || compressed !== size) throw new Error(`${name}: not STORED`);
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`${name}: bad local header`);
    const localName = buf.readUInt16LE(localOffset + 26);
    const localExtra = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localName + localExtra;
    if (buf.subarray(localOffset + 30, localOffset + 30 + localName).toString('utf8') !== name) {
      throw new Error(`${name}: local and central names differ`);
    }
    if (start + size > dirOffset) throw new Error(`${name}: data out of bounds`);
    const data = buf.subarray(start, start + size);
    if (crc32(data) !== crc) throw new Error(`${name}: CRC-32 mismatch`);
    if (entries.has(name)) throw new Error(`${name}: listed twice`);
    entries.set(name, Buffer.from(data));
  }
  return entries;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The PEM block of PUBLIC_KEY.txt. */
function pemOf(text: string): string | null {
  const match = /-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/.exec(text);
  return match === null ? null : `${match[0]}\n`;
}

/** Verifies an export's bytes; `trustedPublicKeyPem` is the published key (SPKI PEM). */
export function verifyEvidenceZip(zip: Uint8Array, trustedPublicKeyPem?: string): VerifyResult {
  const problems: string[] = [];
  let keyId: string | null = null;
  let exportId: string | null = null;
  let fileCount = 0;
  const trustedKey = trustedPublicKeyPem !== undefined;
  const done = (): VerifyResult => ({
    ok: problems.length === 0,
    problems,
    keyId,
    exportId,
    fileCount,
    trustedKey,
  });
  let entries: Map<string, Buffer>;
  try {
    entries = readStoredZip(zip);
  } catch (error) {
    problems.push(`archive: ${error instanceof Error ? error.message : String(error)}`);
    return done();
  }
  const manifestBytes = entries.get('manifest.json');
  const sigBytes = entries.get('manifest.sig');
  const publicText = entries.get('PUBLIC_KEY.txt');
  if (manifestBytes === undefined || sigBytes === undefined || publicText === undefined) {
    problems.push('archive: manifest.json, manifest.sig and PUBLIC_KEY.txt are required');
    return done();
  }
  let manifest: {
    exportId?: unknown;
    signing?: { keyId?: unknown };
    files?: { fileName?: unknown; sha256?: unknown; sizeBytes?: unknown }[];
  };
  let sig: { algorithm?: unknown; keyId?: unknown; signature?: unknown; signedFile?: unknown };
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8')) as typeof manifest;
    sig = JSON.parse(sigBytes.toString('utf8')) as typeof sig;
  } catch {
    problems.push('manifest.json or manifest.sig is not JSON');
    return done();
  }
  exportId = typeof manifest.exportId === 'string' ? manifest.exportId : null;
  keyId = typeof sig.keyId === 'string' ? sig.keyId : null;
  if (sig.algorithm !== 'Ed25519' || sig.signedFile !== 'manifest.json') {
    problems.push('manifest.sig: must be an Ed25519 signature of manifest.json');
  }
  if (keyId === null || manifest.signing?.keyId !== keyId) {
    problems.push('manifest.sig: its key id is not the one the manifest names');
  }
  const bundled = pemOf(publicText.toString('utf8'));
  if (
    !trustedKey &&
    (bundled === null || !publicText.toString('utf8').includes(`Key id: ${keyId ?? ''}`))
  ) {
    problems.push('PUBLIC_KEY.txt: no public key for the signing key id');
  }
  const pem = trustedPublicKeyPem ?? bundled;
  let signatureOk = false;
  try {
    if (pem !== null && typeof sig.signature === 'string') {
      signatureOk = verify(
        null,
        manifestBytes,
        createPublicKey(pem),
        Buffer.from(sig.signature, 'base64'),
      );
    }
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) problems.push('signature: does not verify over manifest.json');
  const listed = new Set<string>();
  for (const file of manifest.files ?? []) {
    const name = typeof file.fileName === 'string' ? file.fileName : '';
    const bytes = entries.get(name);
    listed.add(name);
    fileCount++;
    if (bytes === undefined) problems.push(`${name}: listed but missing`);
    else if (bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256) {
      problems.push(`${name}: size or SHA-256 differs from the manifest`);
    }
  }
  for (const name of entries.keys()) {
    if (!listed.has(name) && !(META as readonly string[]).includes(name)) {
      problems.push(`${name}: in the archive but not in the manifest`);
    }
  }
  return done();
}

function main(): void {
  const args = process.argv.slice(2);
  const keyAt = args.indexOf('--public-key');
  const keyFile = keyAt >= 0 ? args[keyAt + 1] : undefined;
  const zipFile = args.find((a, i) => !a.startsWith('--') && (keyAt < 0 || i !== keyAt + 1));
  if (zipFile === undefined || (keyAt >= 0 && keyFile === undefined)) {
    throw new Error('usage: evidence:verify <export.zip> [--public-key <spki.pem>]');
  }
  const result = verifyEvidenceZip(
    readFileSync(zipFile),
    keyFile === undefined ? undefined : readFileSync(keyFile, 'utf8'),
  );
  process.stdout.write(
    `[evidence-verify] export ${result.exportId ?? '?'}, key ${result.keyId ?? '?'}, ${String(result.fileCount)} file(s)\n`,
  );
  if (!result.trustedKey) {
    process.stdout.write(
      '[evidence-verify] WARNING: checked against the key inside the bundle; pass --public-key with the published key to prove origin\n',
    );
  }
  for (const problem of result.problems)
    process.stdout.write(`[evidence-verify] FAIL ${problem}\n`);
  process.stdout.write(`[evidence-verify] ${result.ok ? 'OK' : 'FAILED'}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `[evidence-verify] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}
