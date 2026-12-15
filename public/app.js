const $ = (selector, root = document) => root.querySelector(selector);
const view = $('#view');

const state = {
  products: [],
  cart: new Map(), // id на изделие -> количество
  category: '',    // филтър в „Продажба“
  search: '',
  archived: false, // филтър в „Каталог“
  date: today(),
  days: 1,
  focusProduct: null,
};

// ---------- Помощни функции ----------

function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
}

const moneyFormat = new Intl.NumberFormat('bg-BG', { style: 'currency', currency: 'EUR' });
const money = (value) => moneyFormat.format(value);
const longDate = (iso) => new Intl.DateTimeFormat('bg-BG', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
  .format(new Date(iso));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Всичко въведено от потребител минава оттук, преди да влезе в HTML
const esc = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function api(method, path, body) {
  let response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Няма връзка със сървъра. Проверете дали е пуснат.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

let toastTimer;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = isError ? 'show error' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, isError ? 6000 : 3000);
}

function confirmDialog(title, message, yes) {
  const dialog = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = message;
  $('#confirm-yes').textContent = yes;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}

// Сменя HTML, без да губи фокуса на клавиатурата
function setHTML(el, html) {
  const key = el.contains(document.activeElement) && document.activeElement.dataset.key;
  el.innerHTML = html;
  if (key) $(`[data-key="${key}"]`, el)?.focus();
}

const activeProducts = () => state.products.filter((p) => p.active);
const productById = (id) => state.products.find((p) => p.id === id);

async function loadProducts() {
  state.products = await api('GET', 'products');
  // Количката не може да съдържа повече от наличното
  for (const [id, quantity] of state.cart) {
    const p = productById(id);
    const available = p?.active ? p.stock : 0;
    if (!available) state.cart.delete(id);
    else if (quantity > available) state.cart.set(id, available);
  }
  const low = activeProducts().filter((p) => p.low).length;
  $('#low-count').textContent = low;
  $('#low-count').hidden = !low;
}

const header = (title, subtitle, extra = '') => `
  <div class="page-head"><div><h1>${title}</h1><p>${subtitle}</p></div>${extra}</div>`;

function groupByCategory(products) {
  const groups = new Map();
  for (const p of products) {
    if (!groups.has(p.category)) groups.set(p.category, []);
    groups.get(p.category).push(p);
  }
  return [...groups];
}

const emptyCatalog = `<div class="empty"><h2>Каталогът е празен</h2>
  <p>Добавете първото изделие, за да започнете.</p><a class="btn primary" href="#catalog">Към каталога</a></div>`;

// ---------- Продажба ----------

function saleView() {
  if (!activeProducts().length) return header('Продажба', 'Изберете изделия') + emptyCatalog;
  return `<div class="sale">
    <section>
      ${header('Продажба', 'Натиснете изделие, за да го добавите',
    `<input type="search" id="search" placeholder="Търсене" aria-label="Търсене на изделие" value="${esc(state.search)}">`)}
      <div id="chips" class="chips"></div>
      <div id="tiles" class="tiles"></div>
    </section>
    <aside class="cart" id="cart" aria-label="Текуща продажба"></aside>
  </div>`;
}

