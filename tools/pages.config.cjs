// Адреса страниц и то, что видят поисковики и превью ссылок в мессенджерах.
// t — заголовок вкладки, d — описание под ссылкой в поиске.

// Коды подтверждения из Google Search Console и Яндекс Вебмастера (это не пароли, их видно на странице)
exports.VERIFY = { google: '', yandex: '' };

exports.PERSON = {
  name: 'Инна Синделеева',
  alternateName: 'Inna Sindeleeva',
  jobTitle: 'Нутрициолог, психолог, международный тренер по позированию',
  description: 'Многократная чемпионка IFBB, автор методики VEROINNA POSING CODE и проекта «Я Богиня».',
  image: 'https://veroinna.com/assets/og-cover.jpg',
  telephone: '+77473649227',
  email: 'sindeleeva.in88@gmail.com',
  sameAs: ['https://www.instagram.com/veroinna_official', 'https://t.me/Veroinna'],
};

const goddess = {
  part: 'goddess', name: 'Я Богиня', cover: '/assets/og-cover.jpg', coverAlt: 'Инна Синделеева на сцене VEROINNA POSING CODE',
  ru: { t: 'Инна Синделеева — VEROINNA: проект «Я Богиня», питание и тренировки', d: 'Проект «Я Богиня» Инны Синделеевой: план питания, тренировки и поддержка команды от трёх месяцев. Многократная чемпионка IFBB, нутрициолог, тренер по позированию.' },
  en: { t: 'Inna Sindeleeva — VEROINNA: “I Am a Goddess” project, nutrition and training', d: 'The “I Am a Goddess” project by Inna Sindeleeva: a nutrition plan, training and team support from three months. Multiple IFBB champion, nutrition specialist and posing coach.' },
  kk: { t: 'Инна Синделеева — VEROINNA: «Я Богиня» жобасы, тамақтану және жаттығу', d: 'Инна Синделееваның «Я Богиня» жобасы: тамақтану жоспары, жаттығу және команданың қолдауы, мерзімі үш айдан басталады. IFBB-дің бірнеше дүркін чемпионы, нутрициолог, позинг жаттықтырушысы.' },
  service: { name: 'Проект «Я Богиня»', serviceType: 'Программа питания и тренировок для женщин', description: 'Индивидуальный план питания, программа тренировок и поддержка команды. Участие от трёх месяцев.' },
};

