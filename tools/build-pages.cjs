// Собирает страницы сайта из одного исходника src/site.html.
// Запуск: node tools/build-pages.cjs   (править нужно src/site.html, а не готовые страницы)
//
// Что получается: index.html (главная = «Я Богиня»), goddess/, posing/, prep/, training/, menu/,
// 404.html, robots.txt, sitemap.xml, assets/lang/en.json и kk.json.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..'), SITE = 'https://veroinna.com';
const { PAGES, VERIFY, PERSON } = require('./pages.config.cjs');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const sha = (s, alg = 'sha256', enc = 'base64') => crypto.createHash(alg).update(s, 'utf8').digest(enc);
const esc = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const norm = s => s.replace(/\s+/g, ' ').trim();
const ENT = { nbsp: '\u00a0', amp: '&', quot: '"', lt: '<', gt: '>', mdash: '—', ndash: '–', laquo: '«', raquo: '»', hellip: '…', shy: '\u00ad' };
const decode = s => s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (m, d, x, n) => d ? String.fromCodePoint(+d) : x ? String.fromCodePoint(parseInt(x, 16)) : ENT[n] ?? m);
const plain = h => norm(decode(h.replace(/<[^>]+>/g, ' '))).replace(/ ([.,!?])/g, '$1');
function one(s, a, b) { // замена, которая обязана сработать ровно один раз
  const n = typeof a === 'string' ? s.split(a).length - 1 : (s.match(new RegExp(a.source, a.flags.replace('g', '') + 'g')) || []).length;
  if (n !== 1) throw Error(`ожидалось одно совпадение, найдено ${n}: ${a}`);
  return s.replace(a, () => b);
}
// Файл на диске меняем, только если содержимое другое
const written = [];
function write(f, text) {
  const p = path.join(ROOT, f);
  if (fs.existsSync(p) && fs.readFileSync(p, 'utf8') === text) return;
  fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); written.push(f);
}

const src = read('src/site.html');

// --- разрезаем исходник: шапка | пять направлений | общий низ
const marks = [...src.matchAll(/<div class="page" id="(\w+)">/g)];
const END = src.lastIndexOf('<!-- CONTACTS: back page of the programme -->');
if (marks.length !== 5 || END < marks[4].index) throw Error('не нашёл пять разделов в src/site.html');
const top = src.slice(0, marks[0].index), bottom = src.slice(END), part = {};
marks.forEach((m, i) => { part[m[1]] = src.slice(m.index, i < 4 ? marks[i + 1].index : END); });
const idsOf = h => [...h.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);

// --- словари: берём только те фразы, которые есть на сайте
const used = new Set();
const body = src.slice(src.indexOf('<body')).replace(/<style[\s\S]*?<\/style>/g, '');
const markup = body.replace(/<script[\s\S]*?<\/script>/g, ' ');
for (const t of markup.split(/<[^>]+>/)) used.add(norm(decode(t)));
for (const m of markup.matchAll(/\s[\w-]+="([^"]*)"/g)) {
  used.add(norm(decode(m[1])));
  if (/^https:\/\/wa\.me/.test(m[1])) used.add(norm(new URL(decode(m[1])).searchParams.get('text') || ''));
}
for (const m of body.matchAll(/'([^'\n]*[А-Яа-я][^'\n]*)'/g)) used.add(norm(m[1]));
const langUrl = {}, missing = {};
for (const l of ['en', 'kk']) {
  const d = JSON.parse(read(`src/lang/${l}.json`)), out = {};
  for (const k of Object.keys(d)) if (used.has(k) && d[k] !== k) out[k] = d[k];
  missing[l] = [...used].filter(k => /[А-Яа-яЁё]{2}/.test(k) && !(k in d));
  const json = JSON.stringify(out);
  write(`assets/lang/${l}.json`, json);
  langUrl[l] = `/assets/lang/${l}.json?v=${sha(json, 'sha256', 'hex').slice(0, 8)}`;
}

