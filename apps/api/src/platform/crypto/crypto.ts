// Kernel `crypto` port (platform spec §7.1). P1-08 needs only field encryption; P1-13 implements this class
// (envelope v1, AES-256-GCM, local KEKs / KMS) and adds blind indexes, OTP hashing and random codes.

/** Field encryption. `context` is the AAD string `"<table>.<column>:<rowId>"`; decrypting with another fails. */
export abstract class Crypto {
  abstract encrypt(plaintext: Buffer, context: string): Promise<Buffer>;
  abstract decrypt(ciphertext: Buffer, context: string): Promise<Buffer>;
}
