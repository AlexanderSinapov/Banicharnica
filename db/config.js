import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const envPath = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

export function connection(overrides = {}) {
  return {
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT) || 5432,
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || '',
    database: process.env.PGDATABASE || 'banicharnica',
    // „Днес“ винаги е по българско време
    options: '-c timezone=Europe/Sofia',
    ...overrides,
  };
}