// --- разметка для поисковиков (JSON-LD)
const personId = SITE + '/#inna', orgId = SITE + '/#veroinna';
function faq(html) {
  return [...html.matchAll(/<details>\s*<summary[^>]*>([\s\S]*?)<\/summary>\s*<p>([\s\S]*?)<\/p>\s*<\/details>/g)]
    .map(m => ({ '@type': 'Question', name: plain(m[1]), acceptedAnswer: { '@type': 'Answer', text: plain(m[2]) } }));
}
function jsonLd(id, p, url) {
  const g = [
    { '@type': 'WebPage', '@id': url + '#page', url, name: p.ru.t, description: p.ru.d, inLanguage: 'ru', isPartOf: { '@id': SITE + '/#site' }, about: { '@id': personId },
      primaryImageOfPage: SITE + p.cover },
    { '@type': 'WebSite', '@id': SITE + '/#site', url: SITE + '/', name: 'VEROINNA', inLanguage: ['ru', 'kk', 'en'], publisher: { '@id': orgId } },
    { '@type': 'Person', '@id': personId, ...PERSON, url: SITE + '/' },
    { '@type': 'Organization', '@id': orgId, name: 'VEROINNA', url: SITE + '/', logo: SITE + '/assets/icon-512.png', founder: { '@id': personId }, telephone: PERSON.telephone, email: PERSON.email, sameAs: PERSON.sameAs },
  ];
  if (p.service) g.push({ '@type': 'Service', '@id': url + '#service', url, provider: { '@id': orgId }, areaServed: 'Worldwide', ...p.service });
  if (p.book) g.push(...p.book.map(b => ({ '@type': 'Book', author: { '@id': personId }, publisher: { '@id': orgId }, inLanguage: 'ru', bookFormat: 'https://schema.org/EBook', url, ...b })));
  if (id !== 'home' && id !== 'goddess') g.push({ '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'VEROINNA', item: SITE + '/' }, { '@type': 'ListItem', position: 2, name: p.name, item: url }] });
  const q = faq(part[p.part]);
  if (q.length) g.push({ '@type': 'FAQPage', '@id': url + '#faq', mainEntity: q });
  return `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': g }).replace(/</g, '\\u003c')}</script>`;
}

// --- первый скрипт страницы: защита от показа в чужом окне, ожидание языка, старые ссылки
function headScript(id) {
  let old = '';
  if (id === 'home') { // раньше все направления жили на главной: veroinna.com/#posing, /#mn-buy и т. п.
    const m = {};
    for (const k of Object.keys(part)) if (k !== 'goddess') m[k] = idsOf(part[k]).filter(x => x !== k);
    old = `var M=${JSON.stringify(m)},h=location.hash.slice(1);for(var k in M)if(h&&(h===k||M[k].indexOf(h)>=0)){location.replace('/'+k+'/'+(h===k?'':'#'+h));return;}`;
  }
  return `<script>(function(){var d=document.documentElement;d.className+=' js';` +
    `if(self!==top){d.style.display='none';try{top.location=self.location.href;}catch(e){}return;}${old}` +
    `var U=${JSON.stringify(langUrl)},l=null;try{l=localStorage.getItem('veroinna-lang');}catch(e){}` +
    `if(U[l]){d.classList.add('lang-wait');setTimeout(function(){d.classList.remove('lang-wait');},2500);var p=document.createElement('link');p.rel='preload';p.as='fetch';p.crossOrigin='anonymous';p.href=U[l];document.head.appendChild(p);}` +
    `})();</script>`;
}

// --- правила безопасности (CSP): браузер выполнит только скрипты, чьи отпечатки перечислены здесь
function csp(html) {
  const hashes = [...html.matchAll(/<script(?![^>]*(?:\ssrc=|ld\+json))[^>]*>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${sha(m[1])}'`);
  return ["default-src 'none'", `script-src ${[...new Set(hashes)].join(' ')}`, "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://veroinna-reviews.netlify.app", "connect-src 'self' https://veroinna-reviews.netlify.app",
    "font-src 'self'", "media-src 'self'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'self'",
    "worker-src 'none'", "manifest-src 'none'", "require-trusted-types-for 'script'", "trusted-types 'none'"].join('; ');
}

const NOTE = '<!-- Страница собрана автоматически: node tools/build-pages.cjs. Правки вносить в src/site.html -->';
function finish(html) {
  html = html.replace(/([\s"'(])assets\//g, '$1/assets/');
  return one(html, '<!--CSP-->', `<meta http-equiv="Content-Security-Policy" content="${csp(html)}"/><meta name="referrer" content="strict-origin-when-cross-origin"/>`);
}

for (const [id, p] of Object.entries(PAGES)) {
  const url = SITE + p.path, canonical = SITE + (p.canonical || p.path);
  let h = top + part[p.part] + bottom;
  h = one(h, '<html lang="ru">', `<html lang="ru" data-page="${p.part}">\n${NOTE}`);
  h = one(h, '<meta charset="utf-8"/>', '<meta charset="utf-8"/><!--CSP-->');
  h = one(h, /<title>[^<]*<\/title>/, `<title>${esc(p.ru.t)}</title>`);
  h = one(h, /<meta content="[^"]*" name="description"\/>/, `<meta content="${esc(p.ru.d)}" name="description"/>`);
  h = one(h, /<!-- Превью ссылки[^>]*-->/, '');
  h = one(h, /<meta property="og:title" content="[^"]*"\/>/, `<meta property="og:title" content="${esc(p.og || p.ru.t)}"/>`);
  h = one(h, /<meta property="og:description" content="[^"]*"\/>/, `<meta property="og:description" content="${esc(p.ru.d)}"/>`);
  h = one(h, /<meta property="og:url" content="[^"]*"\/>/, `<meta property="og:url" content="${canonical}"/>`);
  h = one(h, /<link rel="canonical" href="[^"]*"\/>/, `<link rel="canonical" href="${canonical}"/>`);
  h = one(h, /<meta property="og:image" content="[^"]*"\/>/, `<meta property="og:image" content="${SITE + p.cover}"/>`);
  h = one(h, /<meta property="og:image:alt" content="[^"]*"\/>/, `<meta property="og:image:alt" content="${esc(p.coverAlt)}"/>`);
  h = one(h, '<meta name="twitter:card" content="summary_large_image"/>', '<meta name="twitter:card" content="summary_large_image"/>' +
    '<link rel="apple-touch-icon" href="/assets/icon-180.png"/><link rel="icon" type="image/png" sizes="512x512" href="/assets/icon-512.png"/><meta name="theme-color" content="#0A0907"/>' +
    (VERIFY.google ? `<meta name="google-site-verification" content="${VERIFY.google}"/>` : '') + (VERIFY.yandex ? `<meta name="yandex-verification" content="${VERIFY.yandex}"/>` : '') +
    jsonLd(id, p, canonical));
  h = one(h, '<!--HEAD-SCRIPT-->', headScript(id));
  h = one(h, new RegExp(` data-dir="${p.part}"`), ` aria-current="page" class="active" data-dir="${p.part}"`);
  h = one(h, '/*LANG-FILES*/{}', JSON.stringify(langUrl));
  h = one(h, '/*LANG-META*/{}', JSON.stringify({ en: p.en, kk: p.kk }));
  h = h.replace(/(<img\b[^>]*?)\sdata-src=/g, '$1 src='); // на странице только своё направление — откладывать фото незачем
  write(p.path.slice(1) + 'index.html', finish(h));
}

// --- страница «не найдено», файлы для поисковиков
write('404.html', finish(read('src/404.html')));
write('robots.txt', `User-agent: *\nDisallow: /src/\nDisallow: /tools/\nDisallow: /reviews-netlify/\n\nSitemap: ${SITE}/sitemap.xml\n`);
const today = new Date().toISOString().slice(0, 10), oldMap = fs.existsSync(path.join(ROOT, 'sitemap.xml')) ? read('sitemap.xml') : '';
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  Object.values(PAGES).filter(p => !p.canonical).map(p => {
    const was = oldMap.match(new RegExp(`<loc>${SITE + p.path}</loc><lastmod>([\\d-]+)`)), changed = written.includes(p.path.slice(1) + 'index.html');
    return `  <url><loc>${SITE + p.path}</loc><lastmod>${was && !changed ? was[1] : today}</lastmod></url>\n`;
  }).join('') + `</urlset>\n`);

console.log(written.length ? 'обновлено: ' + written.join(', ') : 'изменений нет');
for (const l of ['en', 'kk']) console.log(`без перевода (${l}): ${missing[l].length}`, missing[l].slice(0, 40));
