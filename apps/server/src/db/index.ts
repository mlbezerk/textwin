import { join } from 'node:path';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;

export function openDb(url: string): { db: Db; pool: Pool } {
  const pool = new Pool({ connectionString: url, max: 10 });
  return { db: drizzle(pool, { schema, casing: 'snake_case' }), pool };
}

export async function migrateDb(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: join(__dirname, '..', '..', 'drizzle') });
}

export { schema };
