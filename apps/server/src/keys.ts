import { randomUUID } from 'node:crypto';
import { desc, eq, isNull, or, gt } from 'drizzle-orm';
import {
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  importPKCS8,
  SignJWT,
  type JWTPayload,
  type CryptoKey,
} from 'jose';
import type { Crypto } from './crypto';
import type { Db } from './db';
import { toolKeys } from './db/schema';

/** Retired keys stay in the published key set this long. */
const KEEP_RETIRED_MS = 7 * 24 * 3600 * 1000;

/**
 * Textwin's RS256 signing keys: one active key signs deep-linking responses
 * and token requests; retired keys stay published for a week.
 */
export class ToolKeys {
  private active?: { kid: string; key: CryptoKey };

  constructor(
    private readonly db: Db,
    private readonly crypto: Crypto,
  ) {}

  private async create(): Promise<void> {
    const { privateKey, publicKey } = await generateKeyPair('RS256', {
      modulusLength: 2048,
      extractable: true,
    });
    const kid = randomUUID();
    const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
    await this.db.insert(toolKeys).values({
      kid,
      privateEnc: this.crypto.encrypt(await exportPKCS8(privateKey)),
      publicJwk: jwk,
    });
  }

  private async current(): Promise<{ kid: string; key: CryptoKey }> {
    if (this.active) return this.active;
    let [row] = await this.db
      .select()
      .from(toolKeys)
      .where(isNull(toolKeys.retiredAt))
      .orderBy(desc(toolKeys.createdAt))
      .limit(1);
    if (!row) {
      await this.create();
      [row] = await this.db
        .select()
        .from(toolKeys)
        .where(isNull(toolKeys.retiredAt))
        .orderBy(desc(toolKeys.createdAt))
        .limit(1);
    }
    const key = await importPKCS8(this.crypto.decrypt(row!.privateEnc), 'RS256');
    this.active = { kid: row!.kid, key };
    return this.active;
  }

  /** Makes sure a key exists (called at start-up). */
  async ensure(): Promise<void> {
    await this.current();
  }

  async sign(payload: JWTPayload, expiresInSeconds = 300): Promise<string> {
    const { kid, key } = await this.current();
    return new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
      .setIssuedAt()
      .setExpirationTime(`${expiresInSeconds}s`)
      .setJti(randomUUID())
      .sign(key);
  }

  async jwks(): Promise<{ keys: Record<string, unknown>[] }> {
    await this.current();
    const rows = await this.db
      .select()
      .from(toolKeys)
      .where(
        or(
          isNull(toolKeys.retiredAt),
          gt(toolKeys.retiredAt, new Date(Date.now() - KEEP_RETIRED_MS)),
        ),
      )
      .orderBy(desc(toolKeys.createdAt));
    return { keys: rows.map((r) => r.publicJwk) };
  }

  /** Starts signing with a new key. The old one stays published for a week. */
  async rotate(): Promise<string> {
    await this.db.update(toolKeys).set({ retiredAt: new Date() }).where(isNull(toolKeys.retiredAt));
    this.active = undefined;
    await this.create();
    return (await this.current()).kid;
  }

  /** Removes retired keys that are no longer published. */
  async prune(): Promise<void> {
    const rows = await this.db
      .select({ kid: toolKeys.kid, retiredAt: toolKeys.retiredAt })
      .from(toolKeys);
    for (const r of rows)
      if (r.retiredAt && r.retiredAt.getTime() < Date.now() - KEEP_RETIRED_MS)
        await this.db.delete(toolKeys).where(eq(toolKeys.kid, r.kid));
  }
}