function drawSale() {
  if (!$('#tiles')) return;
  const products = activeProducts();
  const categories = [...new Set(products.map((p) => p.category))];
  if (!categories.includes(state.category)) state.category = '';

  setHTML($('#chips'), ['', ...categories].map((c, i) => `
    <button class="chip" data-action="category" data-key="chip${i}" data-value="${esc(c)}"
      aria-pressed="${c === state.category}">${esc(c || 'Всички')}</button>`).join(''));

  const needle = state.search.trim().toLowerCase();
  const shown = products.filter((p) =>
    (!state.category || p.category === state.category) && p.name.toLowerCase().includes(needle));

  setHTML($('#tiles'), shown.map((p) => {
    const inCart = state.cart.get(p.id) || 0;
    const left = p.stock - inCart;
    return `<button class="tile ${inCart ? 'picked' : ''}" data-action="add" data-id="${p.id}" data-key="tile${p.id}"
        ${left > 0 ? '' : 'aria-disabled="true"'}>
      <span class="tile-name">${esc(p.name)}</span>
      <span class="tile-price">${money(p.price)}</span>
      <span class="tile-stock ${p.low ? 'low' : ''}">${p.stock ? `Остават ${left}` : 'Изчерпано'}</span>
      ${inCart ? `<span class="tile-count">${inCart}</span>` : ''}
    </button>`;
  }).join('') || '<p class="muted">Няма изделия, които отговарят на търсенето.</p>');

  let total = 0; // в центове, за да няма грешки от закръгляне
  const lines = [...state.cart].map(([id, quantity]) => {
    const p = productById(id);
    const sum = Math.round(p.price * 100) * quantity;
    total += sum;
    return `<li>
      <div><strong>${esc(p.name)}</strong><span>${money(sum / 100)}</span></div>
      <div class="stepper">
        <button data-action="remove" data-id="${id}" data-key="minus${id}" aria-label="Намали: ${esc(p.name)}">−</button>
        <output>${quantity}</output>
        <button data-action="add" data-id="${id}" data-key="plus${id}" aria-label="Увеличи: ${esc(p.name)}"
          ${quantity < p.stock ? '' : 'aria-disabled="true"'}>+</button>
      </div>
    </li>`;
  });
  setHTML($('#cart'), `
    <div class="cart-head"><h2>Текуща продажба</h2>
      ${lines.length ? '<button class="link" data-action="clear-cart">Изчисти</button>' : ''}</div>
    ${lines.length ? `<ul>${lines.join('')}</ul>` : '<p class="muted">Още няма избрани изделия.</p>'}
    <div class="cart-foot">
      <div class="total"><span>Общо</span><strong>${money(total / 100)}</strong></div>
      <button class="btn primary big" data-action="checkout" data-key="checkout" ${lines.length ? '' : 'disabled'}>Продай</button>
    </div>`);
}

// ---------- Производство ----------

async function productionView() {
  const products = activeProducts();
  if (!products.length) return header('Производство', 'Какво е изпечено днес') + emptyCatalog;
  const log = await api('GET', `production?date=${today()}`);
  return `${header('Производство', 'Въведете изпечените количества и ги запишете наведнъж')}
  <div class="split">
    <form id="production-form" class="panel" novalidate>
      ${groupByCategory(products).map(([category, list]) => `
        <fieldset><legend>${esc(category)}</legend>
          ${list.map((p) => `<label class="bake-row">
            <span>${esc(p.name)}</span>
            <small class="${p.low ? 'low' : ''}">налични ${p.stock}</small>
            <input type="number" name="${p.id}" min="1" max="10000" step="1" inputmode="numeric" placeholder="0">
          </label>`).join('')}
        </fieldset>`).join('')}
      <div class="form-foot"><button class="btn primary big">Запиши производството</button></div>
    </form>
    <section class="panel">
      <h2>Произведено днес</h2>
      ${log.length ? `<ul class="log">${log.map((r) => `<li>
        <time>${r.time}</time><span>${esc(r.name)}</span><strong>+${r.quantity}</strong>
        <button class="link" data-action="undo-production" data-id="${r.id}"
          data-text="${esc(r.name)}, ${r.quantity} бр." aria-label="Изтрий записа за ${esc(r.name)}">Изтрий</button>
      </li>`).join('')}</ul>` : '<p class="muted">Още няма записано производство за днес.</p>'}
    </section>
  </div>`;
}

// ---------- Наличности ----------

function stockRow(p) {
  // Скалата показва до 4 пъти минимума, за да се вижда прагът
  const scale = Math.max(p.min_stock * 4, p.stock, 1);
  const status = p.stock === 0 ? 'Изчерпано' : p.low ? 'Ниска' : 'Достатъчна';
  return `<tr>
    <td><strong>${esc(p.name)}</strong></td>
    <td class="num">${p.stock}</td>
    <td class="num muted">${p.min_stock}</td>
    <td class="meter-cell"><div class="meter ${p.low ? 'low' : ''}" aria-hidden="true">
      <i style="width:${(p.stock / scale) * 100}%"></i><b style="left:${(p.min_stock / scale) * 100}%"></b></div></td>
    <td class="status-cell"><span class="status ${p.low ? 'low' : ''}">${status}</span></td>
    <td class="row-actions"><button class="link" data-action="bake" data-id="${p.id}" aria-label="Произведи ${esc(p.name)}">Произведи</button></td>
  </tr>`;
}

