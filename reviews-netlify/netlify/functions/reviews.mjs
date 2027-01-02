// Сервер отзывов VEROINNA — Netlify Function + Netlify Blobs.
// Пароль, ключ сессии и ключ бота — только в переменных окружения Netlify
// (ADMIN_PASSWORD, SESSION_SECRET, TELEGRAM_BOT_TOKEN).
//
//   GET  /api/reviews                 — одобренные отзывы для сайта
//   POST /api/reviews/upload          — загрузка одного фото (сырые байты), ответ {id}
//   POST /api/reviews                 — новый отзыв (статус «на проверке»), фото по id
//   GET  /api/reviews/photo/<id>      — фото (неодобренные — только для админа)
//   GET  /api/reviews/admin           — страница модерации (пароль), там же подключают уведомления в Telegram

import { getStore } from '@netlify/blobs';

const ALLOWED_ORIGINS = ['https://veroinna.com', 'https://www.veroinna.com'];
const DIRECTIONS = {
  posing: 'Позирование',
  prep: 'Подготовка к соревнованиям',
  training: 'Тренировки + питание',
  training_only: 'Только тренировки',
  nutrition: 'Только питание',
};
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTOS = 3;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
const REVIEWS_PER_HOUR = 5;
const UPLOADS_PER_HOUR = 15;
const LOGIN_TRIES_PER_15MIN = 8;
// Общие потолки на весь сервер: спасают, если атакуют сразу с многих адресов
const LOGIN_TRIES_ALL_PER_HOUR = 60;
const REVIEWS_ALL_PER_DAY = 100;
const UPLOADS_ALL_PER_DAY = 300;
const TRUST_DAYS = 60; // с адреса, где уже входили верным паролем, общий потолок входа не действует
const SESSION_HOURS = 12;
const TMP_PHOTO_HOURS = 24;
const COOKIE = '__Host-rv_admin';
const TG_CODE_MINUTES = 30; // столько (и ещё столько же) действует ссылка подключения к боту
const TG_MAX_CHATS = 10;

const reviewsStore = () => getStore({ name: 'reviews', consistency: 'strong' });
const photosStore = () => getStore({ name: 'photos', consistency: 'strong' });
const hitsStore = () => getStore({ name: 'hits', consistency: 'strong' });
const settingsStore = () => getStore({ name: 'settings', consistency: 'strong' });

export const config = { path: ['/api/reviews', '/api/reviews/*'] };

export default async (request, context) => {
  try {
    return await route(request, context);
  } catch (e) {
    console.error(e && e.stack ? e.stack : e);
    return json({ error: 'server' }, 500, request);
  }
};

async function route(request, context) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const m = request.method;

  if (m === 'OPTIONS') return preflight(request);

  if (path === '/api/reviews') {
    if (m === 'GET') return listApproved(request);
    if (m === 'POST') return submit(request, context);
    return json({ error: 'method' }, 405, request);
  }
  if (path === '/api/reviews/upload' && m === 'POST') return upload(request, context);

  const photo = path.match(/^\/api\/reviews\/photo\/([a-f0-9]{32})$/);
  if (photo && (m === 'GET' || m === 'HEAD')) return servePhoto(request, photo[1]);

  if (path === '/api/reviews/admin' && m === 'GET') return adminPage(request, url);
  if (path === '/api/reviews/admin/login' && m === 'POST') return adminLogin(request, context);
  if (path === '/api/reviews/admin/logout' && m === 'POST') return adminLogout(request);
  if (path === '/api/reviews/admin/action' && m === 'POST') return adminAction(request);
  if (path === '/api/reviews/admin/telegram' && m === 'POST') return adminTelegram(request);

  return json({ error: 'not_found' }, 404, request);
}

/* ---------- публичная часть ---------- */

async function getPublic() {
  const data = await reviewsStore().get('public', { type: 'json' });
  return data && Array.isArray(data.reviews) ? data : { reviews: [], photos: [] };
}

async function listApproved(request) {
  const data = await getPublic();
  return json({ reviews: data.reviews }, 200, request, { 'Cache-Control': 'no-store' });
}

