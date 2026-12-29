// Сервер отзывов VEROINNA — Cloudflare Worker.
// Хранение: D1 (тексты), KV (фото). Пароль и ключ сессии — только в секретах Cloudflare.
//
//   GET  /api/reviews                 — одобренные отзывы для сайта
//   POST /api/reviews                 — новый отзыв (статус «на проверке»)
//   GET  /api/reviews/photo/<id>      — фото (неодобренные — только для админа)
//   GET  /api/reviews/admin           — страница модерации (пароль)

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
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const REVIEWS_PER_HOUR = 5;
const LOGIN_FAILS_PER_15MIN = 10;
const SESSION_HOURS = 12;
const COOKIE = 'rv_admin';

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (e) {
      console.error(e && e.stack ? e.stack : e);
      return json({ error: 'server' }, 500, request, env);
    }
  },
};

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const m = request.method;

  if (m === 'OPTIONS' && path.startsWith('/api/reviews')) return preflight(request, env);

  if (path === '/api/reviews') {
    if (m === 'GET') return listApproved(request, env);
    if (m === 'POST') return submit(request, env);
    return json({ error: 'method' }, 405, request, env);
  }

  const photo = path.match(/^\/api\/reviews\/photo\/([a-f0-9]{32})$/);
  if (photo && (m === 'GET' || m === 'HEAD')) return servePhoto(request, env, photo[1]);

  if (path === '/api/reviews/admin' && m === 'GET') return adminPage(request, env, url);
  if (path === '/api/reviews/admin/login' && m === 'POST') return adminLogin(request, env);
  if (path === '/api/reviews/admin/logout' && m === 'POST') return adminLogout(request, env);
  if (path === '/api/reviews/admin/action' && m === 'POST') return adminAction(request, env);

  return json({ error: 'not_found' }, 404, request, env);
}

/* ---------- публичная часть ---------- */

async function listApproved(request, env) {
  const { results } = await env.DB.prepare(
    `SELECT name, city, direction, rating, text, photos, published_at
       FROM reviews WHERE status = 'approved'
       ORDER BY published_at DESC LIMIT 500`
  ).all();
  const reviews = results.map((r) => ({
    name: r.name,
    city: r.city,
    direction: r.direction,
    rating: r.rating,
    text: r.text,
    photos: parsePhotos(r.photos).map((id) => `/api/reviews/photo/${id}`),
    published_at: r.published_at,
  }));
  return json({ reviews }, 200, request, env, { 'Cache-Control': 'no-store' });
}

