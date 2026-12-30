// Ставит надпись VEROINNA на фото из папки assets.
// Запуск: cd tools && npm install && node watermark.cjs
// Повторный запуск безопасен: уже подписанные фото узнаются по метке в файле и пропускаются.
const sharp = require('sharp'), fontkit = require('fontkit'), fs = require('fs'), path = require('path');
const DIR = path.join(__dirname, '..', 'assets');
const MARK = 'VEROINNA veroinna.com';

// Не подписываем: скриншоты переписок (надпись мешала бы читать), обложки, где имя уже есть,
// и размытый фон с огоньками. Фото блюд — снимки Инны (подтверждено 30.12.2026).
const SKIP = [/^gd-r[nv]-/, /^img-0(05|06|07|08|09|1[0-4])\./, /^img-1(0[89]|1[0-3]|18|19|20)\./,
  /^og-/, /^menu-inna-cover/, /^ny-lights/];
// Коллажи «до/после»: надпись по центру снизу, на стыке двух снимков, чтобы её нельзя было просто отрезать.
const COLLAGE = [/^gd-ab-/, /^img-0(6[89]|7[2-9]|8[012689]|9[01237])\./, /^img-101\./];

// Внизу кадра уже есть текст: надпись ставим сверху справа.
const TOP = [/^img-095\./, /^img-125\./];

const font = fontkit.openSync(path.join(DIR, 'font-004.woff2'));
const SPACING = 0.14; // разрядка, доля от размера букв
const run = font.layout('VEROINNA');
let x = 0; const parts = [];
run.glyphs.forEach((g, i) => {
  parts.push(`<path transform="translate(${x} 0)" d="${g.path.toSVG()}"/>`);
  x += run.positions[i].xAdvance + (i < run.glyphs.length - 1 ? SPACING * font.unitsPerEm : 0);
});
const RAW_W = x, CAP = font.capHeight || font.unitsPerEm * 0.7;

function overlay(W, H, collage, top) {
  const w = Math.round(Math.max(Math.min(W * (collage ? 0.24 : 0.25), H * 0.6), 84)), k = w / RAW_W, h = CAP * k;
  const m = Math.round(Math.max(Math.min(W, H) * 0.03, 10));
  const left = collage ? (W - w) / 2 : W - w - m, base = top ? Math.round(m + h) : H - m;
  const g = `<g transform="translate(${left.toFixed(1)} ${base}) scale(${k} ${-k})">${parts.join('')}</g>`;
  const blur = Math.max(1.2, h * 0.16).toFixed(2);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><filter id="s" x="-20%" y="-100%" width="140%" height="300%"><feGaussianBlur stdDeviation="${blur}"/></filter></defs>` +
    `<g filter="url(#s)" fill="#000" opacity=".6">${g}</g><g fill="#fff" opacity=".72">${g}</g></svg>`);
}

(async () => {
  const only = process.argv.slice(2);
  const files = fs.readdirSync(DIR).filter(f => /\.(jpe?g)$/i.test(f) && !SKIP.some(r => r.test(f)) && (!only.length || only.includes(f)));
  let done = 0, had = 0, before = 0, after = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let f; (f = files.pop());) {
      const p = path.join(DIR, f), src = fs.readFileSync(p), meta = await sharp(src).metadata();
      if (meta.exif && meta.exif.includes(Buffer.from(MARK))) { had++; continue; }
      const out = await sharp(src).composite([{ input: overlay(meta.width, meta.height, COLLAGE.some(r => r.test(f)), TOP.some(r => r.test(f))) }])
        .withExif({ IFD0: { Copyright: MARK, Artist: 'Inna Sindeleeva' } })
        .jpeg({ quality: 90, mozjpeg: true }).toBuffer();
      fs.writeFileSync(p, out); done++; before += src.length; after += out.length;
    }
  }));
  console.log(`подписано ${done}, уже были подписаны ${had}; вес ${(before / 1048576).toFixed(1)} -> ${(after / 1048576).toFixed(1)} МБ`);
})();