function stockTable(products) {
  return `<div class="panel table-wrap"><table class="stock-table">
    <thead><tr><th>Изделие</th><th class="num">Налични</th><th class="num">Минимум</th>
      <th class="meter-cell">Ниво спрямо минимума</th><th class="status-cell">Наличност</th><th><span class="sr">Действия</span></th></tr></thead>
    <tbody>${products.map(stockRow).join('')}</tbody></table></div>`;
}

function stockView() {
  const products = activeProducts();
  if (!products.length) return header('Наличности', 'Какво има на витрината') + emptyCatalog;
  const low = products.filter((p) => p.low).sort((a, b) => a.stock - b.stock);
  const rest = products.filter((p) => !p.low);
  return `${header('Наличности', low.length
    ? `${plural(low.length, 'изделие е', 'изделия са')} на или под минимума`
    : 'Всички изделия са над минимума')}
    ${low.length ? `<h2>За допълване</h2>${stockTable(low)}` : ''}
    ${rest.length ? `<h2>Достатъчна наличност</h2>${stockTable(rest)}` : ''}`;
}

// ---------- Каталог ----------

function catalogView() {
  const list = state.products.filter((p) => p.active !== state.archived);
  const hasArchived = state.products.some((p) => !p.active);
  return `${header('Каталог', plural(activeProducts().length, 'изделие', 'изделия'),
    '<button class="btn primary" data-action="new-product">Ново изделие</button>')}
    ${hasArchived || state.archived ? `<div class="chips">
      <button class="chip" data-action="archived" data-key="active" data-value="" aria-pressed="${!state.archived}">В продажба</button>
      <button class="chip" data-action="archived" data-key="archived" data-value="1" aria-pressed="${state.archived}">Архивирани</button>
    </div>` : ''}
    ${list.length ? `<div class="panel table-wrap"><table class="catalog-table">
      <thead><tr><th>Изделие</th><th>Вид</th><th class="num">Цена</th><th class="num">Мин. наличност</th>
        <th><span class="sr">Действия</span></th></tr></thead>
      <tbody>${list.map((p) => `<tr>
        <td><strong>${esc(p.name)}</strong></td><td>${esc(p.category)}</td>
        <td class="num">${money(p.price)}</td><td class="num">${p.min_stock}</td>
        <td class="row-actions">${p.active ? `
          <button class="link" data-action="edit-product" data-id="${p.id}" aria-label="Редактирай ${esc(p.name)}">Редактирай</button>
          <button class="link danger" data-action="delete-product" data-id="${p.id}" aria-label="Премахни ${esc(p.name)}">Премахни</button>` : `
          <button class="link" data-action="restore-product" data-id="${p.id}" aria-label="Върни ${esc(p.name)}">Върни в каталога</button>`}
        </td></tr>`).join('')}</tbody></table></div>`
    : `<div class="empty"><h2>Няма изделия</h2><p>${state.archived ? 'Архивът е празен.' : 'Добавете първото с „Ново изделие“.'}</p></div>`}`;
}

function openProductDialog(product) {
  const form = $('#product-form');
  form.reset();
  form.dataset.id = product?.id ?? '';
  $('.form-error', form).textContent = '';
  $('#product-title').textContent = product ? 'Редактиране на изделие' : 'Ново изделие';
  $('#categories').innerHTML = [...new Set(state.products.map((p) => p.category))]
    .map((c) => `<option value="${esc(c)}">`).join('');
  form.elements.name.value = product?.name ?? '';
  form.elements.category.value = product?.category ?? '';
  form.elements.price.value = product ? product.price.toFixed(2) : '';
  form.elements.min_stock.value = product?.min_stock ?? 5;
  $('#product-dialog').showModal();
}

// ---------- Справка ----------

function hoursChart(hours) {
  const byHour = new Map(hours.map((h) => [h.hour, h.revenue]));
  const first = Math.min(7, ...byHour.keys());
  const last = Math.max(18, ...byHour.keys());
  const max = Math.max(...byHour.values());
  let html = '';
  for (let h = first; h <= last; h++) {
    const value = byHour.get(h) || 0;
    const tip = `${h}:00–${h + 1}:00, ${money(value)}`;
    html += `<div class="col" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}">
      <div class="col-plot">${value === max ? `<span>${money(value)}</span>` : ''}
        <i style="height:${(value / max) * 100}%"></i></div><small>${h}</small></div>`;
  }
  return `<div class="cols">${html}</div>`;
}

