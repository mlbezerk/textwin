import { createServer } from 'node:net';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import type { Ctx } from '../../src/context';
import { migrateDb, openDb, type Db } from '../../src/db';
import { registrations } from '../../src/db/schema';
import { startMockLms, type LaunchSpec, type MockLms, type Person } from './mock-lms';

export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://textwin:textwin@localhost:5432/textwin_test';
export const ADMIN_PASSWORD = 'correct horse battery staple';

export const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      s.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
    });
  });

export interface Harness {
  app: FastifyInstance;
  ctx: Ctx;
  db: Db;
  tool: string;
  lms: MockLms;
  registrationId: string;
  close(): Promise<void>;
}

/** A fresh database, Textwin listening on a real port, and a mock LMS registered with it. */
export async function startHarness(
  env: Record<string, string> = {},
  opts: { port?: number; lmsPort?: number; people?: Person[] } = {},
): Promise<Harness> {
  const { db, pool } = openDb(DATABASE_URL);
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`create schema public`);
  await migrateDb(db);
  const port = opts.port ?? (await freePort());
  const tool = `http://127.0.0.1:${port}`;
  const config = loadConfig({
    DATABASE_URL,
    TEXTWIN_SECRET: 'test-secret-that-is-long-enough-for-textwin-0123456789',
    PUBLIC_URL: tool,
    PORT: String(port),
    ADMIN_PASSWORD,
    ALLOW_INSECURE_PLATFORMS: 'true',
    ...env,
  });
  const { app, ctx } = await buildApp({ config, db });
  await app.listen({ port, host: '127.0.0.1' });
  const lms = await startMockLms({ toolUrl: tool, port: opts.lmsPort, people: opts.people });
  const [reg] = await db
    .insert(registrations)
    .values({
      name: 'Sample LMS',
      issuer: lms.issuer,
      clientId: lms.clientId,
      deploymentIds: [lms.deploymentId],
      authLoginUrl: `${lms.url}/authorize`,
      authTokenUrl: `${lms.url}/token`,
      jwksUrl: `${lms.url}/jwks`,
      frameOrigins: [lms.url],
    })
    .returning();
  return {
    app,
    ctx,
    db,
    tool,
    lms,
    registrationId: reg!.id,
    async close() {
      await lms.close();
      await app.close();
      await pool.end();
    },
  };
}

/** Runs the whole OIDC login and launch, as a browser would. Returns the tool page address. */
export async function launch(
  h: Harness,
  spec: LaunchSpec,
  opts: { overrides?: Record<string, unknown>; nonce?: string } = {},
): Promise<{ status: number; location: string | null; body: string }> {
  const hint = h.lms.prepare(spec);
  const login = await fetch(
    `${h.tool}/lti/login?${new URLSearchParams({
      iss: h.lms.issuer,
      login_hint: hint,
      target_link_uri: `${h.tool}/lti/launch`,
      client_id: h.lms.clientId,
    })}`,
    { redirect: 'manual' },
  );
  if (login.status !== 302)
    return { status: login.status, location: null, body: await login.text() };
  const to = new URL(login.headers.get('location')!);
  const state = to.searchParams.get('state')!;
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  const idToken = await h.lms.idToken(
    hint,
    opts.nonce ?? to.searchParams.get('nonce')!,
    opts.overrides,
  );
  const res = await fetch(`${h.tool}/lti/launch`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: idToken, state }),
    redirect: 'manual',
  });
  const location = res.headers.get('location');
  return {
    status: res.status,
    location: location ? `${h.tool}${location}` : null,
    body: await res.text(),
  };
}

export const teacher = { sub: 'teacher-1', name: 'Ms. Rivera', role: 'teacher' as const };
export const student = (sub: string) => ({
  sub,
  name:
    { 'student-a': 'Avery Brooks', 'student-b': 'Jordan Lee', 'student-c': 'Sam Patel' }[sub] ??
    sub,
  role: 'student' as const,
});
