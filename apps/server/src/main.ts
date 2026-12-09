import { buildApp, housekeeping } from './app';
import { loadConfig } from './config';
import { migrateDb, openDb } from './db';

async function main() {
  const config = loadConfig();
  const { db, pool } = openDb(config.databaseUrl);
  await migrateDb(db);
  const { app, ctx } = await buildApp({ config, db, logger: true });
  await ctx.keys.ensure();
  const tidy = () =>
    housekeeping(ctx).catch((err: unknown) => app.log.error(err, 'housekeeping failed'));
  void tidy();
  const timer = setInterval(tidy, 3600_000);
  timer.unref();
  await app.listen({ port: config.port, host: '0.0.0.0' });
  app.log.info(`Textwin is running at ${config.publicUrl}`);
  if (!config.adminPassword) app.log.warn('ADMIN_PASSWORD is not set, so the admin pages are off.');
  const stop = async () => {
    clearInterval(timer);
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
