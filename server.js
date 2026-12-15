import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { connection } from './db/config.js';

// NUMERIC и BIGINT идват като текст; тук стойностите са малки и може да са числа
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

const pool = new pg.Pool(connection());
pool.on('error', (err) => console.error('Прекъсната връзка с базата:', err.message));

class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    client.release();
    return result;
  } catch (err) {
    // Ако и ROLLBACK не мине, връзката е счупена и не се връща в pool-а
    const broken = await client.query('ROLLBACK').then(() => false, () => true);
    client.release(broken);
    throw err;
  }
}

// ---------- Проверка на входните данни ----------

function text(value, label, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) throw new UserError(`Попълнете ${label}.`);
  if (clean.length > max) throw new UserError(`Най-много ${max} знака за ${label}.`);
  return clean;
}

function integer(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new UserError(`Въведете цяло число от ${min} до ${max} за ${label}.`);
  }
  return value;
}

function date(value) {
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(value ?? '')
    && !Number.isNaN(Date.parse(value))
    && new Date(value).toISOString().startsWith(value);
  if (!valid) throw new UserError('Невалидна дата.');
  return value;
}

function productInput(body) {
  const price = body.price;
  if (typeof price !== 'number' || !(price >= 0.01 && price <= 9999.99)) {
    throw new UserError('Въведете цена от 0,01 до 9999,99 €.');
  }
  return {
    name: text(body.name, 'име', 80),
    category: text(body.category, 'вид', 50),
    price,
    minStock: integer(body.min_stock, 'минимална наличност', 0, 10000),
  };
}

function itemsInput(body) {
  if (!Array.isArray(body.items) || !body.items.length) {
    throw new UserError('Няма избрани изделия.');
  }
  const items = body.items.map((item) => ({
    id: integer(item?.product_id, 'изделие', 1, 2147483647),
    quantity: integer(item?.quantity, 'количество', 1, 10000),
  }));
  if (new Set(items.map((i) => i.id)).size !== items.length) {
    throw new UserError('Повтарящо се изделие.');
  }
  // Еднакъв ред на заключване, за да не се блокират едновременни продажби
  return items.sort((a, b) => a.id - b.id);
}

// Намира вида по име или го създава
async function categoryId(client, name) {
  const { rows } = await client.query(
    `INSERT INTO categories (name) VALUES ($1)
     ON CONFLICT (lower(name)) DO UPDATE SET name = categories.name
     RETURNING id`, [name]);
  return rows[0].id;
}

// ---------- API ----------

