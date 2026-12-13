// Alpha allow-list (platform spec §14.5, OP-14): `MESSAGING_ALPHA_ALLOWLIST` turned into PHONE blind indexes
// at start; the plain numbers are not kept.
import { Inject, Injectable } from '@nestjs/common';
import { Crypto } from '../crypto/crypto.js';
import { MESSAGING_OPTIONS, type MessagingOptions } from './options.js';

@Injectable()
export class AlphaAllowList {
  private readonly hmacs: ReadonlySet<string>;

  constructor(
    @Inject(MESSAGING_OPTIONS) options: MessagingOptions,
    private readonly crypto: Crypto,
  ) {
    this.hmacs = new Set(
      options.allowList.map((n) => crypto.blindIndex('PHONE', n).toString('hex')),
    );
  }

  isEmpty(): boolean {
    return this.hmacs.size === 0;
  }

  has(e164: string): boolean {
    return this.hmacs.has(this.crypto.blindIndex('PHONE', e164).toString('hex'));
  }
}
