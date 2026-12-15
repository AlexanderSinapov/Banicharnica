// Създава базата, таблиците и примерните данни.
//   npm run setup              – при първо пускане
//   npm run setup -- --empty   – без примерни данни
//   npm run reset              – ИЗТРИВА всичко и започва отначало
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import pg from 'pg';
import { connection, envPath } from './config.js';

const reset = process.argv.includes('--reset');
const empty = process.argv.includes('--empty');
const sql = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

async function connect(overrides) {
  const client = new pg.Client(connection(overrides));
  await client.connect();
  return client;
}

async function main() {
  const askPassword = !existsSync(envPath) && process.env.PGPASSWORD === undefined;
  if (askPassword) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    process.env.PGPASSWORD = await rl.question('Парола за PostgreSQL потребителя „postgres“: ');
    rl.close();
  }

  const { database, host, port, user, password } = connection();

  const admin = await connect({ database: 'postgres' });
  const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
  if (!found.rowCount) {
    // Български език: правилна азбучна подредба и сравнение без значение от главни букви
    await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(database)}
      ENCODING 'UTF8' LOCALE_PROVIDER icu ICU_LOCALE 'bg-BG' TEMPLATE template0`);
    console.log(`Създадена е база данни „${database}“.`);
  }
  await admin.end();

  // Паролата работи, затова я запазваме за следващите пускания
  if (askPassword) {
    const quoted = password.includes("'") ? `"${password}"` : `'${password}'`;
    writeFileSync(envPath,
      `PGHOST=${host}\nPGPORT=${port}\nPGUSER=${user}\nPGPASSWORD=${quoted}\nPGDATABASE=${database}\nPORT=3000\n`);
    console.log('Настройките са записани в .env');
  }

  const db = await connect();
  try {
    const { rows } = await db.query("SELECT to_regclass('public.products') IS NOT NULL AS ready");
    if (rows[0].ready && !reset) {
      console.log('Базата вече е създадена, нищо не е променено. Старт: npm start');
      return;
    }
    await db.query('BEGIN');
    if (reset) {
      await db.query('DROP TABLE IF EXISTS sale_items, sales, production, products, categories CASCADE');
    }
    await db.query(sql('./schema.sql'));
    if (!empty) await db.query(sql('./seed.sql'));
    await db.query('COMMIT');
    console.log('Готово! Стартирайте с: npm start');
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  const hints = {
    '28P01': 'Грешна парола за PostgreSQL. Проверете я (файл .env, ако съществува) и опитайте пак.',
    ECONNREFUSED: 'PostgreSQL не отговаря. Проверете дали услугата е пусната и порта в .env.',
  };
  console.error(hints[err.code] || err);
  process.exitCode = 1;
});