async function upload(request, context) {
  if (!fromSite(request)) return json({ error: 'forbidden' }, 403, request);
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!PHOTO_TYPES.includes(type)) return json({ error: 'bad_type' }, 415, request);
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_PHOTO_BYTES) return json({ error: 'too_large' }, 413, request);

  const ip = await ipHash(context);
  if (!(await allowHit('upload', ip, 3600, UPLOADS_PER_HOUR)) || !(await allowHit('upload', 'all', 86400, UPLOADS_ALL_PER_DAY))) return json({ error: 'rate_limited' }, 429, request);

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES) return json({ error: 'too_large' }, 413, request);
  if (sniff(bytes) !== type) return json({ error: 'bad_type' }, 415, request);

  const id = randomHex(16);
  await photosStore().set(`tmp/${id}`, bytes, { metadata: { type, uploaded: Date.now() } });
  return json({ id }, 201, request);
}

async function submit(request, context) {
  if (!fromSite(request)) return json({ error: 'forbidden' }, 403, request);
  if (!(request.headers.get('Content-Type') || '').includes('application/json'))
    return json({ error: 'bad_type' }, 415, request);
  const raw = await request.text();
  if (raw.length > 100_000) return json({ error: 'too_large' }, 413, request);
  let data;
  try { data = JSON.parse(raw); } catch { return json({ error: 'bad_json' }, 400, request); }
  if (!data || typeof data !== 'object') return json({ error: 'bad_json' }, 400, request);

  // Ловушка для ботов: людям это поле не видно. Боту отвечаем «принято», но не сохраняем.
  if (typeof data.website === 'string' && data.website.trim() !== '')
    return json({ status: 'pending' }, 200, request);

  const name = clean(data.name, 80);
  const city = clean(data.city, 100);
  const text = clean(data.text, 2500, true);
  const direction = typeof data.direction === 'string' ? data.direction : '';
  const rating = Number(data.rating);
  if (
    name.length < 1 || text.length < 10 ||
    !Object.hasOwn(DIRECTIONS, direction) ||
    !Number.isInteger(rating) || rating < 1 || rating > 5 ||
    data.consent !== true
  ) return json({ error: 'invalid' }, 400, request);

  const ids = data.photo_ids === undefined ? [] : data.photo_ids;
  if (!Array.isArray(ids) || ids.length > MAX_PHOTOS || new Set(ids).size !== ids.length ||
      !ids.every((x) => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x)))
    return json({ error: 'bad_photos' }, 400, request);

  const ip = await ipHash(context);
  if (!(await allowHit('review', ip, 3600, REVIEWS_PER_HOUR)) || !(await allowHit('review', 'all', 86400, REVIEWS_ALL_PER_DAY))) return json({ error: 'rate_limited' }, 429, request);

  // Переносим фото из временных в постоянные
  const photos = photosStore();
  for (const id of ids) {
    const entry = await photos.getWithMetadata(`tmp/${id}`, { type: 'arrayBuffer' });
    if (!entry || !entry.data) return json({ error: 'bad_photos' }, 400, request);
    await photos.set(`p/${id}`, entry.data, { metadata: { type: entry.metadata.type } });
    await photos.delete(`tmp/${id}`);
  }

  const id = randomHex(16);
  const review = {
    id, name, city, direction, rating, text, photos: ids,
    status: 'pending', created_at: new Date().toISOString(), published_at: null,
  };
  await reviewsStore().setJSON(`r/${id}`, review);
  // Отзыв уже сохранён: если Telegram не ответит, клиент этого не заметит и отзыв не потеряется
  const job = notifyNewReview(review, new URL(request.url).origin).catch((e) => console.error('notify', e.message));
  if (typeof context.waitUntil === 'function') context.waitUntil(job); else await job;
  return json({ status: 'pending' }, 201, request);
}

