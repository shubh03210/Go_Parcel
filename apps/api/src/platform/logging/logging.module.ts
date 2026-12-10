import {
  Global,
  Inject,
  Injectable,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Crypto } from '../crypto/crypto.js';
import { setPseudonymizer } from './logger.js';

/** Hex characters of the HMAC kept as the log pseudonym (64 bits: enough to follow one actor). */
const PSEUDONYM_LENGTH = 16;

/** Connects the logger to crypto, so log lines carry the actor's pseudonym (platform spec §9.1). */
@Injectable()
export class LogPseudonyms implements OnModuleInit, OnModuleDestroy {
  constructor(@Optional() @Inject(Crypto) private readonly crypto?: Crypto) {}

  onModuleInit(): void {
    const crypto = this.crypto;
    if (crypto === undefined) return;
    setPseudonymizer((id) =>
      crypto.blindIndex('PSEUDONYM', id).toString('hex').slice(0, PSEUDONYM_LENGTH),
    );
  }

  onModuleDestroy(): void {
    setPseudonymizer(undefined);
  }
}

@Global()
@Module({ providers: [LogPseudonyms] })
export class LoggingModule {}
