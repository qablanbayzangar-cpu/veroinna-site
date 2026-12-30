// Рисует иконки сайта и картинки для превью ссылок (WhatsApp, Telegram) для каждого направления.
// Запуск на Mac: node tools/covers.cjs  (берёт системные шрифты Georgia и Helvetica Neue, как в og-cover.jpg)
const sharp = require('sharp'), fontkit = require('fontkit'), path = require('path');
const A = f => path.join(__dirname, '..', 'assets', f);
const PAGES = {
  posing: { t: ['Позирование'], s: ['Персональные и групповые занятия,', 'онлайн и офлайн'] },
  prep: { t: ['Подготовка', 'к соревнованиям'], s: ['Питание, тренировки, позирование', 'и сценический образ'] },
  training: { t: ['Тренировка', '+ питание'], s: ['Персональное онлайн-сопровождение'] },
  menu: { t: ['Книга рецептов'], s: ['Рецепты с граммовками и КБЖУ', 'в телефоне'] },
};
(async () => {
  for (const [id, p] of Object.entries(PAGES)) {
    const two = p.t.length > 1, y0 = two ? 262 : 296, size = 70, y1 = y0 + (two ? 78 : 0);
    const T = (s, x, y, fs, fill, extra = '') => `<text x="${x}" y="${y}" font-size="${fs}" fill="${fill}" ${extra}>${s}</text>`;
    const serif = 'font-family="Georgia" font-weight="700"', sans = 'font-family="Helvetica Neue, Helvetica, Arial"';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="726" height="630" fill="#0A0A07"/>` +
      T('VEROINNA', 72, 137, 22, '#EBC873', sans + ' font-weight="700" letter-spacing="5"') + `<rect x="72" y="175" width="72" height="3" fill="#D9A84A"/>` +
      p.t.map((t, i) => T(t, 70, y0 + i * 78, size, two && !i ? '#F2EADA' : '#EBC873', serif)).join('') +
      p.s.map((t, i) => T(t, 72, y1 + 84 + i * 36, 25, '#F2EADA', sans + ' font-weight="500"')).join('') +
      T('Инна Синделеева, многократная чемпионка IFBB', 72, 543, 21, '#BDB29A', sans) + `</svg>`;
    await sharp(A('og-cover.jpg')).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 88, mozjpeg: true }).toFile(A(`og-${id}.jpg`));
  }
  const g = fontkit.openSync(A('font-004.woff2')).layout('V').glyphs[0], b = g.path.bbox, k = 270 / (b.maxY - b.minY);
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#141210"/>` +
    `<g fill="#D9B36A" transform="translate(${256 - k * (b.minX + b.maxX) / 2} ${256 + k * (b.minY + b.maxY) / 2}) scale(${k} ${-k})"><path d="${g.path.toSVG()}"/></g></svg>`;
  await sharp(Buffer.from(icon)).png().toFile(A('icon-512.png'));
  await sharp(Buffer.from(icon)).resize(180).png().toFile(A('icon-180.png'));
  console.log('готово');
})();