async function servePhoto(request, id) {
  const pub = await getPublic();
  const approved = pub.photos.includes(id);
  if (!approved && !(await isAdmin(request))) return new Response('Not found', { status: 404 });

  const entry = await photosStore().getWithMetadata(`p/${id}`, { type: 'arrayBuffer' });
  if (!entry || !entry.data) return new Response('Not found', { status: 404 });
  const type = PHOTO_TYPES.includes(entry.metadata.type) ? entry.metadata.type : 'application/octet-stream';
  return new Response(request.method === 'HEAD' ? null : entry.data, {
    headers: {
      'Content-Type': type,
      'Cache-Control': approved ? 'public, max-age=86400' : 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  });
}

/* ---------- модерация ---------- */

function secrets() {
  return { password: Netlify.env.get('ADMIN_PASSWORD') || '', session: Netlify.env.get('SESSION_SECRET') || '' };
}
function adminConfigured() {
  const s = secrets();
  return s.password.length >= 8 && s.session.length >= 16;
}

async function allReviews() {
  const store = reviewsStore();
  const { blobs } = await store.list({ prefix: 'r/' });
  const items = await Promise.all(blobs.map((b) => store.get(b.key, { type: 'json' })));
  return items.filter(Boolean);
}

async function rebuildPublic() {
  const approved = (await allReviews())
    .filter((r) => r.status === 'approved')
    .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
  const reviews = approved.map((r) => ({
    name: r.name, city: r.city, direction: r.direction, rating: r.rating, text: r.text,
    photos: r.photos.map((p) => `/api/reviews/photo/${p}`),
    published_at: r.published_at,
  }));
  await reviewsStore().setJSON('public', { reviews, photos: approved.flatMap((r) => r.photos) });
}

async function cleanupTmpPhotos() {
  const photos = photosStore();
  const { blobs } = await photos.list({ prefix: 'tmp/' });
  const cutoff = Date.now() - TMP_PHOTO_HOURS * 3600 * 1000;
  for (const b of blobs.slice(0, 50)) {
    const meta = await photos.getMetadata(b.key);
    if (!meta || !(meta.metadata.uploaded > cutoff)) await photos.delete(b.key);
  }
}

async function adminPage(request, url) {
  if (!adminConfigured()) return html(page('Не настроено', '<p>Пароль администратора не задан в настройках Netlify.</p>'), 503);
  if (!(await isAdmin(request))) {
    const err = url.searchParams.get('e');
    const msg = err === 'wrong' ? '<p class="err">Неверный пароль.</p>'
      : err === 'limit' ? '<p class="err">Слишком много попыток. Попробуйте через 15 минут.</p>' : '';
    return html(page('Вход', `
      <form method="post" action="/api/reviews/admin/login" class="login">
        <h1>Модерация отзывов</h1>${msg}
        <label>Пароль<input type="password" name="password" required autocomplete="current-password" autofocus></label>
        <button>Войти</button>
      </form>`));
  }

  try { await cleanupTmpPhotos(); await cleanupHits(); } catch (e) { console.error('cleanup', e); }

  const status = ['pending', 'approved', 'rejected'].includes(url.searchParams.get('s')) ? url.searchParams.get('s') : 'pending';
  const all = await allReviews();
  const counts = {};
  for (const r of all) counts[r.status] = (counts[r.status] || 0) + 1;
  const list = all.filter((r) => r.status === status).sort((a, b) => b.created_at.localeCompare(a.created_at));

  const tabs = [['pending', 'На проверке'], ['approved', 'Одобренные'], ['rejected', 'Отклонённые']]
    .map(([k, t]) => `<a href="?s=${k}" class="${k === status ? 'on' : ''}">${t} (${counts[k] || 0})</a>`).join('');

  const cards = list.map((r) => {
    const photos = r.photos.map((id) =>
      `<a href="/api/reviews/photo/${id}" target="_blank" rel="noopener"><img src="/api/reviews/photo/${id}" alt="Фото"></a>`).join('');
    const btn = (action, label, cls = '') =>
      `<form method="post" action="/api/reviews/admin/action">
         <input type="hidden" name="id" value="${esc(r.id)}"><input type="hidden" name="action" value="${action}">
         <input type="hidden" name="s" value="${status}">
         <button class="${cls}"${action === 'delete' ? ' data-confirm' : ''}>${label}</button></form>`;
    const buttons = [
      r.status !== 'approved' ? btn('approve', 'Одобрить', 'ok') : '',
      r.status !== 'rejected' ? btn('reject', 'Отклонить') : '',
      btn('delete', 'Удалить навсегда', 'del'),
    ].join('');
    return `<article>
      <div class="stars">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</div>
      <h2>${esc(r.name)}</h2>
      <div class="meta">${[esc(r.city), esc(DIRECTIONS[r.direction] || r.direction), fmtDate(r.created_at)].filter(Boolean).join(' · ')}</div>
      <p class="text">${esc(r.text)}</p>
      ${photos ? `<div class="photos">${photos}</div>` : ''}
      <div class="actions">${buttons}</div>
    </article>`;
  }).join('') || '<p class="empty">Здесь пока пусто.</p>';

  return html(page('Модерация отзывов', `
    <header><h1>Модерация отзывов</h1>
      <form method="post" action="/api/reviews/admin/logout"><button>Выйти</button></form></header>
    <nav>${tabs}</nav>${cards}${await telegramBlock(url.searchParams.get('t'))}`));
}

async function adminLogin(request, context) {
  if (!adminConfigured()) return html(page('Не настроено', '<p>Пароль не задан.</p>'), 503);
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  const ip = await ipHash(context);
  // Попытка засчитывается ДО проверки пароля, поэтому пачка одновременных запросов лимит не обходит
  if (!(await allowHit('login', ip, 900, LOGIN_TRIES_PER_15MIN))) return redirect('/api/reviews/admin?e=limit');
  const trusted = Number(await hitsStore().get(`trust/${ip}`)) > Date.now();
  if (!trusted && !(await allowHit('login', 'all', 3600, LOGIN_TRIES_ALL_PER_HOUR))) return redirect('/api/reviews/admin?e=limit');

  let password = '';
  try { password = String((await request.formData()).get('password') || '').slice(0, 500); } catch { return new Response('Bad request', { status: 400 }); }
  if (!(await safeEqual(password, secrets().password))) return redirect('/api/reviews/admin?e=wrong');
  await hitsStore().set(`trust/${ip}`, String(Date.now() + TRUST_DAYS * 86400 * 1000));
  await clearHits('login', ip, 900);
  const exp = Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600;
  const token = `${exp}.${await sign(exp)}`;
  return redirect('/api/reviews/admin', {
    'Set-Cookie': `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_HOURS * 3600}; HttpOnly; Secure; SameSite=Strict`,
  });
}

async function adminLogout(request) {
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  return redirect('/api/reviews/admin', {
    'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`,
  });
}

async function adminAction(request) {
  if (!sameOrigin(request) || !(await isAdmin(request))) return new Response('Forbidden', { status: 403 });
  const form = await request.formData();
  const id = String(form.get('id') || '');
  const action = String(form.get('action') || '');
  const back = ['pending', 'approved', 'rejected'].includes(form.get('s')) ? form.get('s') : 'pending';
  if (!/^[a-f0-9]{32}$/.test(id)) return new Response('Bad request', { status: 400 });

  const store = reviewsStore();
  const r = await store.get(`r/${id}`, { type: 'json' });
  if (!r) return redirect(`/api/reviews/admin?s=${back}`);

  if (action === 'approve') {
    r.status = 'approved';
    r.published_at = r.published_at || new Date().toISOString();
    await store.setJSON(`r/${id}`, r);
  } else if (action === 'reject') {
    r.status = 'rejected';
    await store.setJSON(`r/${id}`, r);
  } else if (action === 'delete') {
    for (const p of r.photos) await photosStore().delete(`p/${p}`);
    await store.delete(`r/${id}`);
  } else {
    return new Response('Bad request', { status: 400 });
  }
  await rebuildPublic();
  return redirect(`/api/reviews/admin?s=${back}`);
}

async function isAdmin(request) {
  if (!adminConfigured()) return false;
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([a-f0-9]{64})`));
  if (!m) return false;
  const exp = Number(m[1]);
  if (!(exp > Date.now() / 1000)) return false;
  return safeEqual(m[2], await sign(exp));
}
// Пароль входит в подпись: сменили пароль в Netlify — все старые входы сразу перестали действовать
async function sign(exp) {
  return hmac(secrets().session, `admin|${exp}|${await sha256Hex(secrets().password)}`);
}

function sameOrigin(request) {
  const site = request.headers.get('Sec-Fetch-Site'); // ставит сам браузер, подделать со страницы нельзя
  if (site && site !== 'same-origin') return false;
  const origin = request.headers.get('Origin');
  if (!origin || origin === 'null') return true; // cookie всё равно SameSite=Strict
  return origin === new URL(request.url).origin;
}

/* ---------- уведомления в Telegram ---------- */

// Подключиться может только тот, кто вошёл в админку: бот принимает лишь ссылку с кодом со страницы модерации.
function tgToken() {
  const t = (Netlify.env.get('TELEGRAM_BOT_TOKEN') || '').trim();
  return /^\d{5,}:[\w-]{30,}$/.test(t) ? t : '';
}
async function tg(method, body = {}) {
  let data = null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${tgToken()}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
    });
    data = await res.json();
  } catch { /* в тексте сетевой ошибки может оказаться адрес с ключом бота, поэтому его не пишем в журнал */ }
  if (!data || !data.ok) throw new Error(`telegram ${method}: ${data ? `${data.error_code} ${data.description}` : 'нет ответа'}`);
  return data.result;
}
async function tgSettings() {
  const d = await settingsStore().get('telegram', { type: 'json' });
  return { chats: d && Array.isArray(d.chats) ? d.chats : [], bot: (d && d.bot) || null };
}
async function tgBotName(st) {
  const key = (await sha256Hex(tgToken())).slice(0, 16);
  if (st.bot && st.bot.key === key) return st.bot.name;
  const name = (await tg('getMe')).username;
  // Сменили бота — прежние подключения к новому не относятся
  await settingsStore().setJSON('telegram', { chats: st.bot ? [] : st.chats, bot: { key, name } });
  if (st.bot) st.chats = [];
  return name;
}
async function tgCode(back = 0) {
  const slot = Math.floor(Date.now() / (TG_CODE_MINUTES * 60_000)) - back;
  return (await hmac(secrets().session, `tg|${slot}|${await sha256Hex(secrets().password)}`)).slice(0, 32);
}

async function notifyNewReview(r, origin) {
  if (!tgToken()) return;
  const { chats } = await tgSettings();
  const short = r.text.length > 700 ? `${r.text.slice(0, 700)}…` : r.text;
  const text = [
    'Новый отзыв на veroinna.com', '',
    `${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}  ${DIRECTIONS[r.direction]}`,
    [r.name, r.city].filter(Boolean).join(', '), '', short,
    ...(r.photos.length ? ['', `Фото: ${r.photos.length}`] : []),
    '', 'На сайте его пока не видно. Откройте страницу, чтобы одобрить или отклонить.',
  ].join('\n');
  await Promise.all(chats.map((c) => tg('sendMessage', {
    chat_id: c.id, text, link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[{ text: 'Открыть отзывы', url: `${origin}/api/reviews/admin` }]] },
  }).catch((e) => console.error('notify', e.message))));
}

async function telegramBlock(result) {
  const wrap = (body) => `<section class="tg"><h2>Уведомления в Telegram</h2>${body}</section>`;
  if (!tgToken()) return wrap('<p class="meta">Пока не настроены.</p>');
  const st = await tgSettings();
  let bot;
  try { bot = await tgBotName(st); } catch (e) {
    console.error('telegram', e.message);
    return wrap('<p class="err">Бот не отвечает. Проверьте ключ TELEGRAM_BOT_TOKEN в Netlify.</p>');
  }
  const form = (action, label, extra = '') => `<form method="post" action="/api/reviews/admin/telegram"><input type="hidden" name="action" value="${action}">${extra}<button>${label}</button></form>`;
  const msg = { ok: 'Готово, уведомления подключены.', none: 'Подключение пока не видно. Откройте бота по кнопке, нажмите в нём «Запустить» (Start) и проверьте ещё раз.', sent: 'Проверочное сообщение отправлено.', off: 'Уведомления отключены.', err: 'Telegram не ответил. Попробуйте ещё раз через минуту.' }[result];
  const list = st.chats.map((c) => `<li>${esc(c.name)} ${form('off', 'Отключить', `<input type="hidden" name="chat" value="${esc(c.id)}">`)}</li>`).join('');
  return wrap(`${msg ? `<p class="${result === 'none' || result === 'err' ? 'err' : 'good'}">${msg}</p>` : ''}
    ${list ? `<p class="meta">О каждом новом отзыве получают сообщение:</p><ul>${list}</ul>` : '<p class="meta">Пока никто не подключён.</p>'}
    <p class="meta">Чтобы подключить телефон: 1. Откройте бота и нажмите «Запустить». 2. Вернитесь сюда и нажмите «Проверить подключение».</p>
    <div class="actions"><a class="btn" href="https://t.me/${encodeURIComponent(bot)}?start=${await tgCode()}" target="_blank" rel="noopener noreferrer">1. Открыть бота</a>
    ${form('check', '2. Проверить подключение')}${list ? form('test', 'Отправить проверочное') : ''}</div>`);
}

async function adminTelegram(request) {
  if (!sameOrigin(request) || !(await isAdmin(request))) return new Response('Forbidden', { status: 403 });
  if (!tgToken()) return redirect('/api/reviews/admin');
  const form = await request.formData();
  const action = String(form.get('action') || '');
  const st = await tgSettings();
  const back = (t) => redirect(`/api/reviews/admin?t=${t}`);
  try {
    if (action === 'check') {
      const codes = [await tgCode(), await tgCode(1)];
      const found = new Map();
      let offset;
      for (let i = 0; i < 5; i++) {
        const updates = await tg('getUpdates', { allowed_updates: ['message'], limit: 100, ...(offset ? { offset } : {}) });
        for (const u of updates) {
          offset = u.update_id + 1;
          const m = u.message;
          if (!m || !m.chat || m.chat.type !== 'private' || typeof m.text !== 'string') continue;
          const code = (m.text.match(/^\/start ([a-f0-9]{32})$/) || [])[1];
          if (code && codes.includes(code))
            found.set(m.chat.id, clean([m.chat.first_name, m.chat.last_name].filter(Boolean).join(' ').slice(0, 60), 60) || 'Без имени');
        }
        if (updates.length < 100) break;
      }
      const fresh = [...found].filter(([id]) => !st.chats.some((c) => c.id === id)).slice(0, Math.max(0, TG_MAX_CHATS - st.chats.length));
      if (fresh.length) {
        await settingsStore().setJSON('telegram', { ...st, chats: [...st.chats, ...fresh.map(([id, name]) => ({ id, name }))] });
        for (const [id] of fresh) await tg('sendMessage', { chat_id: id, text: 'Готово! Сюда будут приходить новые отзывы с veroinna.com.' }).catch((e) => console.error('telegram', e.message));
      }
      return back(found.size ? 'ok' : 'none');
    }
    if (action === 'test') {
      for (const c of st.chats) await tg('sendMessage', { chat_id: c.id, text: 'Проверка: уведомления об отзывах с veroinna.com работают.' });
      return back('sent');
    }
    if (action === 'off') {
      await settingsStore().setJSON('telegram', { ...st, chats: st.chats.filter((c) => String(c.id) !== String(form.get('chat'))) });
      return back('off');
    }
  } catch (e) {
    console.error('telegram', e.message);
    return back('err');
  }
  return new Response('Bad request', { status: 400 });
}

/* ---------- ограничение частоты ---------- */

// Каждая попытка занимает своё «место» — отдельную запись, которую можно создать только один раз.
// Мест ровно столько, сколько разрешено, поэтому одновременные запросы лишнего не займут.
// Ключ: h/<что>/<кто>/<когда окно закончится>/<номер места>
function hitPrefix(kind, who, windowSec) {
  const w = windowSec * 1000;
  return `h/${kind}/${who}/${(Math.floor(Date.now() / w) + 1) * w}/`;
}
async function allowHit(kind, who, windowSec, max) {
  const store = hitsStore();
  const prefix = hitPrefix(kind, who, windowSec);
  const taken = (await store.list({ prefix })).blobs.length;
  for (let tries = 0; taken < max && tries < Math.min(max, 40); tries++) {
    // Мест мало — перебираем подряд, много — после первой неудачи берём случайное
    const slot = max <= 40 || tries === 0 ? (taken + tries) % max : Math.floor(Math.random() * max);
    if ((await store.set(prefix + slot, '1', { onlyIfNew: true })).modified) return true;
  }
  console.warn('limit', kind, who === 'all' ? 'all' : 'ip', `taken=${taken}/${max}`);
  return false;
}
async function clearHits(kind, who, windowSec) {
  const { blobs } = await hitsStore().list({ prefix: hitPrefix(kind, who, windowSec) });
  await Promise.all(blobs.map((b) => hitsStore().delete(b.key)));
}
async function cleanupHits() {
  const store = hitsStore();
  const { blobs } = await store.list();
  const old = blobs.filter(({ key }) => (key.startsWith('h/') ? Number(key.split('/')[3]) < Date.now() : !key.startsWith('trust/')));
  await Promise.all(old.slice(0, 200).map((b) => store.delete(b.key)));
}

/* ---------- помощники ---------- */

function clean(v, max, multiline = false) {
  if (typeof v !== 'string') return '';
  let s = v.normalize('NFC').replace(/\r\n?/g, '\n')
    .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, ''); // невидимые знаки, которыми подделывают текст
  s = multiline ? s.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '') : s.replace(/[\u0000-\u001F\u007F]/g, ' ');
  s = s.trim();
  return s.length > max ? '' : s;
}

function sniff(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

function randomHex(n) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function sha256Hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256Hex(String(a)), sha256Hex(String(b))]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}
// У адресов нового вида (IPv6) одному человеку выдают целую сеть /64 и он может менять адрес без конца,
// поэтому считаем всю сеть одним посетителем.
function ipGroup(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::').map((x) => (x ? x.split(':') : []));
  const full = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return full.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':') + '::/64';
}
async function ipHash(context) {
  return (await sha256Hex(`${ipGroup(context.ip || 'local')}|${secrets().session || 'veroinna'}`)).slice(0, 32);
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  const extra = (Netlify.env.get('EXTRA_ORIGIN') || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && (ALLOWED_ORIGINS.includes(origin) || extra.includes(origin))) {
    return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  }
  return {};
}
// Отзывы и фото принимаем только со страниц сайта
function fromSite(request) {
  return 'Access-Control-Allow-Origin' in corsHeaders(request);
}
function preflight(request) {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept',
      'Access-Control-Max-Age': '86400',
    },
  });
}
function json(obj, status, request, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...corsHeaders(request), ...extra },
  });
}
const ADMIN_SCRIPT = `document.querySelectorAll('[data-confirm]').forEach(b=>b.closest('form').addEventListener('submit',e=>{if(!confirm('Удалить отзыв и фото навсегда? Это нельзя отменить.'))e.preventDefault();}));`;
async function html(body, status = 200) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ADMIN_SCRIPT));
  const scriptHash = btoa(String.fromCharCode(...new Uint8Array(digest)));
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
      'Content-Security-Policy': `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}
function redirect(to, extra = {}) {
  return new Response(null, { status: 303, headers: { Location: to, 'Cache-Control': 'no-store', ...extra } });
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

function page(title, body) {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${esc(title)} · VEROINNA</title>
<style>
:root{--gold:#c9a45c;--bg:#0d0d0d;--card:#181818;--ink:#f3eee4;--soft:#a9a29a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,sans-serif;padding:20px;max-width:900px;margin:auto}
h1{font-size:24px;margin:0}h2{font-size:19px;margin:4px 0}
header{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px}
nav{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:18px}
nav a{color:var(--ink);text-decoration:none;border:1px solid var(--gold);border-radius:20px;padding:6px 14px}
nav a.on{background:var(--gold);color:#000}
article{background:var(--card);border:1px solid #3a3226;border-radius:14px;padding:16px;margin-bottom:14px}
.stars{color:var(--gold);letter-spacing:2px}.meta{color:var(--soft);font-size:14px}
.text{white-space:pre-wrap}.photos{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
.photos img{height:140px;border-radius:8px;border:1px solid #333;object-fit:cover}
.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
button{font:inherit;cursor:pointer;border-radius:10px;padding:8px 16px;border:1px solid var(--gold);background:transparent;color:var(--ink)}
button.ok{background:var(--gold);color:#000}button.del{border-color:#a33;color:#f99}
.login{max-width:340px;margin:12vh auto;display:grid;gap:14px}
.login label{display:grid;gap:6px}.login input{font:inherit;padding:10px;border-radius:10px;border:1px solid #444;background:#111;color:var(--ink)}
.err{color:#f99}.good{color:#9fd8a0}.empty{color:var(--soft)}
.tg{border-top:1px solid #3a3226;margin-top:28px;padding-top:18px}.tg ul{list-style:none;padding:0}.tg li{display:flex;align-items:center;gap:12px;margin:8px 0}
a.btn{color:#000;background:var(--gold);border-radius:10px;padding:8px 16px;text-decoration:none}
</style></head><body>${body}
<script>${ADMIN_SCRIPT}</script>
</body></html>`;
}
