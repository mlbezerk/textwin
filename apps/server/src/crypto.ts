import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import type { Hasher } from '@textwin/engine';

const derive = (secret: string, purpose: string) =>
  Buffer.from(hkdfSync('sha256', secret, 'textwin', purpose, 32));

/**
 * Every key Textwin uses comes from TEXTWIN_SECRET:
 * - field: AES-256-GCM for student text, file names, files and the tool's private keys
 * - similarity: HMAC for fingerprints, so stored hashes can't be checked against guessed text
 * - token: HMAC for session tokens, so the database never holds a usable token
 */
export class Crypto implements Hasher {
  private readonly field: Buffer;
  private readonly similarity: Buffer;
  private readonly token: Buffer;

  constructor(secret: string) {
    this.field = derive(secret, 'field-encryption');
    this.similarity = derive(secret, 'similarity-hash');
    this.token = derive(secret, 'session-token');
  }

  encryptBytes(data: Uint8Array): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.field, iv);
    const body = Buffer.concat([c.update(data), c.final()]);
    return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), body]);
  }

  decryptBytes(data: Uint8Array): Buffer {
    const buf = Buffer.from(data);
    if (buf[0] !== 1) throw new Error('Unknown encryption version');
    const d = createDecipheriv('aes-256-gcm', this.field, buf.subarray(1, 13));
    d.setAuthTag(buf.subarray(13, 29));
    return Buffer.concat([d.update(buf.subarray(29)), d.final()]);
  }

  encrypt(text: string): string {
    return this.encryptBytes(Buffer.from(text, 'utf8')).toString('base64');
  }

  decrypt(value: string): string {
    return this.decryptBytes(Buffer.from(value, 'base64')).toString('utf8');
  }

  shingle = (value: string): number =>
    createHmac('sha256', this.similarity).update(value).digest().readInt32BE(0);

  tag = (value: string | Uint8Array): string =>
    createHmac('sha256', this.similarity).update(value).digest('base64url');

  /** A new random token, and the hash of it that is stored. */
  newToken(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.tokenHash(token) };
  }

  tokenHash(token: string): string {
    return createHmac('sha256', this.token).update(token).digest('base64url');
  }

  /** Compares two secrets without leaking how much of them matched. */
  same(a: string, b: string): boolean {
    const ha = createHmac('sha256', this.token).update(a).digest();
    const hb = createHmac('sha256', this.token).update(b).digest();
    return timingSafeEqual(ha, hb);
  }

  /** A short, stable label for an LMS user ID, used when no name is available. */
  pseudonym(registrationId: string, sub: string): string {
    return this.tag(`${registrationId}\u0000${sub}`)
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 5)
      .toUpperCase();
  }
}