async function submit(request, env) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY_BYTES) return json({ error: 'too_large' }, 413, request, env);
  if (!(request.headers.get('Content-Type') || '').includes('application/json'))
    return json({ error: 'bad_type' }, 415, request, env);

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: 'too_large' }, 413, request, env);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return json({ error: 'bad_json' }, 400, request, env);
  }
  if (!data || typeof data !== 'object') return json({ error: 'bad_json' }, 400, request, env);

  // Ловушка для ботов: людям это поле не видно. Боту отвечаем «принято», но не сохраняем.
  if (typeof data.website === 'string' && data.website.trim() !== '')
    return json({ status: 'pending' }, 200, request, env);

  const name = clean(data.name, 80);
  const city = clean(data.city, 100);
  const text = clean(data.text, 2500, true);
  const direction = typeof data.direction === 'string' ? data.direction : '';
  const rating = Number(data.rating);
  if (
    name.length < 1 ||
    text.length < 10 ||
    !Object.hasOwn(DIRECTIONS, direction) ||
    !Number.isInteger(rating) || rating < 1 || rating > 5 ||
    data.consent !== true
  ) return json({ error: 'invalid' }, 400, request, env);

  const photosIn = data.photos === undefined ? [] : data.photos;
  if (!Array.isArray(photosIn) || photosIn.length > MAX_PHOTOS)
    return json({ error: 'bad_photos' }, 400, request, env);
  const photos = [];
  for (const p of photosIn) {
    const decoded = decodePhoto(p);
    if (!decoded) return json({ error: 'bad_photos' }, 400, request, env);
    photos.push(decoded);
  }

  const ip = await ipHash(request, env);
  if (!(await allowHit(env, 'review', ip, 3600, REVIEWS_PER_HOUR)))
    return json({ error: 'rate_limited' }, 429, request, env);

  const photoIds = [];
  for (const p of photos) {
    const id = randomHex(16);
    await env.PHOTOS.put(`p:${id}`, p.bytes, { metadata: { type: p.type } });
    photoIds.push(id);
  }

  await env.DB.prepare(
    `INSERT INTO reviews (id, name, city, direction, rating, text, photos, status, created_at, ip_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  ).bind(randomHex(16), name, city, direction, rating, text, JSON.stringify(photoIds), new Date().toISOString(), ip).run();

  return json({ status: 'pending' }, 201, request, env);
}

async function servePhoto(request, env, id) {
  const row = await env.DB.prepare(
    `SELECT status FROM reviews WHERE photos LIKE ? LIMIT 1`
  ).bind(`%"${id}"%`).first();
  if (!row) return new Response('Not found', { status: 404 });
  const approved = row.status === 'approved';
  if (!approved && !(await isAdmin(request, env))) return new Response('Not found', { status: 404 });

  const obj = await env.PHOTOS.getWithMetadata(`p:${id}`, { type: 'arrayBuffer' });
  if (!obj || !obj.value) return new Response('Not found', { status: 404 });
  const type = obj.metadata && PHOTO_TYPES.includes(obj.metadata.type) ? obj.metadata.type : 'application/octet-stream';
  return new Response(request.method === 'HEAD' ? null : obj.value, {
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

function adminConfigured(env) {
  return typeof env.ADMIN_PASSWORD === 'string' && env.ADMIN_PASSWORD.length >= 8 &&
    typeof env.SESSION_SECRET === 'string' && env.SESSION_SECRET.length >= 16;
}

async function adminPage(request, env, url) {
  if (!adminConfigured(env)) return html(page('Не настроено', '<p>Пароль администратора не задан в секретах Cloudflare.</p>'), 503);
  if (!(await isAdmin(request, env))) {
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

  const status = ['pending', 'approved', 'rejected'].includes(url.searchParams.get('s')) ? url.searchParams.get('s') : 'pending';
  const { results } = await env.DB.prepare(
    `SELECT id, name, city, direction, rating, text, photos, status, created_at, published_at
       FROM reviews WHERE status = ? ORDER BY created_at DESC LIMIT 300`
  ).bind(status).all();
  const counts = {};
  const c = await env.DB.prepare(`SELECT status, COUNT(*) n FROM reviews GROUP BY status`).all();
  for (const r of c.results) counts[r.status] = r.n;

  const tabs = [['pending', 'На проверке'], ['approved', 'Одобренные'], ['rejected', 'Отклонённые']]
    .map(([k, t]) => `<a href="?s=${k}" class="${k === status ? 'on' : ''}">${t} (${counts[k] || 0})</a>`).join('');

  const cards = results.map((r) => {
    const photos = parsePhotos(r.photos).map((id) =>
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
    <nav>${tabs}</nav>${cards}`));
}

async function adminLogin(request, env) {
  if (!adminConfigured(env)) return html(page('Не настроено', '<p>Пароль не задан.</p>'), 503);
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  const ip = await ipHash(request, env);
  if (!(await underLimit(env, 'login', ip, 900, LOGIN_FAILS_PER_15MIN))) return redirect('/api/reviews/admin?e=limit');

  const form = await request.formData();
  const password = String(form.get('password') || '');
  if (!(await safeEqual(password, env.ADMIN_PASSWORD))) {
    await recordHit(env, 'login', ip);
    return redirect('/api/reviews/admin?e=wrong');
  }
  const exp = Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600;
  const token = `${exp}.${await hmac(env.SESSION_SECRET, `admin|${exp}`)}`;
  return redirect('/api/reviews/admin', {
    'Set-Cookie': `${COOKIE}=${token}; Path=/api/reviews; Max-Age=${SESSION_HOURS * 3600}; HttpOnly; Secure; SameSite=Strict`,
  });
}

async function adminLogout(request) {
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  return redirect('/api/reviews/admin', {
    'Set-Cookie': `${COOKIE}=; Path=/api/reviews; Max-Age=0; HttpOnly; Secure; SameSite=Strict`,
  });
}

