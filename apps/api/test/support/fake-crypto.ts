// Test double for the kernel `crypto` port until P1-13: real AES-256-GCM with a fixed test key and the
// context as AAD, so ciphertext is opaque and decrypting with the wrong context fails (as a rejection).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Crypto } from '../../src/platform/crypto/index.js';

const KEY = Buffer.alloc(32, 7);

export class FakeCrypto extends Crypto {
  // eslint-disable-next-line @typescript-eslint/require-await -- async so failures reject, like the real port
  async encrypt(plaintext: Buffer, context: string): Promise<Buffer> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', KEY, iv).setAAD(Buffer.from(context, 'utf8'));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- async so failures reject, like the real port
  async decrypt(ciphertext: Buffer, context: string): Promise<Buffer> {
    const decipher = createDecipheriv('aes-256-gcm', KEY, ciphertext.subarray(0, 12))
      .setAAD(Buffer.from(context, 'utf8'))
      .setAuthTag(ciphertext.subarray(12, 28));
    return Buffer.concat([decipher.update(ciphertext.subarray(28)), decipher.final()]);
  }
}