exports.PAGES = {
  home: { ...goddess, path: '/', og: 'Инна Синделеева — VEROINNA' },
  // то же самое содержание, что и на главной, поэтому главным адресом для поисковиков указан veroinna.com
  goddess: { ...goddess, path: '/goddess/', canonical: '/', og: 'Проект «Я Богиня» Инны Синделеевой' },
  posing: {
    part: 'posing', path: '/posing/', name: 'Позирование', cover: '/assets/og-posing.jpg', coverAlt: 'Позирование с Инной Синделеевой',
    ru: { t: 'Позирование для бодибилдинга и фитнес-бикини — Инна Синделеева', d: 'Персональные и групповые занятия по позированию онлайн и офлайн: обязательные позы, дефиле, переходы, сценический образ по критериям IFBB. Методика VEROINNA POSING CODE.' },
    en: { t: 'Posing coach for bikini and bodybuilding — Inna Sindeleeva', d: 'Personal and group posing sessions online and in person: mandatory poses, stage walk, transitions and stage image based on IFBB criteria. The VEROINNA POSING CODE method.' },
    kk: { t: 'Бодибилдинг пен фитнес-бикиниге арналған позинг — Инна Синделеева', d: 'Позингтен жеке және топтық сабақтар, онлайн және офлайн: міндетті қалыптар, дефиле, ауысулар, IFBB критерийлеріне сай сахналық образ. VEROINNA POSING CODE әдістемесі.' },
    service: { name: 'Позирование (позинг) для соревнований', serviceType: 'Тренер по позированию', description: 'Персональные и групповые занятия, мастер-классы и обучение тренеров по методике VEROINNA POSING CODE, онлайн и офлайн.' },
  },
  prep: {
    part: 'prep', path: '/prep/', name: 'Подготовка к соревнованиям', cover: '/assets/og-prep.jpg', coverAlt: 'Подготовка к соревнованиям с Инной Синделеевой и Андреем Макаренко',
    ru: { t: 'Подготовка к соревнованиям по бодибилдингу и фитнесу — VEROINNA', d: 'Комплексная подготовка к сцене с Инной Синделеевой и Андреем Макаренко: питание, тренировки, позирование и сценический образ. 3, 6 или 12 месяцев, онлайн и офлайн.' },
    en: { t: 'Bodybuilding and fitness competition preparation — VEROINNA', d: 'Complete stage preparation with Inna Sindeleeva and Andrey Makarenko: nutrition, training, posing and stage image. 3, 6 or 12 months, online and in person.' },
    kk: { t: 'Бодибилдинг және фитнес жарыстарына дайындық — VEROINNA', d: 'Инна Синделеева және Андрей Макаренкомен сахнаға кешенді дайындық: тамақтану, жаттығу, позинг және сахналық образ. 3, 6 немесе 12 ай, онлайн және офлайн.' },
    service: { name: 'Подготовка к соревнованиям по бодибилдингу и фитнесу', serviceType: 'Подготовка спортсменов', description: 'Индивидуальное питание, тренировочный процесс, позирование и сценический образ в единой системе. Онлайн и офлайн.' },
  },
  training: {
    part: 'training', path: '/training/', name: 'Тренировка + питание', cover: '/assets/og-training.jpg', coverAlt: 'Тренировка и питание с Инной Синделеевой и Андреем Макаренко',
    ru: { t: 'Тренировки и питание онлайн — Инна Синделеева и Андрей Макаренко', d: 'Индивидуальный план питания и программа тренировок для снижения веса, набора мышц и поддержания формы. Персональное онлайн-сопровождение, можно с куратором.' },
    en: { t: 'Online training and nutrition — Inna Sindeleeva and Andrey Makarenko', d: 'An individual nutrition plan and training program for losing weight, building muscle and staying in shape. Personal online coaching, with a nutrition mentor if you wish.' },
    kk: { t: 'Онлайн жаттығу және тамақтану — Инна Синделеева мен Андрей Макаренко', d: 'Салмақ тастауға, бұлшықет жинауға және форманы сақтауға арналған жеке тамақтану жоспары мен жаттығу бағдарламасы. Онлайн жеке жетекшілік, қаласаңыз — куратормен.' },
    service: { name: 'Тренировка + питание: онлайн-сопровождение', serviceType: 'Онлайн-тренер и нутрициолог', description: 'Индивидуальный план питания, программа тренировок, разбор техники и корректировки по прогрессу.' },
  },
  menu: {
    part: 'menu', path: '/menu/', name: 'Книга рецептов', cover: '/assets/og-menu.jpg', coverAlt: 'Сборники рецептов Инны Синделеевой',
    ru: { t: 'Книга рецептов Инны Синделеевой: «Новогоднее меню» с КБЖУ в PDF', d: 'Сборники рецептов для правильного питания: «Новогоднее меню» — 50 пошаговых рецептов — и «Меню от Инны» — 234 страницы. Граммовки, КБЖУ, PDF для телефона.' },
    en: { t: 'Recipe books by Inna Sindeleeva: New Year Menu with macros, PDF', d: 'Healthy recipe collections: “New Year Menu” with 50 step-by-step recipes and “Inna\'s Menu” with 234 pages. Exact weights, calories and macros, PDF for your phone.' },
    kk: { t: 'Инна Синделееваның рецепттер кітабы: «Жаңажылдық мәзір», КБЖУ, PDF', d: 'Дұрыс тамақтануға арналған рецепттер: «Жаңажылдық мәзір» — қадам-қадаммен жазылған 50 рецепт және «Иннаның мәзірі» — 234 бет. Граммы мен КБЖУ көрсетілген, телефонға арналған PDF.' },
    book: [{ name: 'Новогоднее меню', description: '50 пошаговых рецептов с граммовками и КБЖУ на 100 г.' }, { name: 'Меню от Инны', numberOfPages: 234, image: 'https://veroinna.com/assets/menu-inna-cover.jpg' }],
  },
};