async function adminAction(request, env) {
  if (!sameOrigin(request) || !(await isAdmin(request, env))) return new Response('Forbidden', { status: 403 });
  const form = await request.formData();
  const id = String(form.get('id') || '');
  const action = String(form.get('action') || '');
  const back = ['pending', 'approved', 'rejected'].includes(form.get('s')) ? form.get('s') : 'pending';
  if (!/^[a-f0-9]{32}$/.test(id)) return new Response('Bad request', { status: 400 });

  if (action === 'approve') {
    await env.DB.prepare(
      `UPDATE reviews SET status = 'approved', published_at = COALESCE(published_at, ?) WHERE id = ?`
    ).bind(new Date().toISOString(), id).run();
  } else if (action === 'reject') {
    await env.DB.prepare(`UPDATE reviews SET status = 'rejected' WHERE id = ?`).bind(id).run();
  } else if (action === 'delete') {
    const row = await env.DB.prepare(`SELECT photos FROM reviews WHERE id = ?`).bind(id).first();
    if (row) {
      for (const p of parsePhotos(row.photos)) await env.PHOTOS.delete(`p:${p}`);
      await env.DB.prepare(`DELETE FROM reviews WHERE id = ?`).bind(id).run();
    }
  } else {
    return new Response('Bad request', { status: 400 });
  }
  return redirect(`/api/reviews/admin?s=${back}`);
}

async function isAdmin(request, env) {
  if (!adminConfigured(env)) return false;
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([a-f0-9]{64})`));
  if (!m) return false;
  const exp = Number(m[1]);
  if (!(exp > Date.now() / 1000)) return false;
  return safeEqual(m[2], await hmac(env.SESSION_SECRET, `admin|${exp}`));
}

function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // старые браузеры; cookie всё равно SameSite=Strict
  return origin === new URL(request.url).origin;
}

/* ---------- помощники ---------- */

function clean(v, max, multiline = false) {
  if (typeof v !== 'string') return '';
  let s = v.normalize('NFC').replace(/\r\n?/g, '\n');
  s = multiline ? s.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '') : s.replace(/[\u0000-\u001F\u007F]/g, ' ');
  s = s.trim();
  return s.length > max ? '' : s; // длиннее лимита — отклоняем целиком
}

function decodePhoto(p) {
  if (typeof p !== 'string') return null;
  const m = p.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  if (m[2].length > Math.ceil(MAX_PHOTO_BYTES / 3) * 4 + 4) return null;
  let bin;
  try { bin = atob(m[2]); } catch { return null; }
  if (bin.length === 0 || bin.length > MAX_PHOTO_BYTES) return null;
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const type = sniff(bytes);
  if (!type || type !== m[1]) return null; // содержимое должно совпадать с заявленным типом
  return { type, bytes };
}

function sniff(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

function parsePhotos(s) {
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? a.filter((x) => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x)) : [];
  } catch { return []; }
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
  // сравниваем хэши, чтобы время сравнения не зависело от содержимого
  const [x, y] = await Promise.all([sha256Hex(String(a)), sha256Hex(String(b))]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

async function ipHash(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  return (await sha256Hex(`${ip}|${env.SESSION_SECRET || 'veroinna'}`)).slice(0, 32);
}

async function underLimit(env, kind, ip, windowSec, max) {
  const since = Math.floor(Date.now() / 1000) - windowSec;
  const row = await env.DB.prepare(`SELECT COUNT(*) n FROM hits WHERE kind = ? AND ip_hash = ? AND at > ?`).bind(kind, ip, since).first();
  return (row ? row.n : 0) < max;
}

async function recordHit(env, kind, ip) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hits (kind, ip_hash, at) VALUES (?, ?, ?)`).bind(kind, ip, now),
    env.DB.prepare(`DELETE FROM hits WHERE at < ?`).bind(now - 86400),
  ]);
}

async function allowHit(env, kind, ip, windowSec, max) {
  if (!(await underLimit(env, kind, ip, windowSec, max))) return false;
  await recordHit(env, kind, ip);
  return true;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) {
    return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  }
  return {};
}

function preflight(request, env) {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request, env),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept',
      'Access-Control-Max-Age': '86400',
    },
  });
}

function json(obj, status, request, env, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...corsHeaders(request, env), ...extra },
  });
}

function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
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
.err{color:#f99}.empty{color:var(--soft)}
</style></head><body>${body}
<script>document.querySelectorAll('[data-confirm]').forEach(b=>b.closest('form').addEventListener('submit',e=>{if(!confirm('Удалить отзыв и фото навсегда? Это нельзя отменить.'))e.preventDefault();}));</script>
</body></html>`;
}
