import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { lt } from 'drizzle-orm';
import { adminRoutes } from './admin/routes';
import type { Config } from './config';
import type { Ctx } from './context';
import { Crypto } from './crypto';
import { type Db } from './db';
import { sessions } from './db/schema';
import { ToolKeys } from './keys';
import { ltiRoutes } from './lti/routes';
import { PlatformServices } from './lti/services';
import { setTimeZone } from './web/html';
import { landingPage, privacyPage } from './web/pages';
import { toolRoutes } from './web/tool';
import { Work } from './work';

const PUBLIC = join(__dirname, '..', 'public');
const STATIC: Record<string, { type: string; body: Buffer }> = {
  'app.css': { type: 'text/css; charset=utf-8', body: readFileSync(join(PUBLIC, 'app.css')) },
  'autosubmit.js': {
    type: 'text/javascript; charset=utf-8',
    body: readFileSync(join(PUBLIC, 'autosubmit.js')),
  },
};

export interface BuildOptions {
  config: Config;
  db: Db;
  fetcher?: typeof fetch;
  logger?: boolean;
}

export async function buildApp(opts: BuildOptions): Promise<{ app: FastifyInstance; ctx: Ctx }> {
  const { config, db } = opts;
  setTimeZone(config.timeZone);
  const crypto = new Crypto(config.secret);
  const keys = new ToolKeys(db, crypto);
  const ctx: Ctx = {
    config,
    db,
    crypto,
    keys,
    services: new PlatformServices(config, keys, opts.fetcher),
    work: new Work(db, crypto, config),
  };

  const app = Fastify({
    logger: opts.logger
      ? {
          // Launch tokens are in page addresses: never log them.
          serializers: {
            req: (r: { method: string; url: string }) => ({
              method: r.method,
              url: r.url.replace(/^\/t\/[^/]+/, '/t/…'),
            }),
          },
        }
      : false,
    // Trust only the last `trustProxy` hops of X-Forwarded-For; anything to their
    // left was written by the client. (Fastify ignores X-Forwarded-For entirely
    // when given a plain number, so pass a function.)
    trustProxy: config.trustProxy ? (_addr: string, hop: number) => hop < config.trustProxy : false,
    bodyLimit: 1024 * 1024,
  });

  await app.register(cookie);
  await app.register(formbody, { bodyLimit: 1024 * 1024 });
  await app.register(multipart, {
    limits: {
      fileSize: config.maxUploadMb * 1024 * 1024,
      files: config.maxFiles,
      fields: 10,
      fieldSize: 2 * 1024 * 1024,
    },
  });
  const ipHeader = config.clientIpHeader;
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    // Behind Railway, the edge puts the visitor's address in X-Real-IP; the
    // left of X-Forwarded-For is whatever the visitor wrote.
    keyGenerator: (req) => {
      const v = ipHeader ? req.headers[ipHeader] : undefined;
      return (typeof v === 'string' && v.trim()) || req.ip;
    },
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cross-origin-opener-policy', 'same-origin');
    if (config.publicUrl.startsWith('https://'))
      reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (!reply.hasHeader('content-security-policy'))
      reply.header(
        'content-security-policy',
        "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      );
    const route = req.routeOptions.url ?? '';
    if (route.startsWith('/t/') || route.startsWith('/admin'))
      reply.header('cache-control', 'no-store');
    return payload;
  });

  app.get('/static/:name', async (req, reply) => {
    const f = STATIC[(req.params as { name: string }).name];
    if (!f) return reply.code(404).send('Not found');
    return reply.type(f.type).header('cache-control', 'public, max-age=3600').send(f.body);
  });
  app.get('/health', async () => ({ ok: true }));
  app.get('/', async (_req, reply) => reply.type('text/html').send(landingPage()));
  app.get('/privacy', async (_req, reply) =>
    reply
      .type('text/html')
      .send(
        privacyPage(
          'Your school chooses how long work is kept (one year unless they set otherwise). After that it is deleted automatically. Your school can also delete it sooner on request.',
        ),
      ),
  );

  ltiRoutes(app, ctx);
  toolRoutes(app, ctx);
  adminRoutes(app, ctx);

  app.setErrorHandler((err, req, reply) => {
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    const message = err instanceof Error ? err.message : String(err);
    if (status >= 500) req.log.error(err);
    return reply
      .code(status)
      .type('text/plain')
      .send(status >= 500 ? 'Something went wrong. Try again in a moment.' : message);
  });

  return { app, ctx };
}

/** Hourly: delete expired launches and work past its retention period. */
export async function housekeeping(ctx: Ctx): Promise<void> {
  await ctx.db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  await ctx.work.applyRetention();
  await ctx.keys.prune();
}
