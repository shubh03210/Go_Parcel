// Signed evidence export (custody spec §9.6, OP-13; arch §8.10 step 7; HAND-007, BR-15; P6-06). A chain-of-custody
// bundle for an insurer, the police or a court, built like a signed release bundle:
//   ZIP = files/<evidenceId>.<ext> (the originals, byte-identical)
//       + manifest.json (canonical JSON: ids, stages, SHA-256, sizes, device and server times, custody events, key id)
//       + manifest.sig  (detached Ed25519 signature over the exact manifest.json bytes, with the key id)
//       + PUBLIC_KEY.txt (key id and SPKI PEM; verifiers should compare it with the key published out of band).
// The manifest holds ids and times only — no names, phones, addresses or free text. Every original is re-hashed while it
// is read (the replica for an INTEGRITY_FAILED photo); a photo whose copies both fail is never exported. Storage I/O runs
// outside any transaction; the access rows (reason `EXPORT`) and the caller's audit entry commit together afterwards.
import {
  type Actor,
  EVIDENCE_MANIFEST_FORMAT,
  EVIDENCE_URL_TTL_SECONDS,
  type EvidenceAccessReason,
  FILE_EXTENSIONS,
  parseObjectKey,
} from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7, validate as isUuid } from 'uuid';
import { Clock } from '../../../platform/clock/index.js';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { DomainError } from '../../../platform/errors/index.js';
import { Files, sha256Hex } from '../../../platform/files/index.js';
import { Metrics } from '../../../platform/metrics/index.js';
import {
  buildZip,
  type CanonicalValue,
  canonicalJson,
  type ZipEntry,
} from '../domain/evidence-bundle.js';
import { deliveryById } from '../infrastructure/delivery.sql.js';
import {
  custodyEventsOfDelivery,
  evidenceOfDelivery,
  type EvidenceRow,
  insertEvidenceAccess,
} from '../infrastructure/evidence.sql.js';
import { Evidence } from './evidence.js';

export interface ExportInput {
  readonly deliveryId: string;
  readonly staff: Actor;
  readonly reasonCode: EvidenceAccessReason;
}

export interface ExportResult {
  readonly exportId: string;
  readonly deliveryId: string;
  readonly objectKey: string;
  readonly downloadUrl: string;
  readonly expiresAt: Date;
  readonly fileCount: number;
  readonly manifestSha256: string;
  readonly zipSha256: string;
  readonly keyId: string;
}

const iso = (at: Date | null): string | null => (at === null ? null : at.toISOString());

