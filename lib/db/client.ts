import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

const connectionString =
  process.env.POSTGRES_URL_NON_POOLING ?? process.env.POSTGRES_URL ?? '';

if (!connectionString) {
  // We don't throw at import time — some routes (UI, healthcheck) don't need it.
  // But anything calling `db` will fail loudly.
  console.warn('POSTGRES_URL not set; database operations will fail until configured.');
}

const client = connectionString ? postgres(connectionString, { prepare: false }) : null;

export const db = client
  ? drizzle(client, { schema })
  : (new Proxy({}, {
      get() {
        throw new Error('Database client not initialized. Set POSTGRES_URL.');
      },
    }) as unknown as ReturnType<typeof drizzle>);

export { schema };
