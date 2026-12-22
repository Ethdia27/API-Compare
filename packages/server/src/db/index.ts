import { fileURLToPath } from 'node:url';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './schema.js';

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface Connection {
  db: Database;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * Connects to PostgreSQL. `pglite:<directory>` and `pglite:memory` start an embedded PostgreSQL instead, which
 * is meant for trying things out and for tests: it supports a single process only.
 */
export async function connect(url: string): Promise<Connection> {
  const options = { schema, casing: 'snake_case' } as const;
  if (url.startsWith('pglite:')) {
    const [{ PGlite }, { drizzle }, { migrate }] = await Promise.all([
      import('@electric-sql/pglite'),
      import('drizzle-orm/pglite'),
      import('drizzle-orm/pglite/migrator'),
    ]);
    const target = url.slice('pglite:'.length);
    const client = target === 'memory' ? new PGlite() : new PGlite(target);
    const db = drizzle(client, options);
    return {
      db: db as unknown as Database,
      migrate: () => migrate(db, { migrationsFolder }),
      close: () => client.close(),
    };
  }
  if (!/^postgres(ql)?:\/\//.test(url)) {
    throw new Error('DATABASE_URL must start with postgres://, postgresql:// or pglite:.');
  }
  const [{ default: pg }, { drizzle }, { migrate }] = await Promise.all([
    import('pg'),
    import('drizzle-orm/node-postgres'),
    import('drizzle-orm/node-postgres/migrator'),
  ]);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // Without a listener, a connection that breaks while idle would end the process.
  pool.on('error', (error) => console.error(`Idle database connection failed: ${error.message}`));
  const db = drizzle(pool, options);
  return {
    db: db as unknown as Database,
    migrate: async () => {
      // Instances that start at the same time would otherwise run the migrations twice.
      const client = await pool.connect();
      try {
        await client.query('select pg_advisory_lock(727274001)');
        await migrate(db, { migrationsFolder });
      } finally {
        await client.query('select pg_advisory_unlock(727274001)').catch(() => {});
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