@Injectable()
export class EvidenceExport {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly crypto: Crypto,
    private readonly files: Files,
    private readonly metrics: Metrics,
    private readonly evidence: Evidence,
  ) {}

  /**
   * `custody.exportEvidence(deliveryId, staff, reason)`: builds, signs and stores the bundle, then — in one transaction —
   * one `cur_evidence_access` row per photo (reason `EXPORT`, note `export:<exportId>`) and `record(result)`, the
   * caller's audit entry. Unknown delivery → `NOT_FOUND`; no stored photo, or a photo with no intact copy →
   * `STATE_CONFLICT`.
   */
  async export(
    input: ExportInput,
    record: (result: ExportResult) => Promise<void>,
  ): Promise<ExportResult> {
    if (input.staff.type !== 'STAFF') throw new DomainError('FORBIDDEN');
    if (!isUuid(input.deliveryId)) throw new DomainError('NOT_FOUND');
    const [delivery] = await this.db.query(deliveryById, input.deliveryId);
    if (delivery === undefined) throw new DomainError('NOT_FOUND');
    const rows = (await this.db.query(evidenceOfDelivery, delivery.id)).filter(
      (r) => (r.status === 'STORED' || r.status === 'INTEGRITY_FAILED') && r.object_key !== null,
    );
    if (rows.length === 0)
      throw new DomainError('STATE_CONFLICT', { currentStatus: 'NO_EVIDENCE' });

    const createdAt = this.clock.now();
    const exportId = uuidv7({ msecs: createdAt.getTime() });
    const entries: ZipEntry[] = [];
    const files: CanonicalValue[] = [];
    for (const row of rows) {
      const { bytes, copy } = await this.original(row);
      const parts = parseObjectKey(row.object_key ?? '');
      if (parts === null) throw new Error(`evidence ${row.id} has a malformed object key`);
      const fileName = `files/${row.id}.${FILE_EXTENSIONS[parts.contentType]}`;
      entries.push({ name: fileName, bytes });
      files.push({
        evidenceId: row.id,
        stage: row.stage,
        fileName,
        contentType: parts.contentType,
        sha256: sha256Hex(bytes),
        sizeBytes: bytes.length,
        capturedAt: iso(row.captured_at),
        uploadedAt: iso(row.uploaded_at),
        uploadedByActorType: row.uploaded_by_actor_type,
        status: row.status,
        copy,
      });
    }
    const events = await this.db.query(custodyEventsOfDelivery, delivery.id);
    const publicKey = this.crypto.publicKey('EVIDENCE_EXPORT');
    const manifest = Buffer.from(
      canonicalJson({
        format: EVIDENCE_MANIFEST_FORMAT,
        exportId,
        deliveryId: delivery.id,
        bookingId: delivery.booking_id,
        deliveryStatus: delivery.status,
        createdAt: createdAt.toISOString(),
        createdByStaffId: input.staff.id,
        reason: input.reasonCode,
        signing: { algorithm: publicKey.algorithm, keyId: publicKey.keyId },
        files,
        custodyEvents: events.map((e) => ({
          type: e.type,
          recordedAt: e.created_at.toISOString(),
          verifiedAt: iso(e.verified_at),
          claimedAt: iso(e.claimed_at),
          flags: [...e.flags],
        })),
      }),
      'utf8',
    );
    const signature = await this.crypto.sign('EVIDENCE_EXPORT', manifest);
    if (signature.keyId !== publicKey.keyId)
      throw new Error('signing key changed during the export');
    const sig = Buffer.from(
      `${canonicalJson({
        algorithm: signature.algorithm,
        keyId: signature.keyId,
        signedFile: 'manifest.json',
        signature: signature.signature.toString('base64'),
      })}\n`,
      'utf8',
    );
    const publicKeyText = Buffer.from(
      [
        'GoParcel evidence export signing key',
        `Algorithm: ${publicKey.algorithm}`,
        `Key id: ${publicKey.keyId}`,
        '',
        publicKey.publicKeyPem.trim(),
        '',
        'manifest.sig holds the base64 Ed25519 signature over the exact bytes of manifest.json.',
        'Compare this key with the key GoParcel published before trusting it. To verify with OpenSSL, save the',
        'PEM block above as PUBLIC_KEY.pem, then:',
        '  base64 -d <(jq -r .signature manifest.sig) > manifest.sig.bin',
        '  openssl pkeyutl -verify -pubin -inkey PUBLIC_KEY.pem -rawin -in manifest.json -sigfile manifest.sig.bin',
        'then check the SHA-256 of every file listed in manifest.json.',
        '',
      ].join('\n'),
      'utf8',
    );
    const zip = buildZip(
      [
        ...entries,
        { name: 'manifest.json', bytes: manifest },
        { name: 'manifest.sig', bytes: sig },
        { name: 'PUBLIC_KEY.txt', bytes: publicKeyText },
      ],
      createdAt,
    );
    const objectKey = `evidence_export/${delivery.id}/${exportId}.zip`;
    await this.files.putObject(objectKey, zip);

    const partial = {
      exportId,
      deliveryId: delivery.id,
      objectKey,
      fileCount: rows.length,
      manifestSha256: sha256Hex(manifest),
      zipSha256: sha256Hex(zip),
      keyId: signature.keyId,
    };
    const downloadUrl = await this.files.createDownloadUrl(objectKey, EVIDENCE_URL_TTL_SECONDS);
    const result: ExportResult = {
      ...partial,
      downloadUrl,
      expiresAt: new Date(this.clock.now().getTime() + EVIDENCE_URL_TTL_SECONDS * 1000),
    };
    await this.db.tx(async () => {
      const now = this.clock.now();
      for (const row of rows) {
        await this.db.execute(
          insertEvidenceAccess,
          uuidv7({ msecs: now.getTime() }),
          now,
          row.id,
          input.staff.id,
          'EXPORT',
          `export:${exportId}`,
        );
      }
      await record(result);
    });
    this.metrics.emit('custody.evidence.exported_total', 1, 'Count', {});
    return result;
  }

  /**
   * The original bytes, re-hashed against the recorded SHA-256: the primary (or, for INTEGRITY_FAILED, the replica). A
   * STORED primary that fails here is marked INTEGRITY_FAILED and the replica is used; no intact copy → STATE_CONFLICT.
   */
  private async original(
    row: EvidenceRow,
  ): Promise<{ bytes: Uint8Array; copy: 'primary' | 'replica' }> {
    const key = row.object_key ?? '';
    const sha = row.sha256 === null ? '' : Buffer.from(row.sha256).toString('hex');
    if (row.status === 'STORED') {
      const primary = await this.files.read(key, sha, 'primary');
      if (primary !== null) return { bytes: primary, copy: 'primary' };
      await this.evidence.markIntegrityFailed(row.id);
    }
    const replica = await this.files.read(key, sha, 'replica');
    if (replica !== null) return { bytes: replica, copy: 'replica' };
    throw new DomainError('STATE_CONFLICT', { currentStatus: 'INTEGRITY_FAILED' });
  }
}