async function reportView() {
  const r = await api('GET', `report?date=${state.date}&days=${state.days}`);
  const periods = [[1, 'За деня'], [7, '7 дни'], [30, '30 дни']];
  const max = r.top[0]?.units;
  return `${header('Справка', longDate(state.date),
    `<input type="date" id="report-date" data-key="date" aria-label="Дата на справката" value="${state.date}" max="${today()}">`)}
  <dl class="figures">
    <div><dt>Оборот</dt><dd>${money(r.revenue)}</dd></div>
    <div><dt>Продажби</dt><dd>${r.sales}</dd></div>
    <div><dt>Продадени бройки</dt><dd>${r.units}</dd></div>
    <div><dt>Средна продажба</dt><dd>${r.sales ? money(r.revenue / r.sales) : '–'}</dd></div>
  </dl>
  <div class="split even">
    <section class="panel">
      <div class="panel-head"><h2>Най-търсени изделия</h2>
        <div class="chips small">${periods.map(([days, label]) => `
          <button class="chip" data-action="days" data-key="days${days}" data-value="${days}" aria-pressed="${days === state.days}">${label}</button>`).join('')}</div></div>
      ${r.top.length ? `<ol class="rank">${r.top.map((p) => `<li>
        <div><span>${esc(p.name)}</span><span class="muted">${money(p.revenue)}</span><strong>${p.units} бр.</strong></div>
        <i style="width:${(p.units / max) * 100}%"></i></li>`).join('')}</ol>`
    : '<p class="muted">Няма продажби за този период.</p>'}
    </section>
    <section class="panel">
      <h2>Оборот по часове</h2>
      ${r.hours.length ? hoursChart(r.hours) : '<p class="muted">Няма продажби за този ден.</p>'}
    </section>
  </div>
  ${r.list.length ? `<h2>Продажби за деня</h2>
  <div class="panel table-wrap scroll" tabindex="0" role="region" aria-label="Продажби за деня"><table>
    <thead><tr><th>Час</th><th>№</th><th>Изделия</th><th class="num">Сума</th><th><span class="sr">Действия</span></th></tr></thead>
    <tbody>${r.list.map((s) => `<tr><td>${s.time}</td><td class="muted">${s.id}</td><td>${esc(s.items)}</td>
      <td class="num">${money(s.total)}</td>
      <td class="row-actions"><button class="link danger" data-action="void-sale" data-id="${s.id}" aria-label="Анулирай продажба ${s.id}">Анулирай</button></td>
    </tr>`).join('')}</tbody></table></div>` : ''}`;
}

// ---------- Навигация ----------

const views = { sale: saleView, production: productionView, stock: stockView, catalog: catalogView, report: reportView };
let renderId = 0;

async function render() {
  const hash = location.hash.slice(1);
  const name = Object.hasOwn(views, hash) ? hash : 'sale';
  const current = ++renderId;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#${name}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  try {
    await loadProducts();
    const html = await views[name]();
    if (current !== renderId) return; // междувременно е отворена друга страница
    setHTML(view, html);
    if (name === 'sale') drawSale();
    if (name === 'production' && state.focusProduct) {
      $(`input[name="${state.focusProduct}"]`, view)?.focus();
      state.focusProduct = null;
    }
  } catch (err) {
    if (current !== renderId) return;
    view.innerHTML = `<div class="empty"><h2>Данните не се заредиха</h2><p>${esc(err.message)}</p>
      <button class="btn primary" data-action="retry">Опитай пак</button></div>`;
  }
}

// ---------- Действия ----------

function changeCart(id, delta) {
  const p = productById(id);
  const quantity = (state.cart.get(id) || 0) + delta;
  if (quantity > p.stock) {
    toast(p.stock ? `Налични са само ${p.stock} бр. от „${p.name}“.` : `„${p.name}“ е изчерпано.`, true);
    return;
  }
  if (quantity > 0) state.cart.set(id, quantity);
  else state.cart.delete(id);
  drawSale();
}