const routes = {
  'GET /api/products': async () =>
    (await pool.query('SELECT * FROM product_list ORDER BY category, name')).rows,

  'POST /api/products': async ({ body }) => {
    const p = productInput(body);
    return transaction(async (db) => {
      const { rows } = await db.query(
        'INSERT INTO products (category_id, name, price, min_stock) VALUES ($1, $2, $3, $4) RETURNING id',
        [await categoryId(db, p.category), p.name, p.price, p.minStock]);
      return rows[0];
    });
  },

  'PUT /api/products/:id': async ({ id, body }) => {
    const p = productInput(body);
    return transaction(async (db) => {
      const { rowCount } = await db.query(
        'UPDATE products SET category_id = $1, name = $2, price = $3, min_stock = $4 WHERE id = $5',
        [await categoryId(db, p.category), p.name, p.price, p.minStock, id]);
      if (!rowCount) throw new UserError('Изделието не е намерено.', 404);
      return { id };
    });
  },

  // Изделие с история не се трие, а се архивира, за да останат верни старите справки
  'DELETE /api/products/:id': async ({ id }) => {
    const { rowCount } = await pool.query(
      `DELETE FROM products p WHERE id = $1
         AND NOT EXISTS (SELECT 1 FROM sale_items WHERE product_id = p.id)
         AND NOT EXISTS (SELECT 1 FROM production WHERE product_id = p.id)`, [id]);
    if (rowCount) return { archived: false };
    const archived = await pool.query('UPDATE products SET active = FALSE WHERE id = $1', [id]);
    if (!archived.rowCount) throw new UserError('Изделието не е намерено.', 404);
    return { archived: true };
  },

  'POST /api/products/:id/restore': async ({ id }) => {
    const { rowCount } = await pool.query('UPDATE products SET active = TRUE WHERE id = $1', [id]);
    if (!rowCount) throw new UserError('Изделието не е намерено.', 404);
    return { id };
  },

  'GET /api/production': async ({ query }) =>
    (await pool.query(
      `SELECT r.id, p.name, r.quantity, to_char(r.produced_at, 'HH24:MI') AS time
       FROM production r JOIN products p ON p.id = r.product_id
       WHERE r.produced_at >= $1::date AND r.produced_at < $1::date + 1
       ORDER BY r.produced_at DESC, r.id DESC`, [date(query.get('date'))])).rows,

  'POST /api/production': async ({ body }) => {
    const items = itemsInput(body);
    return transaction(async (db) => {
      for (const item of items) {
        const { rowCount } = await db.query(
          `INSERT INTO production (product_id, quantity)
           SELECT id, $2 FROM products WHERE id = $1 AND active`, [item.id, item.quantity]);
        if (!rowCount) throw new UserError('Изделието вече не е в каталога.', 409);
      }
      return { count: items.length };
    });
  },

  'DELETE /api/production/:id': async ({ id }) => {
    const { rowCount } = await pool.query('DELETE FROM production WHERE id = $1', [id]);
    if (!rowCount) throw new UserError('Записът не е намерен.', 404);
    return { id };
  },

  // Цената се взима от базата, а наличността се намалява от тригера sale_stock_trg
  'POST /api/sales': async ({ body }) => {
    const items = itemsInput(body);
    return transaction(async (db) => {
      const sale = await db.query('INSERT INTO sales DEFAULT VALUES RETURNING id');
      const id = sale.rows[0].id;
      for (const item of items) {
        const { rowCount } = await db.query(
          `INSERT INTO sale_items (sale_id, product_id, quantity, unit_price)
           SELECT $1, id, $3, price FROM products WHERE id = $2 AND active`,
          [id, item.id, item.quantity]);
        if (!rowCount) throw new UserError('Изделието вече не е в каталога.', 409);
      }
      const total = await db.query(
        'SELECT SUM(quantity * unit_price) AS total FROM sale_items WHERE sale_id = $1', [id]);
      return { id, total: total.rows[0].total };
    });
  },

  'DELETE /api/sales/:id': async ({ id }) => {
    const { rowCount } = await pool.query('DELETE FROM sales WHERE id = $1', [id]);
    if (!rowCount) throw new UserError('Продажбата не е намерена.', 404);
    return { id };
  },

  // Дневна справка; класацията може да обхваща и последните 7 или 30 дни
  'GET /api/report': async ({ query }) => {
    const day = date(query.get('date'));
    const days = integer(Number(query.get('days') ?? 1), 'период', 1, 366);
    const [summary, hours, top, sales] = await Promise.all([
      pool.query(
        `SELECT COALESCE(SUM(i.quantity * i.unit_price), 0) AS revenue,
                COALESCE(SUM(i.quantity), 0) AS units,
                COUNT(DISTINCT s.id) AS sales
         FROM sales s JOIN sale_items i ON i.sale_id = s.id
         WHERE s.sold_at >= $1::date AND s.sold_at < $1::date + 1`, [day]),
      pool.query(
        `SELECT extract(hour FROM s.sold_at)::int AS hour, SUM(i.quantity * i.unit_price) AS revenue
         FROM sales s JOIN sale_items i ON i.sale_id = s.id
         WHERE s.sold_at >= $1::date AND s.sold_at < $1::date + 1
         GROUP BY 1 ORDER BY 1`, [day]),
      pool.query(
        `SELECT p.id, p.name, SUM(i.quantity) AS units, SUM(i.quantity * i.unit_price) AS revenue
         FROM sales s
         JOIN sale_items i ON i.sale_id = s.id
         JOIN products p ON p.id = i.product_id
         WHERE s.sold_at >= $1::date - ($2::int - 1) AND s.sold_at < $1::date + 1
         GROUP BY p.id, p.name
         ORDER BY units DESC, revenue DESC, p.name`, [day, days]),
      pool.query(
        `SELECT s.id, to_char(s.sold_at, 'HH24:MI') AS time,
                string_agg(i.quantity || ' × ' || p.name, ', ' ORDER BY p.name) AS items,
                SUM(i.quantity * i.unit_price) AS total
         FROM sales s
         JOIN sale_items i ON i.sale_id = s.id
         JOIN products p ON p.id = i.product_id
         WHERE s.sold_at >= $1::date AND s.sold_at < $1::date + 1
         GROUP BY s.id ORDER BY s.sold_at DESC, s.id DESC`, [day]),
    ]);
    return { ...summary.rows[0], hours: hours.rows, top: top.rows, list: sales.rows };
  },
};

// ---------- HTTP сървър ----------

const files = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
};

async function readBody(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new UserError('Очаква се JSON.', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100_000) throw new UserError('Заявката е твърде голяма.', 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object') return body;
  } catch { /* отговаряме по-долу */ }
  throw new UserError('Невалиден JSON.');
}

function describe(err) {
  if (err instanceof UserError) return [err.status, err.message];
  if (err.code === 'BN001') return [409, err.message]; // от change_stock() в schema.sql
  if (err.code === '23505') return [409, 'Вече има изделие с това име.'];
  console.error(err);
  if (err.code === '28P01') return [500, 'Грешна парола за базата. Проверете файла .env.'];
  if (err.code === '3D000' || err.code === '42P01') return [500, 'Базата не е създадена. Изпълнете: npm run setup'];
  if (err.code === 'ECONNREFUSED') return [500, 'Няма връзка с PostgreSQL.'];
  return [500, 'Възникна грешка в сървъра.'];
}

const server = createServer(async (req, res) => {
  const json = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };

  try {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && Object.hasOwn(files, url.pathname)) {
      const [name, type] = files[url.pathname];
      const content = await readFile(new URL(`./public/${name}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache' });
      res.end(content);
      return;
    }

    let id;
    const pattern = url.pathname.replace(/\/(\d{1,9})(?=\/|$)/, (_, digits) => {
      id = Number(digits);
      return '/:id';
    });
    const key = `${req.method} ${pattern}`;
    if (!Object.hasOwn(routes, key)) throw new UserError('Страницата не е намерена.', 404);

    const body = req.method === 'POST' || req.method === 'PUT' ? await readBody(req) : undefined;
    json(200, await routes[key]({ id, body, query: url.searchParams }));
  } catch (err) {
    const [status, error] = describe(err);
    json(status, { error });
  }
});

const port = Number(process.env.PORT) || 3000;
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE'
    ? `Порт ${port} е зает. Сменете PORT в .env.`
    : err);
  process.exit(1);
});
// Само от този компютър: приложението няма вход с парола
server.listen(port, '127.0.0.1', () => console.log(`Баничарницата работи на http://localhost:${port}`));
