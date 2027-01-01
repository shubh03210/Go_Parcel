// `files.integrity-sweep` (platform spec §8, §5.7): a skeleton in P1 (M2). Modules that store files register a
// source that samples their verified references (key + recorded SHA-256); the sweep re-hashes the primary and
// the replica and raises one alert per problem. No module stores files before P2, so P1 has no sources.
import { Injectable, Logger } from '@nestjs/common';
import { Files } from './files.js';

export interface FileReference {
  readonly objectKey: string;
  readonly sha256: string;
}

export interface FileReferenceSource {
  /** `<module>.<what>`, e.g. `custody.handover-photo`. */
  readonly name: string;
  /**
   * A sample of verified references. `limit` is the kernel's sample size; a source may return more when its own
   * rule needs it (custody spec §9.5: a daily rolling share plus every object under legal hold).
   */
  sample(limit: number): Promise<readonly FileReference[]>;
  /**
   * Called once per problem found for a reference (after the alert), so the owning module records it (custody spec §9.5:
   * `custody.markIntegrityFailed`). A failure here is logged and does not stop the sweep.
   */
  onProblem?(reference: FileReference, problem: IntegrityProblem): Promise<void>;
}

export type IntegrityProblem =
  'PRIMARY_MISSING' | 'PRIMARY_MISMATCH' | 'REPLICA_MISSING' | 'REPLICA_MISMATCH';

export const INTEGRITY_ALERT = 'files.integrity';
export const INTEGRITY_SAMPLE_SIZE = 20;

@Injectable()
export class FileIntegrity {
  private readonly logger = new Logger('FileIntegrity');
  private readonly sources = new Map<string, FileReferenceSource>();

  constructor(private readonly files: Files) {}

  register(source: FileReferenceSource): void {
    if (this.sources.has(source.name))
      throw new Error(`file source ${source.name} is registered twice`);
    this.sources.set(source.name, source);
  }

  /** One pass over every source; returns what was checked and found. */
  async run(
    sampleSize = INTEGRITY_SAMPLE_SIZE,
  ): Promise<{ checked: number; problems: { source: string; problem: IntegrityProblem }[] }> {
    const problems: { source: string; problem: IntegrityProblem }[] = [];
    let checked = 0;
    for (const source of this.sources.values()) {
      for (const ref of await source.sample(sampleSize)) {
        checked++;
        const { primary, replica } = await this.files.hashes(ref.objectKey);
        const found: IntegrityProblem[] = [];
        if (primary === null) found.push('PRIMARY_MISSING');
        else if (primary !== ref.sha256) found.push('PRIMARY_MISMATCH');
        if (replica === null) found.push('REPLICA_MISSING');
        else if (replica !== ref.sha256) found.push('REPLICA_MISMATCH');
        for (const problem of found) {
          problems.push({ source: source.name, problem });
          // The key holds only ids (purpose/entity/file), no personal data.
          this.logger.error(
            `ALERT ${INTEGRITY_ALERT}: ${problem} for ${source.name} ${ref.objectKey}`,
          );
          if (source.onProblem !== undefined) {
            try {
              await source.onProblem(ref, problem);
            } catch (error) {
              this.logger.error(
                `${source.name} could not record ${problem} for ${ref.objectKey}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      }
    }
    return { checked, problems };
  }
}