const actions = {
  retry: render,
  category: (el) => { state.category = el.dataset.value; drawSale(); },
  add: (el) => changeCart(Number(el.dataset.id), 1),
  remove: (el) => changeCart(Number(el.dataset.id), -1),
  'clear-cart': () => { state.cart.clear(); drawSale(); },
  checkout: async () => {
    const items = [...state.cart].map(([product_id, quantity]) => ({ product_id, quantity }));
    try {
      const sale = await api('POST', 'sales', { items });
      state.cart.clear();
      toast(`Продажба № ${sale.id} за ${money(sale.total)} е записана.`);
    } finally {
      await loadProducts(); // и при отказ: наличността може да е променена от друга каса
      drawSale();
    }
  },

  'undo-production': async (el) => {
    if (!await confirmDialog('Изтриване на запис', `${el.dataset.text} ще се извадят от наличността.`, 'Изтрий')) return;
    await api('DELETE', `production/${el.dataset.id}`);
    toast('Записът е изтрит.');
    await render();
  },

  bake: (el) => { state.focusProduct = el.dataset.id; location.hash = 'production'; },

  archived: (el) => { state.archived = Boolean(el.dataset.value); return render(); },
  'new-product': () => openProductDialog(),
  'edit-product': (el) => openProductDialog(productById(Number(el.dataset.id))),
  'close-dialog': (el) => el.closest('dialog').close(),
  'delete-product': async (el) => {
    const p = productById(Number(el.dataset.id));
    if (!await confirmDialog(`Премахване на „${p.name}“`,
      'Изделието няма да се продава повече. Старите продажби остават в справките.', 'Премахни')) return;
    const { archived } = await api('DELETE', `products/${p.id}`);
    toast(archived ? `„${p.name}“ е преместено в архива.` : `„${p.name}“ е изтрито.`);
    await render();
  },
  'restore-product': async (el) => {
    await api('POST', `products/${el.dataset.id}/restore`, {});
    state.archived = false;
    toast('Изделието отново е в каталога.');
    await render();
  },

  days: (el) => { state.days = Number(el.dataset.value); return render(); },
  'void-sale': async (el) => {
    if (!await confirmDialog(`Анулиране на продажба № ${el.dataset.id}`,
      'Продажбата ще се изтрие, а изделията ще се върнат в наличността.', 'Анулирай')) return;
    await api('DELETE', `sales/${el.dataset.id}`);
    toast('Продажбата е анулирана.');
    await render();
  },
};

const busy = new Set(); // пази от двойно изпращане
async function run(name, work) {
  if (busy.has(name)) return;
  busy.add(name);
  try {
    await work();
  } catch (err) {
    toast(err.message, true);
  } finally {
    busy.delete(name);
  }
}

document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-action]');
  if (el) run(el.dataset.action, () => actions[el.dataset.action](el));
});

document.addEventListener('input', (event) => {
  if (event.target.id === 'search') {
    state.search = event.target.value;
    drawSale();
  }
});

document.addEventListener('change', (event) => {
  if (event.target.id === 'report-date' && event.target.value) {
    state.date = event.target.value;
    render();
  }
});

document.addEventListener('submit', (event) => {
  const form = event.target;

  if (form.id === 'production-form') {
    event.preventDefault();
    run('production', async () => {
      const inputs = [...form.querySelectorAll('input')];
      const invalid = inputs.find((i) => !i.checkValidity());
      if (invalid) {
        invalid.focus();
        throw new Error('Количеството трябва да е цяло число от 1 до 10000.');
      }
      const items = inputs.filter((i) => i.value)
        .map((i) => ({ product_id: Number(i.name), quantity: Number(i.value) }));
      if (!items.length) throw new Error('Въведете количество поне за едно изделие.');
      await api('POST', 'production', { items });
      toast(`Записано е производство на ${plural(items.length, 'изделие', 'изделия')}.`);
      await render();
    });
  }

  if (form.id === 'product-form') {
    event.preventDefault();
    run('product', async () => {
      const { name, category, price, min_stock } = form.elements;
      const number = (input) => (input.value === '' ? null : Number(input.value));
      const body = { name: name.value, category: category.value, price: number(price), min_stock: number(min_stock) };
      try {
        if (form.dataset.id) await api('PUT', `products/${form.dataset.id}`, body);
        else await api('POST', 'products', body);
      } catch (err) {
        $('.form-error', form).textContent = err.message;
        return;
      }
      $('#product-dialog').close();
      toast('Изделието е запазено.');
      await render();
    });
  }
});

window.addEventListener('hashchange', async () => {
  const focusing = state.focusProduct;
  await render();
  if (!focusing) scrollTo(0, 0);
});
render();
