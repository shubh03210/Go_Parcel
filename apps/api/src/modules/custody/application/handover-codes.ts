// Handover code pairs (custody spec §4.3, §5.3; arch §8.9): two different 6-digit codes per stage round from the kernel
// CSPRNG, stored as `code_enc` (AAD `cur_handover_code.code_enc:<id>`) and `code_hmac` = blindIndex(HANDOVER_CODE,
// `<stageId>:<code>`). Codes exist in memory only while they are written; never logged, never returned here.
import { HANDOVER_CODE_DIGITS, HANDOVER_SIDES } from '@goparcel/contracts';
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Crypto } from '../../../platform/crypto/index.js';
import { Db } from '../../../platform/db/index.js';
import { codesOfStage, insertCode, replaceCode } from '../infrastructure/delivery.sql.js';

/** The AAD of a code's ciphertext. */
export const codeAad = (codeId: string): string => `cur_handover_code.code_enc:${codeId}`;

@Injectable()
export class HandoverCodes {
  constructor(
    private readonly db: Db,
    private readonly crypto: Crypto,
  ) {}

  /** Two codes from the CSPRNG, different from each other. */
  private pair(): [string, string] {
    const first = this.crypto.randomCode(HANDOVER_CODE_DIGITS);
    let second = this.crypto.randomCode(HANDOVER_CODE_DIGITS);
    while (second === first) second = this.crypto.randomCode(HANDOVER_CODE_DIGITS);
    return [first, second];
  }

  private async sealed(codeId: string, stageId: string, code: string): Promise<[Buffer, Buffer]> {
    return [
      await this.crypto.encrypt(Buffer.from(code, 'utf8'), codeAad(codeId)),
      this.crypto.blindIndex('HANDOVER_CODE', `${stageId}:${code}`),
    ];
  }

  /** §4.3: the COUNTERPARTY and TRAVELER codes of a new stage round, on the caller's transaction. */
  async create(stageId: string, now: Date): Promise<void> {
    const codes = this.pair();
    for (const [i, side] of HANDOVER_SIDES.entries()) {
      const id = uuidv7({ msecs: now.getTime() });
      const [enc, hmac] = await this.sealed(id, stageId, codes[i] ?? '');
      await this.db.execute(insertCode, id, now, stageId, side, enc, hmac);
    }
  }

  /** §5.3 step 2: both codes of the round replaced in place; the caller holds the stage and code locks (9, 9.1). */
  async replace(stageId: string, now: Date): Promise<void> {
    const rows = await this.db.query(codesOfStage, stageId);
    if (rows.length !== HANDOVER_SIDES.length) {
      throw new Error(`stage round ${stageId} has ${String(rows.length)} codes, expected 2`);
    }
    const codes = this.pair();
    for (const [i, row] of rows.entries()) {
      const [enc, hmac] = await this.sealed(row.id, stageId, codes[i] ?? '');
      await this.db.execute(replaceCode, row.id, now, enc, hmac);
    }
  }
}
