/* ============================================================================
   «Анатомия и формы» — модульный 3D-симулятор для «Плечо силы 3D»
   Реальный 3D-скелет OpenSim (skeleton.bin) + костно-привязанные 3D-мышцы
   (каждая точка начала/прикрепления трансформируется той же 4×4 матрицей,
   что и соответствующая кость) + сглаженная органическая геометрия мышц
   (Catmull-Rom, конусные сухожилия, облегание ядер) + Френель-силуэт.
   Реестр зон: window.anatomyZones (модульный, легко добавлять новые зоны).
   ============================================================================ */
(function () {
  'use strict';

  const HOST = window.__pmFormsHost;
  if (!HOST) return;

  const {
    THREE, renderer, scene, camera, controls, stage, tagsEl,
    SKEL, MDEF, MREF, BODY, segMatrix,
  } = HOST;

  const D = Math.PI / 180;
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a || 1), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const sym = (v) => (clamp(v, 0, 100) - 50) / 50;
  const describeScale = (v, labels) =>
    v < 20 ? labels[0] : v < 40 ? labels[1] : v <= 60 ? labels[2] : v <= 80 ? labels[3] : labels[4];

  /* ================= 1. Модульный реестр зон (anatomyZones) ================= */

  function computeGluteStats(p) {
    const tW = sym(p.pelvisWidth);
    const tH = sym(p.pelvisHeight);
    const tSH = sym(p.sacrumHeight);
    const tSP = sym(p.sacrumProjection);
    const tL = sym(p.lumbarLordosis);
    const tA = sym(p.gluteAttachment);
    const tV = sym(p.gluteVolume);

    const waistW = 0.132 + tW * 0.005 - tL * 0.004;
    const crestW = 0.162 + tW * 0.036;
    const trochW = 0.168 + tW * 0.032 + tV * 0.015 + tA * 0.005;
    const outerHipW = Math.max(crestW + 0.008, trochW + 0.010);
    const whr = clamp((waistW / outerHipW) * 0.99, 0.64, 0.90);

    const gapCm = 9.5 + tH * 5.2;
    const dipScore = clamp((tH + 0.35) * 0.72 - tV * 0.18 - tA * 0.08, 0, 1);
    const shelfScore = clamp(0.46 + tSP * 0.30 + tL * 0.24 + tSH * 0.08 + tV * 0.14, 0, 1);
    const tiltDeg = Math.round(lerp(4, 28, p.lumbarLordosis / 100));

    const shapeLabel = whr < 0.72 ? 'Песочные часы' : whr < 0.79 ? 'Сбалансированный' : 'Квадрат / компакт';
    const dipLabel = dipScore >= 0.62 ? 'Выраженные' : dipScore >= 0.34 ? 'Умеренные' : 'Сглаженные';
    const shelfLabel = shelfScore >= 0.68 ? 'Выражена' : shelfScore >= 0.42 ? 'Средняя' : 'Плавная';

    return { tW, tH, tSH, tSP, tL, tA, tV, whr, gapCm, dipScore, shelfScore, tiltDeg, shapeLabel, dipLabel, shelfLabel };
  }

  function computeShoulderStats(p) {
    const tCL = sym(p.clavicleLength);
    const tCA = sym(p.clavicleAngle);
    const tRC = sym(p.ribcageWidth);
    const tDA = sym(p.deltAttachment);
    const tTR = sym(p.trapsHeight);
    const tDV = sym(p.deltVolume);

    const clavHalfW = 0.188 + tCL * 0.044;
    const deltBulge = 0.044 + tDV * 0.022 + (tDA < 0 ? -tDA * 0.007 : 0);
    const shoulderW = Math.max(clavHalfW + deltBulge, 0.155 + tRC * 0.036 + 0.055);
    const waistW = 0.138 + tRC * 0.034;
    const vRatio = clamp((shoulderW / (waistW + 0.024)) * 0.98, 1.18, 1.82);

    const slopeLabel = p.clavicleAngle < 34 ? 'Покатые' : p.clavicleAngle > 68 ? 'Приподнятые' : 'Ровные';
    const deltLabel = p.deltAttachment < 34 ? '«Шарик»' : p.deltAttachment > 68 ? 'Удлинённая' : 'Средняя';
    const neckLabel = p.trapsHeight < 34 ? 'Длинная шея' : p.trapsHeight > 68 ? 'Высокие трап.' : 'Средняя';

    return { tCL, tCA, tRC, tDA, tTR, tDV, clavHalfW, deltBulge, shoulderW, waistW, vRatio, slopeLabel, deltLabel, neckLabel };
  }

  const glutesZone = {
    id: 'glutes',
    title: 'Ягодицы и таз',
    shortTitle: 'Ягодицы и таз',
    subtitle: 'Таз, крестец, прогиб и прикрепления',
    description: 'Как ширина и высота таза, вынос крестца, наклон таза и место прикрепления меняют 3D-форму при равном объёме мышц.',
    cameraTargetY: 0.94,
    cameraDist: 1.54,
    splitPair: [
      { id: 'back', label: 'Вид сзади', dir: V(-1, 0.05, 0) },
      { id: 'side', label: 'Вид сбоку (профиль)', dir: V(0, 0.05, 1) },
    ],
    views: [
      { id: 'split', label: '2 ракурса' },
      { id: 'back', label: 'Сзади', dir: V(-1, 0.06, 0) },
      { id: 'side', label: 'Сбоку', dir: V(0, 0.06, 1) },
      { id: 'q34', label: '3/4', dir: V(-0.62, 0.14, 0.77) },
      { id: 'front', label: 'Спереди', dir: V(1, 0.06, 0) },
    ],
    defaultCompareView: 'side',
    highlightMuscles: {
      primary: /^glute_max/,
      secondary: /^(glute_med|tfl|hamstrings_)/,
    },
    lockedMuscleKeys: ['gluteVolume'],
    params: [
      {
        key: 'pelvisWidth', label: 'Ширина таза (подвздошные гребни)', minLabel: 'Узкий', maxLabel: 'Широкий',
        min: 0, max: 100, defaultValue: 50, kind: 'bone',
        hint: 'Меняет соотношение талии к тазу: «квадрат» ↔ «песочные часы»',
        describe: (v) => describeScale(v, ['узкий', 'чуть узкий', 'средний', 'широковатый', 'широкий']),
      },
      {
        key: 'pelvisHeight', label: 'Высота таза и положение вертела', minLabel: 'Компактный', maxLabel: 'Высокий длинный',
        min: 0, max: 100, defaultValue: 50, kind: 'bone',
        hint: 'Открывает или закрывает зазор гребень–вертел (боковые ямки / hip dips)',
        describe: (v) => describeScale(v, ['низкий', 'компактный', 'средний', 'высокий', 'очень высокий']),
      },
      {
        key: 'sacrumHeight', label: 'Высота крестца', minLabel: 'Низко', maxLabel: 'Высоко',
        min: 0, max: 100, defaultValue: 50, kind: 'bone',
        hint: 'Влияет на высоту верха ягодиц и визуальную длину ног',
        describe: (v) => describeScale(v, ['низко', 'ниже нормы', 'средне', 'высоковато', 'высоко']),
      },
      {
        key: 'sacrumProjection', label: 'Вынос крестца назад (проекция)', minLabel: 'Плоский', maxLabel: 'Отведён назад',
        min: 0, max: 100, defaultValue: 50, kind: 'bone',
        hint: 'Создаёт или убирает верхнюю «полку» ягодиц в профиль',
        describe: (v) => describeScale(v, ['плоский', 'слабый вынос', 'умеренный', 'выражен', 'сильный вынос']),
      },
      {
        key: 'lumbarLordosis', label: 'Поясничный прогиб / наклон таза', minLabel: 'Нейтральный', maxLabel: 'Передний наклон',
        min: 0, max: 100, defaultValue: 40, kind: 'posture',
        hint: 'Резко меняет выступ ягодиц в профиль без прибавки мышц',
        describe: (v) => `${Math.round(lerp(4, 28, v / 100))}° · ${describeScale(v, ['малый', 'спокойный', 'средний', 'заметный', 'сильный'])}`,
      },
      {
        key: 'gluteAttachment', label: 'Прикрепление ягодичных мышц', minLabel: 'Короткое / высокое', maxLabel: 'Длинное / низкое',
        min: 0, max: 100, defaultValue: 50, kind: 'attachment',
        hint: 'Смещает точку крепления на бедренной кости и высоту складки',
        describe: (v) => describeScale(v, ['высокое', 'выше нормы', 'среднее', 'низковатое', 'низкое']),
      },
      {
        key: 'gluteVolume', label: 'Объём ягодичных мышц', minLabel: 'Умеренный', maxLabel: 'Выраженный',
        min: 0, max: 100, defaultValue: 50, kind: 'muscle',
        hint: 'Крутится отдельно от скелета — фиксируется одинаковым в режиме «А vs Б»',
        describe: (v) => `${Math.round(v)}%`,
      },
    ],
    presets: [
      { id: 'neutral', name: 'Нейтральный', values: { pelvisWidth: 50, pelvisHeight: 50, sacrumHeight: 50, sacrumProjection: 50, lumbarLordosis: 40, gluteAttachment: 50, gluteVolume: 50 } },
      { id: 'shelf', name: 'Выраженная полка', values: { pelvisWidth: 76, pelvisHeight: 28, sacrumHeight: 74, sacrumProjection: 92, lumbarLordosis: 78, gluteAttachment: 36, gluteVolume: 50 } },
      { id: 'hipdips', name: 'Высокий таз (ямки)', values: { pelvisWidth: 58, pelvisHeight: 94, sacrumHeight: 60, sacrumProjection: 38, lumbarLordosis: 34, gluteAttachment: 30, gluteVolume: 50 } },
      { id: 'compact', name: 'Компактный квадрат', values: { pelvisWidth: 14, pelvisHeight: 26, sacrumHeight: 34, sacrumProjection: 14, lumbarLordosis: 18, gluteAttachment: 78, gluteVolume: 50 } },
      { id: 'hourglass', name: 'Песочные часы', values: { pelvisWidth: 92, pelvisHeight: 20, sacrumHeight: 58, sacrumProjection: 68, lumbarLordosis: 48, gluteAttachment: 62, gluteVolume: 50 } },
    ],
    defaultCompare: ['compact', 'shelf'],
    metrics: (p) => {
      const s = computeGluteStats(p);
      return [
        { label: 'Форма', value: s.shapeLabel },
        { label: 'Талия / таз', value: s.whr.toFixed(2), num: true },
        { label: 'Боковые ямки', value: s.dipLabel, tone: s.dipScore >= 0.62 ? 'warn' : 'good' },
        { label: 'Верхняя полка', value: s.shelfLabel, tone: s.shelfScore >= 0.68 ? 'good' : '' },
      ];
    },
    shortMetric: (p) => `Т/Б ${computeGluteStats(p).whr.toFixed(2)}`,
    explain: (p, cmp) => {
      const s = computeGluteStats(p);
      const bullets = [];
      if (cmp) {
        const cs = computeGluteStats(cmp);
        bullets.push(`Объём ягодичных одинаковый (${Math.round(p.gluteVolume)}%), но у А силуэт «${s.shapeLabel}» (Т/Б ${s.whr.toFixed(2)}), а у Б — «${cs.shapeLabel}» (Т/Б ${cs.whr.toFixed(2)}).`);
        if (Math.abs(p.pelvisHeight - cmp.pelvisHeight) >= 22) {
          bullets.push(`Высокий таз у ${p.pelvisHeight > cmp.pelvisHeight ? 'А' : 'Б'} разводит гребень и большой вертел — боковые ямки читаются чётче при тех же мышцах.`);
        }
        if (Math.abs(p.sacrumProjection - cmp.sacrumProjection) >= 20 || Math.abs(p.lumbarLordosis - cmp.lumbarLordosis) >= 20) {
          bullets.push(`Поверните камеру в профиль: верхнюю «полку» заметно усиливает ${s.shelfScore >= cs.shelfScore ? 'фигура А' : 'фигура Б'} за счёт выноса крестца и наклона таза (${s.tiltDeg}° vs ${cs.tiltDeg}°).`);
        }
        return {
          summary: 'При одном и том же объёме ягодичных внешний вид задают ширина и высота таза, вынос крестца, наклон таза и точка прикрепления на бедре.',
          visualChanges: bullets,
          boneFactors: [
            'Ширина подвздошных гребней и расстояние до большого вертела (боковые ямки).',
            'Высота и вынос крестца назад — природная «полка» и визуальная длина ног.',
            'Точка прикрепления ягодичной к бедренной кости.',
          ],
          muscleFocus: [
            'Верх ягодичной: ягодичный мост, тяги и отведения с наклоном корпуса — добавляют заполненность сверху.',
            'Средняя ягодичная: отведения бедра сглаживают переход над вертелом, но костную ямку полностью не убирают.',
            'Общая масса: глубокие приседания, выпады, румынская тяга. Специально выгибать поясницу ради «полки» не нужно.',
          ],
        };
      }
      if (p.pelvisWidth >= 68) bullets.push('Широкие подвздошные гребни разводят линию бёдер относительно талии — читается силуэт «песочные часы».');
      else if (p.pelvisWidth <= 32) bullets.push('Узкий таз собирает силуэт ближе к прямому «квадрату» — сзади и спереди бёдра компактнее.');
      if (p.pelvisHeight >= 66) bullets.push('Высокий таз увеличивает зазор между подвздошным гребнем и большим вертелом — на боковом контуре появляются ямки (hip dips).');
      else if (p.pelvisHeight <= 34) bullets.push('Компактный низкий таз сближает гребень и вертел, и внешний контур идёт плавной округлой дугой.');
      if (p.sacrumProjection >= 64 && p.lumbarLordosis >= 60) bullets.push(`Крестец отведён назад + прогиб ${s.tiltDeg}° создают сильную верхнюю «полку» в профиль даже при среднем объёме мышц.`);
      else if (p.sacrumProjection >= 66) bullets.push('Вынесенный назад крестец формирует чёткий верхний край ягодиц без избыточного прогиба в пояснице.');
      else if (p.lumbarLordosis >= 68) bullets.push(`Передний наклон таза (${s.tiltDeg}°) поворачивает крестец вверх и назад — ягодицы выступают сильнее без роста мышц.`);
      if (p.gluteAttachment <= 34) bullets.push('Короткое высокое прикрепление поднимает складку и визуально удлиняет ноги.');
      else if (p.gluteAttachment >= 68) bullets.push('Длинное низкое прикрепление уводит нижний край ягодичной ниже по бедру — форма более вытянутая.');
      if (!bullets.length) bullets.push('Сбалансированные костные пропорции: видимый объём и форма зависят в основном от реальной массы ягодичных.');

      return {
        summary: s.dipScore >= 0.62
          ? 'Боковые ямки здесь созданы расстоянием между гребнем таза и вертелом бедра — это костная геометрия, а не недоработка в зале.'
          : s.shelfScore >= 0.68
            ? 'Верхняя «полка» в профиль хорошо видна за счёт выноса крестца и угла наклона таза.'
            : 'Спокойный скелетный контур: главную разницу во внешнем виде здесь даст именно рост мышечной массы.',
        visualChanges: bullets,
        boneFactors: [
          'Ширина и высота подвздошных гребней — задают Т/Б и глубину ямок над вертелом.',
          'Вынос и высота крестца — влияют на «полку» в профиль и визуальную длину ног.',
          'Длина прикрепления к бедренной кости — не сдвигается упражнениями.',
        ],
        muscleFocus: [
          'Верх ягодичной: ягодичный мост, гиперэкстензия на ягодицы, отведения бедра назад-вбок.',
          'Средняя ягодичная: отведения ноги в тренажёре или кроссовере — слегка расширят верхний контур бёдер.',
          'Объём и низ ягодиц: глубокие приседания, болгарские выпады, румынская тяга с контролем нейтрального таза.',
        ],
      };
    },
  };

  const shouldersZone = {
    id: 'shoulders',
    title: 'Плечи и верх тела',
    shortTitle: 'Плечи и верх',
    subtitle: 'Ключицы, рёбра, дельты и трапеции',
    description: 'Как длина и угол ключиц, ширина грудной клетки, посадка трапеций и прикрепление дельт задают 3D V-силуэт.',
    cameraTargetY: 1.36,
    cameraDist: 1.38,
    splitPair: [
      { id: 'front', label: 'Вид спереди', dir: V(1, 0.04, 0) },
      { id: 'side', label: 'Вид сбоку (посадка)', dir: V(0, 0.04, 1) },
    ],
    views: [
      { id: 'split', label: '2 ракурса' },
      { id: 'front', label: 'Спереди', dir: V(1, 0.05, 0) },
      { id: 'side', label: 'Сбоку', dir: V(0, 0.05, 1) },
      { id: 'q34', label: '3/4', dir: V(0.72, 0.12, 0.68) },
      { id: 'back', label: 'Сзади', dir: V(-1, 0.05, 0) },
    ],
    defaultCompareView: 'front',
    highlightMuscles: {
      primary: /^deltoid_/,
      secondary: /^(trap_|lat_dorsi_|pec_major_)/,
    },
    lockedMuscleKeys: ['deltVolume'],
    params: [
      {
        key: 'clavicleLength', label: 'Длина ключиц (ширина плеч)', minLabel: 'Короткие', maxLabel: 'Длинные',
        min: 0, max: 100, defaultValue: 50, kind: 'bone',
        hint: 'Главный костный фактор ширины плечевого пояса и V-силуэта',
        describe: (v) => describeScale(v, ['короткие', 'компактные', 'средние', 'широкие', 'длинные']),
      },
      {
        key: 'clavicleAngle', label: 'Угол / форма ключиц', minLabel: 'Покатые вниз', maxLabel: 'Приподнятые',
        min: 0, max: 100, defaultValue: 50, kind: 'bone',
        hint: 'Покатые вниз ↔ горизонтальные ↔ приподнятые',
        describe: (v) => describeScale(v, ['покатые', 'чуть вниз', 'ровные', 'чуть вверх', 'приподнятые']),
      },
      {
        key: 'ribcageWidth', label: 'Форма грудной клетки (ширина и глубина)', minLabel: 'Узкая / плоская', maxLabel: 'Широкая / бочка',
        min: 0, max: 100, defaultValue: 50, kind: 'bone',
        hint: 'Широкая рёберная дуга и талия визуально «съедают» ширину плеч',
        describe: (v) => describeScale(v, ['узкая', 'стройная', 'средняя', 'широкая', 'бочкообразная']),
      },
      {
        key: 'deltAttachment', label: 'Прикрепление дельтовидных мышц', minLabel: 'Высокое («шарик»)', maxLabel: 'Низкое / длинное',
        min: 0, max: 100, defaultValue: 50, kind: 'attachment',
        hint: 'Меняет точку прикрепления дельты на плечевой кости',
        describe: (v) => describeScale(v, ['«шарик»', 'высокое', 'среднее', 'удлинённое', 'низкое']),
      },
      {
        key: 'trapsHeight', label: 'Посадка трапеций / длина шеи', minLabel: 'Низкие (дл. шея)', maxLabel: 'Высокие трапеции',
        min: 0, max: 100, defaultValue: 50, kind: 'posture',
        hint: 'Меняет визуальную длину шеи и покатость плеч',
        describe: (v) => describeScale(v, ['очень низкие', 'низкие', 'средние', 'высокие', 'очень высокие']),
      },
      {
        key: 'deltVolume', label: 'Объём дельтовидных мышц', minLabel: 'Умеренный', maxLabel: 'Выраженный',
        min: 0, max: 100, defaultValue: 50, kind: 'muscle',
        hint: 'Крутится отдельно от кости — фиксируется одинаковым в режиме «А vs Б»',
        describe: (v) => `${Math.round(v)}%`,
      },
    ],
    presets: [
      { id: 'neutral', name: 'Нейтральный', values: { clavicleLength: 50, clavicleAngle: 50, ribcageWidth: 50, deltAttachment: 50, trapsHeight: 50, deltVolume: 50 } },
      { id: 'vtaper', name: 'V-силуэт', values: { clavicleLength: 92, clavicleAngle: 68, ribcageWidth: 20, deltAttachment: 26, trapsHeight: 24, deltVolume: 50 } },
      { id: 'barrel', name: 'Широкий корпус', values: { clavicleLength: 26, clavicleAngle: 42, ribcageWidth: 92, deltAttachment: 74, trapsHeight: 62, deltVolume: 50 } },
      { id: 'sloped', name: 'Покатые плечи', values: { clavicleLength: 38, clavicleAngle: 10, ribcageWidth: 54, deltAttachment: 56, trapsHeight: 90, deltVolume: 50 } },
      { id: 'ball', name: 'Дельты-«шарики»', values: { clavicleLength: 68, clavicleAngle: 56, ribcageWidth: 38, deltAttachment: 10, trapsHeight: 34, deltVolume: 50 } },
    ],
    defaultCompare: ['barrel', 'vtaper'],
    metrics: (p) => {
      const s = computeShoulderStats(p);
      return [
        { label: 'V-индекс', value: s.vRatio.toFixed(2), num: true, tone: s.vRatio >= 1.56 ? 'good' : '' },
        { label: 'Ключицы', value: s.slopeLabel, tone: p.clavicleAngle < 34 ? 'warn' : '' },
        { label: 'Дельта', value: s.deltLabel },
        { label: 'Шея / трап.', value: s.neckLabel },
      ];
    },
    shortMetric: (p) => `V ${computeShoulderStats(p).vRatio.toFixed(2)}`,
    explain: (p, cmp) => {
      const s = computeShoulderStats(p);
      const bullets = [];
      if (cmp) {
        const cs = computeShoulderStats(cmp);
        bullets.push(`Объём дельт одинаковый (${Math.round(p.deltVolume)}%), но V-индекс у А — ${s.vRatio.toFixed(2)}, а у Б — ${cs.vRatio.toFixed(2)}.`);
        if (Math.abs(p.clavicleLength - cmp.clavicleLength) >= 20) {
          bullets.push(`Длинные ключицы у ${p.clavicleLength > cmp.clavicleLength ? 'А' : 'Б'} заметно расширяют плечевой пояс при той же мышечной массе.`);
        }
        if (Math.abs(p.ribcageWidth - cmp.ribcageWidth) >= 20) {
          bullets.push(`Широкая и глубокая грудная клетка у ${p.ribcageWidth > cmp.ribcageWidth ? 'А' : 'Б'} «съедает» контраст плеч к талии — это хорошо видно и спереди, и сбоку.`);
        }
        if (Math.abs(p.trapsHeight - cmp.trapsHeight) >= 20) {
          bullets.push(`Низкие трапеции у ${p.trapsHeight < cmp.trapsHeight ? 'А' : 'Б'} открывают шею и подчёркивают горизонтальную ширину плеч.`);
        }
        return {
          summary: 'При равном объёме дельт ощущение широких плеч создают длина и угол ключиц, габариты рёберной дуги и посадка трапеций.',
          visualChanges: bullets,
          boneFactors: [
            'Длина и наклон ключиц — расширить костный пояс тренировками нельзя.',
            'Ширина и глубина рёберной дуги задают базу талии и грудной клетки.',
            'Место прикрепления дельты по плечевой кости («шарик» vs длинная капля).',
          ],
          muscleFocus: [
            'Средняя дельта — главный инструмент, чтобы визуально расширить линию плеч.',
            'Широчайшие — создают размах верха над талией, особенно при широкой грудной клетке.',
            'Задняя дельта — выстраивает округлую посадку плеча в профиль.',
          ],
        };
      }
      if (p.clavicleLength >= 68) bullets.push('Длинные ключицы широко разносят плечевые суставы — V-силуэт читается даже при умеренной массе дельт.');
      else if (p.clavicleLength <= 32) bullets.push('Короткие ключицы делают плечевой пояс компактнее — ширину верха важно добирать средней дельтой и широчайшими.');
      if (p.clavicleAngle <= 32) bullets.push('Покатые вниз ключицы опускают акромион — плечи смотрятся мягче и чуть уже.');
      else if (p.clavicleAngle >= 68) bullets.push('Приподнятые ключицы разворачивают линию плеч вверх и делают верх собраннее.');
      if (p.ribcageWidth >= 66) bullets.push('Широкая бочкообразная грудная клетка увеличивает талию и глубину корпуса в профиль — визуально «съедает» ширину плеч.');
      else if (p.ribcageWidth <= 34) bullets.push('Узкая плоская грудная клетка резко усиливает V-контраст между плечами и талией.');
      if (p.deltAttachment <= 34) bullets.push('Короткое высокое прикрепление собирает дельту в выраженный «шарик» у верха плеча.');
      else if (p.deltAttachment >= 68) bullets.push('Длинное низкое прикрепление вытягивает дельту по плечевой кости — переход в руку плавнее.');
      if (p.trapsHeight >= 68) bullets.push('Высокие трапеции укорачивают шею и визуально скругляют плечи вверх, скрадывая ширину.');
      else if (p.trapsHeight <= 32) bullets.push('Низкие трапеции открывают длинную шею — горизонтальная линия ключиц читается чище.');
      if (!bullets.length) bullets.push('Ровные пропорции верха: рельеф и ширину здесь честно строят средняя и задняя дельта плюс спина.');

      return {
        summary: s.vRatio >= 1.56
          ? 'Скелет уже даёт сильный V-контраст: умеренный рост дельт и спины сразу даст яркий визуальный эффект.'
          : p.ribcageWidth >= 66 || p.clavicleLength <= 36
            ? 'Корпус здесь плотнее относительно ключиц, поэтому ставку лучше делать на среднюю дельту и широчайшие, не раздувая верх трапеций.'
            : 'Сбалансированная геометрия плеч: чёткость линии верха дают средняя дельта, задняя дельта и ширина спины.',
        visualChanges: bullets,
        boneFactors: [
          'Длина и наклон ключиц — заданы скелетом и не удлиняются.',
          'Ширина и глубина грудной клетки определяют толщину корпуса и талии.',
          'Точка прикрепления дельты на плечевой кости («шарик» или капля).',
        ],
        muscleFocus: [
          'Средняя дельта: отведения в стороны с гантелями или в кроссовере — прямо добавляют ширину.',
          'Широчайшие: вертикальные и горизонтальные тяги — усиливают V-переход к талии.',
          'Задняя дельта: обратные разведения и тяга к лицу — держат ровную посадку плеча сбоку.',
        ],
      };
    },
  };

  const anatomyZones = [glutesZone, shouldersZone];
  window.anatomyZones = anatomyZones;

  function neutralParams(zone) {
    const out = {};
    for (const p of zone.params) out[p.key] = p.defaultValue;
    return out;
  }

  function presetParams(zone, id) {
    const pr = zone.presets.find((x) => x.id === id);
    return Object.assign(neutralParams(zone), pr ? pr.values : {});
  }

  function matchesPreset(zone, params, id) {
    const pr = zone.presets.find((x) => x.id === id);
    if (!pr) return false;
    return zone.params.every((p) => {
      if (zone.lockedMuscleKeys.includes(p.key)) return true;
      return Math.abs((params[p.key] ?? p.defaultValue) - (pr.values[p.key] ?? p.defaultValue)) <= 1;
    });
  }

  /* ================= 2. 3D-материалы (органичные бархатистые мышцы + Френель-силуэт) ================= */

  function makeShellMaterial(hex, alphaCenter, alphaRim) {
    const mat = new THREE.MeshStandardMaterial({
      color: hex,
      roughness: 0.64,
      metalness: 0.0,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const u = {
      uAlphaCenter: { value: alphaCenter },
      uAlphaRim: { value: alphaRim },
    };
    mat.userData.fres = u;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.fragmentShader =
        'uniform float uAlphaCenter;\nuniform float uAlphaRim;\n' +
        sh.fragmentShader.replace(
          '#include <dithering_fragment>',
          `float ndv = clamp(abs(dot(normalize(vViewPosition), normalize(normal))), 0.0, 1.0);
           float fres = pow(1.0 - ndv, 1.55);
           gl_FragColor.a *= mix(uAlphaCenter, uAlphaRim, fres);
           #include <dithering_fragment>`,
        );
    };
    return mat;
  }

  // Organic anatomical ecorché muscle shader: velvety fibers, soft warm fascia, subtle subsurface wrap lighting
  function makeFormsMuscleMaterial(opacity) {
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.0,
      transparent: opacity < 0.99,
      opacity,
      depthWrite: opacity >= 0.99,
    });
    const u = {
      uMus: { value: new THREE.Color(0x944844) },   // context muscles (calm anatomical rose-mahogany)
      uTend: { value: new THREE.Color(0xdad0c5) },  // warm ivory-pearl tendon/fascia (no harsh grey)
      uHot: { value: new THREE.Color(0xcf4338) },   // target zone highlight (rich crimson, natural not neon)
      uSub: { value: new THREE.Color(0x6e2420) },   // soft warm subsurface shadow fill
    };
    mat.userData.u = u;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader =
        'attribute float act;\nattribute float tend;\nattribute vec2 muv;\nvarying float vAct;\nvarying float vTend;\nvarying vec2 vMU;\n' +
        sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvAct=act;vTend=tend;vMU=muv;');
      sh.fragmentShader =
        'uniform vec3 uMus;\nuniform vec3 uTend;\nuniform vec3 uHot;\nuniform vec3 uSub;\nvarying float vAct;\nvarying float vTend;\nvarying vec2 vMU;\n' +
        sh.fragmentShader
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
             float f1 = sin(vMU.x * 6.2832 * 14.0 + sin(vMU.y * 15.0) * 0.65);
             float f2 = sin(vMU.x * 6.2832 * 29.0 + vMU.y * 5.0);
             float fib = 0.945 + 0.038 * f1 + 0.017 * f2;
             vec3 mus = mix(uMus, uHot, smoothstep(0.0, 1.0, vAct)) * fib;
             diffuseColor.rgb *= mix(mus, uTend, vTend * 0.82);`,
          )
          .replace(
            '#include <emissivemap_fragment>',
            `#include <emissivemap_fragment>
             float ndvM = clamp(abs(dot(normalize(vViewPosition), normalize(normal))), 0.0, 1.0);
             float wrapFill = 0.14 + 0.12 * (1.0 - ndvM);
             totalEmissiveRadiance += mix(uSub, uHot, vAct * 0.55) * wrapFill * (1.0 - vTend * 0.7);`,
          );
    };
    return mat;
  }

  const FMAT = {
    bone: new THREE.MeshStandardMaterial({ color: 0xf0e6d0, roughness: 0.46, metalness: 0.02, side: THREE.DoubleSide }),
    shellSkin: makeShellMaterial(0xc8a48c, 0.14, 0.58),
    shellXray: makeShellMaterial(0x7ca2c4, 0.04, 0.42),
    muscSolid: makeFormsMuscleMaterial(1.0),
    muscGhost: makeFormsMuscleMaterial(0.20),
    pin: new THREE.MeshBasicMaterial({ color: 0xe63d2f, depthTest: false }),
    pinRing: new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }),
    datum: new THREE.LineBasicMaterial({ color: 0x808a90, transparent: true, opacity: 0.30 }),
    datumAccent: new THREE.LineBasicMaterial({ color: 0xd94336, transparent: true, opacity: 0.40 }),
  };

  // Curated clean superficial anatomical ecorché layer:
  // Flagship broad/sculpted muscles (glute_max, glute_med, deltoid, trapezius, pec_major, lat_dorsi)
  // are built as seamless continuous 3D anatomical sheets (SCULPT_SPECS) welded directly to boneMat.*;
  // limb & deep/core muscles use smoothed OpenSim paths welded to the same boneMat.*.
  const KEEP_MUSCLE = /^(tfl$|hamstrings_|quads_(rectus|vastus_lat|vastus_med)|adductor_(longus|magnus_isch|gracilis)|sartorius$|calf_gastroc|calf_soleus|shin_tibialis_anterior|es_iliocostalis_lumborum|es_longissimus_thoracis$|rectus_abdominis|ext_oblique_|teres_major|infraspinatus|biceps_|triceps_(long|lateral)|brachialis|brachioradialis)/;
  const FORMS_MDEF = MDEF.filter((m) => KEEP_MUSCLE.test(m.id));

  // Seamless sculpted 3D anatomical sheet specs (closed rounded manifold, NU fibers × NV length)
  const SCULPT_SPECS = [
    { id: 'glute_max', nu: 22, nv: 22, fibers: 5.5, primaryZone: 'glutes', secondaryZone: null },
    { id: 'glute_med', nu: 16, nv: 16, fibers: 3.8, primaryZone: null, secondaryZone: 'glutes' },
    { id: 'deltoid', nu: 24, nv: 20, fibers: 5.2, primaryZone: 'shoulders', secondaryZone: null },
    { id: 'trapezius', nu: 22, nv: 18, fibers: 5.0, primaryZone: null, secondaryZone: 'shoulders' },
    { id: 'pec_major', nu: 20, nv: 18, fibers: 4.5, primaryZone: null, secondaryZone: 'shoulders' },
    { id: 'lat_dorsi', nu: 22, nv: 20, fibers: 5.2, primaryZone: null, secondaryZone: 'shoulders' },
  ];

  // Higher-resolution silky-smooth muscle mesh density for limb/core muscles
  const MNR = 18;
  const MNL = 28;
  const COS_RING = Array.from({ length: MNR + 1 }, (_, i) => Math.cos((i / MNR) * Math.PI * 2));
  const SIN_RING = Array.from({ length: MNR + 1 }, (_, i) => Math.sin((i / MNR) * Math.PI * 2));

  // Anatomical layer ordering so overlapping superficial muscles never clip into deeper ones
  const FLAYER = {
    tfl: 0.6, sartorius: 0.9, quads_rectus_femoris: 0.7,
    quads_vastus_lateralis: 0.2, quads_vastus_medialis: 0.2,
    hamstrings_biceps_long: 0.5, hamstrings_semitendinosus: 0.5, hamstrings_semimembranosus: -0.2, hamstrings_biceps_short: -0.4,
    rectus_abdominis: 0.2, ext_oblique_anterior: 0.25, ext_oblique_lateral: 0.2,
    es_iliocostalis_lumborum: -0.3, es_longissimus_thoracis: -0.3,
    infraspinatus: -0.3, teres_major: -0.1,
    biceps_long: -0.4, biceps_short: -0.4, triceps_long: -0.45, triceps_lateral: 0.35, brachialis: -0.5, brachioradialis: 0.5,
  };

  // Visual smoothing overrides for limb & core muscles (sleek abdominal wall & erectors, tucked upper-arm origins!)
  const FVIS = {
    biceps_long: { w: [0.020, 0.032, 0.016], th: 0.022, belly: [0.22, 0.84], apo: 0 },
    biceps_short: { w: [0.020, 0.030, 0.016], th: 0.020, belly: [0.24, 0.84], apo: 0 },
    triceps_long: {
      w: [0.022, 0.036, 0.020], th: 0.024, belly: [0.20, 0.80], apo: 0,
      cleanPath: [['trunk', 0.94, -0.022, 0.168], ['ua', 0.16, -0.022, -0.008], ['ua', 0.56, -0.026, -0.010], ['fa', 0.02, -0.022, -0.004]],
    },
    tfl: {
      w: [0.044, 0.048, 0.024], th: 0.018, belly: [0.05, 0.68], apo: 0.15,
      cleanPath: [['hipj', 0.24, 0.044, 0.044], ['thigh', 0.08, 0.024, 0.058], ['thigh', 0.34, 0.010, 0.052]],
    },
    rectus_abdominis: {
      w: [0.044, 0.050, 0.042], th: 0.011, belly: [0.06, 0.92], apo: 0,
      cleanPath: [['spine', 0.68, 0.066, 0.026], ['spine', 0.44, 0.072, 0.028], ['spine', 0.22, 0.066, 0.026], ['hipj', -0.02, 0.024, -0.062]],
    },
    ext_oblique_anterior: {
      w: [0.062, 0.066, 0.046], th: 0.010, belly: [0.08, 0.88], apo: 0.15,
      cleanPath: [['spine', 0.58, 0.042, 0.108], ['spine', 0.40, 0.052, 0.098], ['spine', 0.22, 0.052, 0.074], ['hipj', 0.16, 0.048, 0.012]],
    },
    ext_oblique_lateral: {
      w: [0.054, 0.058, 0.044], th: 0.010, belly: [0.08, 0.88], apo: 0.15,
      cleanPath: [['spine', 0.54, -0.008, 0.122], ['spine', 0.38, -0.002, 0.114], ['spine', 0.24, 0.004, 0.102], ['hipj', 0.24, 0.010, 0.048]],
    },
    es_iliocostalis_lumborum: { w: [0.036, 0.038, 0.030], th: 0.016, belly: [0.08, 0.90], apo: 0 },
    es_longissimus_thoracis: { w: [0.034, 0.036, 0.028], th: 0.015, belly: [0.08, 0.90], apo: 0 },
  };

  /**
   * Builds closed manifold BufferGeometry for a sculpted anatomical muscle sheet:
   * - Ring around cross-section has nRing = nu * 2 segments:
   *   0..nu = outer surface (u: 0 -> 1), nu..2*nu = inner surface (u: 1 -> 0)
   *   giving seamless rounded anatomical edges and guaranteed outward normals on both L & R!
   */
  function createSculptSheetGeo(spec, side) {
    const nRing = spec.nu * 2;
    const nv = spec.nv;
    const nVerts = (nv + 1) * (nRing + 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nVerts * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nVerts * 3), 3));
    g.setAttribute('act', new THREE.BufferAttribute(new Float32Array(nVerts), 1));
    g.setAttribute('tend', new THREE.BufferAttribute(new Float32Array(nVerts), 1));

    const uv = new Float32Array(nVerts * 2);
    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      for (let i = 0; i <= nRing; i++) {
        const theta = (i / nRing) * Math.PI * 2;
        const u = 0.5 - 0.5 * Math.cos(theta);
        const idx = j * (nRing + 1) + i;
        uv[idx * 2] = u * spec.fibers;
        uv[idx * 2 + 1] = v;
      }
    }
    g.setAttribute('muv', new THREE.BufferAttribute(uv, 2));

    const flip = side === 'R';
    const indices = [];
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nRing; i++) {
        const a = j * (nRing + 1) + i;
        const b = a + 1;
        const c = a + (nRing + 1);
        const d = c + 1;
        if (!flip) indices.push(a, b, c, b, d, c);
        else indices.push(a, c, b, b, c, d);
      }
    }
    g.setIndex(indices);
    return g;
  }

  /* ================= 3. Процедурная гладкая 3D-оболочка силуэта ================= */

  function createLoftGeometry(rings, segs) {
    const nv = rings * (segs + 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
    const idx = [];
    for (let r = 0; r < rings - 1; r++) {
      for (let i = 0; i < segs; i++) {
        const a = r * (segs + 1) + i;
        const b = a + (segs + 1);
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    g.setIndex(idx);
    return g;
  }

  /* ================= 4. 3D-риг человека (матрично-привязанные кости + мышцы + силуэт) ================= */

  const PIN_GEO = new THREE.SphereGeometry(0.009, 14, 10);
  const RING_GEO = new THREE.SphereGeometry(0.013, 14, 10);
  const HEAD_FALLBACK_GEO = new THREE.SphereGeometry(1, 24, 18);

  class FormsRig {
    constructor(name) {
      this.name = name;
      this.root = new THREE.Group();
      this.skelGroup = new THREE.Group();
      this.muscGroup = new THREE.Group();
      this.shellGroup = new THREE.Group();
      this.pinGroup = new THREE.Group();
      this.datumGroup = new THREE.Group();
      this.root.add(this.datumGroup, this.skelGroup, this.muscGroup, this.shellGroup, this.pinGroup);

      this.skelMeshes = [];
      this.spineOrig = null;
      this.spineMesh = null;
      this.muscMeshes = { L: [], R: [] };
      this.sculptMeshes = { L: {}, R: {} };
      this.pins = [];
      this.callouts = [];
      this.headMesh = null;

      this._buildMuscles();
      this._buildSculptSheets();
      this._buildShell();
      this._buildPins();
      this._buildDatums();
      this.syncSkeleton();
      this.syncHead();
    }

    _buildMuscles() {
      for (const s of ['L', 'R']) {
        for (const m of FORMS_MDEF) {
          const g = new THREE.BufferGeometry();
          const nv = (MNR + 1) * (MNL + 1);
          g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
          g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
          g.setAttribute('act', new THREE.BufferAttribute(new Float32Array(nv), 1));
          g.setAttribute('tend', new THREE.BufferAttribute(new Float32Array(nv), 1));
          const uv = new Float32Array(nv * 2);
          const vis = FVIS[m.id];
          const wSpec = (vis && vis.w) || m.w;
          const wRef = (Array.isArray(wSpec) ? Math.max(...wSpec) : wSpec) / 0.05;
          for (let j = 0; j <= MNL; j++) {
            for (let i = 0; i <= MNR; i++) {
              const v = j * (MNR + 1) + i;
              uv[v * 2] = (i / MNR) * wRef;
              uv[v * 2 + 1] = j / MNL;
            }
          }
          g.setAttribute('muv', new THREE.BufferAttribute(uv, 2));
          const idx = [];
          for (let j = 0; j < MNL; j++) {
            for (let i = 0; i < MNR; i++) {
              const a = j * (MNR + 1) + i;
              const b = a + MNR + 1;
              idx.push(a, a + 1, b, b, a + 1, b + 1);
            }
          }
          g.setIndex(idx);
          const mesh = new THREE.Mesh(g, FMAT.muscSolid);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.frustumCulled = false;
          mesh.userData.m = m;
          this.muscGroup.add(mesh);
          this.muscMeshes[s].push(mesh);
        }
      }
    }

    _buildSculptSheets() {
      for (const s of ['L', 'R']) {
        for (const spec of SCULPT_SPECS) {
          const g = createSculptSheetGeo(spec, s);
          const mesh = new THREE.Mesh(g, FMAT.muscSolid);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.frustumCulled = false;
          mesh.userData.spec = spec;
          this.muscGroup.add(mesh);
          this.sculptMeshes[s][spec.id] = mesh;
        }
      }
    }

    _buildShell() {
      this.torsoRings = 60;
      this.torsoSegs = 52;
      this.torsoGeo = createLoftGeometry(this.torsoRings, this.torsoSegs);
      this.torsoMesh = new THREE.Mesh(this.torsoGeo, FMAT.shellSkin);
      this.torsoMesh.renderOrder = 3;
      this.shellGroup.add(this.torsoMesh);

      this.legRings = 28;
      this.legSegs = 24;
      this.legMeshes = {};
      for (const s of ['L', 'R']) {
        const g = createLoftGeometry(this.legRings, this.legSegs);
        const m = new THREE.Mesh(g, FMAT.shellSkin);
        m.renderOrder = 3;
        this.shellGroup.add(m);
        this.legMeshes[s] = m;
      }

      this.armRings = 28;
      this.armSegs = 24;
      this.armMeshes = {};
      for (const s of ['L', 'R']) {
        const g = createLoftGeometry(this.armRings, this.armSegs);
        const m = new THREE.Mesh(g, FMAT.shellSkin);
        m.renderOrder = 3;
        this.shellGroup.add(m);
        this.armMeshes[s] = m;
      }

      this.headFallback = new THREE.Mesh(HEAD_FALLBACK_GEO, FMAT.shellSkin);
      this.headFallback.scale.set(0.095, 0.115, 0.082);
      this.headFallback.renderOrder = 3;
      this.shellGroup.add(this.headFallback);
    }

    _buildPins() {
      for (let i = 0; i < 12; i++) {
        const g = new THREE.Group();
        const ring = new THREE.Mesh(RING_GEO, FMAT.pinRing);
        const dot = new THREE.Mesh(PIN_GEO, FMAT.pin);
        ring.renderOrder = 14;
        dot.renderOrder = 15;
        g.add(ring, dot);
        g.visible = false;
        this.pinGroup.add(g);
        this.pins.push(g);
      }
    }

    _buildDatums() {
      this.datumLines = [];
      for (let i = 0; i < 4; i++) {
        const pts = [];
        const R = 0.30;
        for (let k = 0; k <= 48; k++) {
          const a = (k / 48) * Math.PI * 2;
          pts.push(V(Math.cos(a) * R, 0, Math.sin(a) * R));
        }
        const g = new THREE.BufferGeometry().setFromPoints(pts);
        const line = new THREE.Line(g, FMAT.datum);
        line.visible = false;
        this.datumGroup.add(line);
        this.datumLines.push(line);
      }
    }

    syncSkeleton() {
      if (this.skelMeshes.length || !SKEL.meshes.length) return;
      for (const src of SKEL.meshes) {
        const { p, s } = src.userData;
        let geo = src.geometry;
        if (p.name === 'spine') {
          geo = src.geometry.clone();
          this.spineOrig = new Float32Array(geo.attributes.position.array);
        }
        const m = new THREE.Mesh(geo, FMAT.bone);
        m.matrixAutoUpdate = false;
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false;
        m.userData = { p, s };
        this.skelGroup.add(m);
        this.skelMeshes.push(m);
        if (p.name === 'spine') this.spineMesh = m;
      }
    }

    syncHead() {
      if (this.headMesh || !BODY.scan) return;
      const m = new THREE.Mesh(BODY.scan.geometry, FMAT.shellSkin);
      m.renderOrder = 3;
      this.shellGroup.add(m);
      this.headMesh = m;
      this.headFallback.visible = false;
    }

    setLayer(layer) {
      const xray = layer === 'xray';
      const shMat = xray ? FMAT.shellXray : FMAT.shellSkin;
      this.torsoMesh.material = shMat;
      this.headFallback.material = shMat;
      if (this.headMesh) this.headMesh.material = shMat;
      for (const s of ['L', 'R']) {
        this.legMeshes[s].material = shMat;
        this.armMeshes[s].material = shMat;
        for (const m of this.muscMeshes[s]) {
          m.material = xray ? FMAT.muscGhost : FMAT.muscSolid;
          m.castShadow = !xray;
        }
        for (const id in this.sculptMeshes[s]) {
          const sm = this.sculptMeshes[s][id];
          sm.material = xray ? FMAT.muscGhost : FMAT.muscSolid;
          sm.castShadow = !xray;
        }
      }
      this.skelGroup.visible = true;
      this.pinGroup.visible = xray;
    }

    update(zoneId, params) {
      this.syncSkeleton();
      this.syncHead();

      const isGlutes = zoneId === 'glutes';
      const gp = isGlutes ? params : neutralParams(glutesZone);
      const sp = !isGlutes ? params : neutralParams(shouldersZone);

      const g = computeGluteStats(gp);
      const sh = computeShoulderStats(sp);

      // 1. Standing anatomical dimensions (meters, +X front, +Y up, +Z left)
      const ah = 0.08;
      const shankL = 0.43;
      const thighL = 0.435;
      const hipY = ah + shankL + thighL; // 0.945 m
      const trunkL = MREF.trunk; // 0.5184 m — exact match to OpenSim trunk scale = 1.0!
      const shY0 = hipY + trunkL; // 1.4634 m
      const headY = shY0 + 0.212;
      const uaL = MREF.ua; // 0.3348 m
      const faL = MREF.fa; // 0.342 m

      // Pelvis width & height
      const hipHalfW0 = 0.090;
      const hipHalfW = hipHalfW0 * (1 + g.tW * 0.24);
      const pelvisZScale = (hipHalfW / hipHalfW0) * (1 + g.tW * 0.08);
      const pelvisVertScale = 1 + g.tH * 0.28;

      // Anatomically accurate Anterior Pelvic Tilt (lumbarLordosis):
      // Neutral standing tilt = 12°. Pivoting pelvis+sacrum around upper-anterior lumbosacral level (x=+0.02, y=hipY+0.145)
      // means increasing anterior tilt (+tiltDelta) tips iliac crests forward (+X) while swinging sacrum, ischium & gluteal
      // shelf cleanly BACKWARD (-X) and UPWARD (+Y), with the femur head following the rotated acetabulum!
      const tiltDeg = lerp(4, 28, gp.lumbarLordosis / 100);
      const tiltDelta = (tiltDeg - 12) * D;
      const tiltRad = tiltDeg * D;
      const aptPivot = V(0.022, hipY + 0.145, 0);
      const qApt = new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -tiltDelta);
      const mApt = new THREE.Matrix4().makeTranslation(aptPivot.x, aptPivot.y, 0)
        .multiply(new THREE.Matrix4().makeRotationFromQuaternion(qApt))
        .multiply(new THREE.Matrix4().makeTranslation(-aptPivot.x, -aptPivot.y, 0));
      const hipAcetab = V(0, hipY, 0).applyMatrix4(mApt);

      // Sacrum height (pure vertical world shift so raising sacrum NEVER pushes it forward!), posterior projection & pitch
      const sacrumUp = g.tSH * 0.036 + g.tH * 0.020;
      const sacrumBack = g.tSP * 0.034;
      const sacrumPitch = g.tSP * 13 * D;

      // Ribcage width & depth (anchored posteriorly near spine y = -0.058)
      const ribZScale = 1 + sh.tRC * 0.24;
      const ribXScale = 1 + sh.tRC * 0.25;
      const ribOuterZ = 0.132 * ribZScale;
      const upperRibOuterZ = 0.086 * ribZScale; // real upper ribs 1-3 half-width at clavicle height!

      // ---- WELDED SHOULDER GIRDLE KINEMATIC CHAIN ----
      // Sternoclavicular joint moves forward strictly with the manubrium of the scaled ribcage.
      // Clavicle width (clavicleLength) and slope (clavicleAngle) are cleanly decoupled:
      //  - clavicleLength controls full horizontal width (0% short 0.111m <-> 50% 0.153m <-> 100% wide 0.195m)
      //    with ZERO dead zone and NEVER drops shoulders downward!
      //  - ribcageWidth expands ribs independently without stretching neutral clavicles.
      const scPivot = V(0.525, 0.015, 0.014);
      const dyStern = (ribXScale - 1) * (scPivot.y - (-0.058));
      const dyBackRib = (ribXScale - 1) * (-0.099 - (-0.058));
      const clavTipLocal0 = V(0.542, -0.008, 0.153);
      const clavDz0 = clavTipLocal0.z - scPivot.z; // 0.139 m
      const clavScale = 1 + sh.tCL * 0.30; // 0.70 .. 1.30
      const clavRad = lerp(-13, 13, sp.clavicleAngle / 100) * D;

      // Only clamp against the REAL upper ribcage (not the wide lower ribs!) so short clavicles work cleanly
      const minAcromZ = upperRibOuterZ + 0.018; // 0.104m at neutral ribs (< 0.111m -> zero dead zone!)
      const targetZ = Math.max(minAcromZ, scPivot.z + clavDz0 * clavScale);
      const targetDz = targetZ - scPivot.z;
      const targetLift = clavDz0 * Math.sin(clavRad); // pure vertical slope set ONLY by clavicleAngle!
      const effRad = Math.atan2(targetLift, targetDz);
      const effScale = Math.hypot(targetLift, targetDz) / clavDz0;
      // Gentle yaw around local X so sternal end rides manubrium while acromion glides smoothly over expanded back ribs
      const clavYaw = Math.asin(clamp((dyStern - dyBackRib * 0.65) / Math.max(0.08, targetDz), -0.22, 0.22));

      const mClavLocal = new THREE.Matrix4()
        .makeTranslation(scPivot.x, scPivot.y + dyStern, scPivot.z)
        .multiply(new THREE.Matrix4().makeRotationX(clavYaw))
        .multiply(new THREE.Matrix4().makeRotationY(effRad))
        .multiply(new THREE.Matrix4().makeScale(1, 1, effScale))
        .multiply(new THREE.Matrix4().makeTranslation(-scPivot.x, -scPivot.y, -scPivot.z));

      const acromLocal = clavTipLocal0.clone().applyMatrix4(mClavLocal);
      const dxAcrom = acromLocal.x - clavTipLocal0.x;
      const dyAcrom = acromLocal.y - clavTipLocal0.y;
      const dzAcrom = acromLocal.z - clavTipLocal0.z;

      // Scapula translates by the EXACT SAME 3D acromioclavicular displacement -> 100% fused!
      const mScapLocal = new THREE.Matrix4().makeTranslation(dxAcrom, dyAcrom, dzAcrom);

      // Glenohumeral joint (humeral head center) computed DIRECTLY through scapula's exact transform!
      const glenoidLocal0 = V(0.514, -0.008, 0.184);
      const glenoidLocal = glenoidLocal0.clone().applyMatrix4(mScapLocal);
      const shX = glenoidLocal.y;
      const shY = hipY + glenoidLocal.x;
      const shHalfW = glenoidLocal.z;

      // 2. Standing joint pose P derived strictly from the exact kinematic chain!
      const armOut = Math.max(0.018, (ribOuterZ + 0.036) - shHalfW);
      const P = {
        hipMid: V(0, hipY, 0),
        shMid: V(0, shY0, 0),
        head: V(0.010, headY, 0),
      };
      for (const [s, k] of [['L', 1], ['R', -1]]) {
        const footZ = Math.max(0.082, hipHalfW * 0.96);
        P['ankle' + s] = V(0, ah, footZ * k);
        P['knee' + s] = V(0.008 + hipAcetab.x * 0.35, ah + shankL, hipHalfW * 0.98 * k);
        // Femur head sits strictly inside the anterior-tilted acetabulum!
        P['hip' + s] = V(hipAcetab.x, hipAcetab.y, hipHalfW * k);
        P['heel' + s] = V(-0.055, 0, footZ * k);
        P['toe' + s] = V(0.185, 0, footZ * k);
        P['sh' + s] = V(shX, shY, shHalfW * k);
        P['el' + s] = V(shX - 0.006, shY - uaL, (shHalfW + armOut) * k);
        P['ha' + s] = V(shX + 0.024, shY - uaL - faL, (shHalfW + armOut + 0.014) * k);
      }

      const pose = { P, u: V(0, 1, 0), front: V(1, 0, 0) };
      const fr = {
        L: this._makeFrames(pose, 'L', hipHalfW, shHalfW, trunkL, thighL, shankL, uaL, faL),
        R: this._makeFrames(pose, 'R', hipHalfW, shHalfW, trunkL, thighL, shankL, uaL, faL),
      };

      // 3. Build EXACT authoritative 4×4 Bone Matrices ONCE (shared by BOTH 3D skeleton meshes AND 3D muscles AND X-ray pins!)
      const SKREF = {
        trunk: MREF.trunk, spine: MREF.trunk, pelvis: MREF.trunk, hipj: MREF.trunk,
        thigh: MREF.thigh, shank: MREF.shank, foot: MREF.foot, ua: MREF.ua, fa: MREF.fa,
      };
      const mTmpA = new THREE.Matrix4();
      const mTmpB = new THREE.Matrix4();
      const boneMat = {
        pelvis: {}, clavicle: {}, scapula: {}, femur: {}, tibia: {}, humerus: {}, ulna: {}, foot: {},
        sacrum: new THREE.Matrix4(),
        spine: new THREE.Matrix4(),
        ribs: new THREE.Matrix4(),
      };

      // Spine base matrix (midline, s='L')
      segMatrix({ ...fr.L.spine, sa: 1, sl: 1 }, MREF.trunk, boneMat.spine, 0);

      // Sacrum matrix: tilted by mApt first, then shifted purely vertically (+Y) & posteriorly (-X) so sacrumHeight NEVER flattens glutes!
      segMatrix({ ...fr.L.pelvis, sa: 1, sl: 1 + g.tW * 0.16, L: MREF.trunk }, MREF.trunk, boneMat.sacrum, 0);
      mTmpB.makeTranslation(0.15, -0.05, 0)
        .multiply(new THREE.Matrix4().makeRotationZ(-sacrumPitch))
        .multiply(new THREE.Matrix4().makeTranslation(-0.15, 0.05, 0));
      boneMat.sacrum.multiply(mTmpB).premultiply(mApt);
      boneMat.sacrum.premultiply(mTmpA.makeTranslation(-sacrumBack, sacrumUp, 0));

      // Lumbar spine smooth deformation function WELDED directly to S1 on boneMat.sacrum!
      const s1TopW = V(0.155, -0.050, 0).applyMatrix4(boneMat.sacrum);
      const l5BaseW = V(0.155, -0.050, 0).applyMatrix4(boneMat.spine);
      const s1ShiftX = s1TopW.x - l5BaseW.x;
      const lordArch = lerp(-0.008, 0.048, gp.lumbarLordosis / 100);
      const spineDeltaY = (ox) => {
        if (ox >= 0.40) return 0;
        const u = clamp((ox - 0.142) / (0.39 - 0.142), 0, 1);
        return lordArch * Math.sin(u * Math.PI) + s1ShiftX * (1 - u) * (1 - u);
      };

      // Ribs matrix (midline, anchored at posterior spine y = -0.058)
      segMatrix({ ...fr.L.spine, sa: 1, sl: 1 }, MREF.trunk, boneMat.ribs, 0);
      mTmpA.makeTranslation(0, -0.058, 0)
        .multiply(mTmpB.makeScale(1, ribXScale, ribZScale))
        .multiply(new THREE.Matrix4().makeTranslation(0, 0.058, 0));
      boneMat.ribs.multiply(mTmpA);

      for (const s of ['L', 'R']) {
        const F = fr[s];

        // Pelvis wing: scaled around neutral acetabulum (0, hipY, hipHalfW*k), pubic symphysis locked at Z=0, rotated by mApt!
        const mp = new THREE.Matrix4();
        const hipNeutralF = { ...F.hipj, O: V(0, hipY, hipHalfW * (s === 'L' ? 1 : -1)), sa: 1, sl: 1, L: MREF.trunk };
        segMatrix(hipNeutralF, MREF.trunk, mp, 0);
        const symKeep = 0.088 * pelvisZScale - hipHalfW;
        mTmpA.makeTranslation(0, 0, symKeep).multiply(mTmpB.makeScale(pelvisVertScale, 1 + g.tW * 0.06, pelvisZScale));
        mp.multiply(mTmpA).premultiply(mApt);
        boneMat.pelvis[s] = mp;

        // Clavicle
        const mc = new THREE.Matrix4();
        segMatrix({ ...F.trunk, sa: 1, sl: 1 }, MREF.trunk, mc, 0);
        mc.multiply(mClavLocal);
        boneMat.clavicle[s] = mc;

        // Scapula
        const msc = new THREE.Matrix4();
        segMatrix({ ...F.trunk, sa: 1, sl: 1 }, MREF.trunk, msc, 0);
        msc.multiply(mScapLocal);
        boneMat.scapula[s] = msc;

        // Femur (slight trochanteric flare with pelvis height & width)
        const mf = new THREE.Matrix4();
        segMatrix({ ...F.thigh, sl: F.thigh.sl * (1 + g.tH * 0.12 + g.tW * 0.05) }, MREF.thigh, mf, 0);
        boneMat.femur[s] = mf;

        // Tibia, Humerus, Ulna, Foot
        boneMat.tibia[s] = segMatrix(F.shank, MREF.shank, new THREE.Matrix4(), 0);
        boneMat.humerus[s] = segMatrix(F.ua, MREF.ua, new THREE.Matrix4(), 0);
        boneMat.ulna[s] = segMatrix(F.fa, MREF.fa, new THREE.Matrix4(), 0);
        boneMat.foot[s] = segMatrix(F.foot, MREF.foot, new THREE.Matrix4(), ah);
      }

      // 4. Deform real OpenSim spine mesh with exact spineDeltaY
      if (this.spineMesh && this.spineOrig) {
        const posArr = this.spineMesh.geometry.attributes.position.array;
        const orig = this.spineOrig;
        for (let i = 0; i < orig.length; i += 3) {
          posArr[i] = orig[i];
          posArr[i + 1] = orig[i + 1] + spineDeltaY(orig[i]);
          posArr[i + 2] = orig[i + 2];
        }
        this.spineMesh.geometry.attributes.position.needsUpdate = true;
        this.spineMesh.geometry.computeVertexNormals();
      }

      // 5. Apply exact bone matrices to every OpenSim 3D skeleton mesh
      for (const m of this.skelMeshes) {
        const { p, s } = m.userData;
        const F = fr[s];
        if (p.seg === 'patella') {
          const th = F.thigh;
          const fm = p.femur;
          const spSpl = SKEL.spl;
          segMatrix(th, MREF.thigh, m.matrix, 0);
          mTmpA.set(
            fm.ax[0] * fm.k_ax, fm.ax[1] * fm.k_ax, fm.ax[2] * fm.k_ax, 0,
            fm.ant[0] * fm.k_tr, fm.ant[1] * fm.k_tr, fm.ant[2] * fm.k_tr, 0,
            fm.lat[0] * fm.k_tr, fm.lat[1] * fm.k_tr, fm.lat[2] * fm.k_tr, 0,
            0, 0, 0, 1,
          );
          const tx = spSpl ? spSpl.translation1[1][0] : 0.052;
          const ty = spSpl ? spSpl.translation2[1][0] : -0.011;
          mTmpB.makeRotationZ(0).setPosition(fm.p0[0] + tx, fm.p0[1] + ty, fm.p0[2]);
          m.matrix.multiply(mTmpA).multiply(mTmpB);
        } else if (p.name === 'pelvis') m.matrix.copy(boneMat.pelvis[s]);
        else if (p.name === 'sacrum') m.matrix.copy(boneMat.sacrum);
        else if (p.name === 'spine') m.matrix.copy(boneMat.spine);
        else if (p.name === 'ribs') m.matrix.copy(boneMat.ribs);
        else if (p.name === 'clavicle') m.matrix.copy(boneMat.clavicle[s]);
        else if (p.name === 'scapula') m.matrix.copy(boneMat.scapula[s]);
        else if (p.name === 'femur') m.matrix.copy(boneMat.femur[s]);
        else if (p.name === 'humerus') m.matrix.copy(boneMat.humerus[s]);
        else if (p.seg === 'shank') m.matrix.copy(boneMat.tibia[s]);
        else if (p.seg === 'fa') m.matrix.copy(boneMat.ulna[s]);
        else if (p.seg === 'foot') m.matrix.copy(boneMat.foot[s]);
        else segMatrix(F[p.seg], SKREF[p.seg], m.matrix, p.ankle ? ah : 0);
        m.matrixWorldNeedsUpdate = true;
      }

      // 6. Update BONE-LOCKED 3D Muscles (limb/core + seamless sculpted anatomical sheets!)
      const mCtx = {
        g, sh, qApt, hipY, hipAcetab, hipHalfW, shHalfW, shX, shY, shY0,
        ribXScale, ribZScale, pelvisVertScale, pelvisZScale, dyStern, gp, sp,
      };
      this._update3DMuscles(zoneId, pose, boneMat, spineDeltaY, SKREF, mCtx);
      const gluteBounds = this._updateSculptedMuscles(zoneId, pose, boneMat, spineDeltaY, mCtx);

      // 7. Update sculpted Fresnel outer body silhouette shell (synced to exact real 3D bones & glutes!)
      this._updateShell({
        g, sh, hipY, shX, shY, shY0, headY, hipHalfW, shHalfW, thighL, shankL, ah, uaL, faL,
        tiltRad, ribXScale, ribZScale, pelvisVertScale, sacrumUp, sacrumBack, dxAcrom, P, gp, sp,
        boneMat, gluteBounds,
      });

      // 8. Update 3D attachment landmark pins computed strictly from boneMat!
      this._updatePinsAndCallouts(zoneId, boneMat, spineDeltaY, { g, sh, hipY, shY0 });

      // 9. Horizontal datum rings
      const datumHeights = isGlutes
        ? [hipY + 0.18, hipY + 0.11, hipY, hipY - 0.09]
        : [shY0 + 0.03, shY0 - 0.17, hipY + 0.22, hipY + 0.10];
      for (let i = 0; i < this.datumLines.length; i++) {
        this.datumLines[i].visible = true;
        this.datumLines[i].position.y = datumHeights[i];
        this.datumLines[i].material = i === 1 ? FMAT.datumAccent : FMAT.datum;
      }
    }

    _makeFrames(pose, s, hipHalfW, shHalfW, trunkL, thighL, shankL, uaL, faL) {
      const P = pose.P;
      const u = pose.u;
      const f = pose.front;
      const k = s === 'L' ? 1 : -1;
      const Z = V(0, 0, 1);
      const mk = (O, ax, ant, L, ref, tr, sl) => {
        const a = ant.clone().addScaledVector(ax, -ant.dot(ax));
        if (a.lengthSq() < 1e-8) a.copy(f).addScaledVector(ax, -f.dot(ax));
        a.normalize();
        const lat = a.clone().cross(ax).normalize().multiplyScalar(tr ? k : -k);
        return { O, ax, ant: a, lat, L, sa: L / ref, sl: sl == null ? L / ref : sl, tr };
      };
      const fr = {};
      fr.trunk = mk(P.hipMid, u.clone(), f.clone(), trunkL, MREF.trunk, true, 1);
      fr.pelvis = mk(P.hipMid, u.clone(), f.clone(), trunkL, MREF.trunk, true, 1);
      fr.spine = mk(P.hipMid, u.clone(), f.clone(), trunkL, MREF.trunk, true, 1);
      fr.hipj = mk(P['hip' + s], u.clone(), f.clone(), MREF.trunk, MREF.trunk, true, 1);
      const leg = (a, b, ref) => {
        const d = P[b + s].clone().sub(P[a + s]);
        const L = d.length();
        d.divideScalar(L);
        return mk(P[a + s], d, Z.clone().cross(d), L, ref, false);
      };
      fr.thigh = leg('hip', 'knee', MREF.thigh);
      fr.shank = leg('knee', 'ankle', MREF.shank);
      {
        const t = fr.thigh;
        const sh = fr.shank;
        fr.patella = mk(P['knee' + s], t.ax.clone().add(sh.ax).normalize(), t.ant.clone().add(sh.ant), t.L, MREF.thigh, false);
      }
      {
        const heel = P['heel' + s];
        const toe = P['toe' + s];
        const d = toe.clone().sub(heel);
        const L = d.length();
        d.divideScalar(L);
        fr.foot = mk(heel, d, P['ankle' + s].clone().sub(heel), L, MREF.foot, false);
      }
      const shP = P['sh' + s];
      const el = P['el' + s];
      const ha = P['ha' + s];
      const du = el.clone().sub(shP);
      const Lu = du.length();
      du.divideScalar(Lu);
      const df = ha.clone().sub(el);
      const Lf = df.length();
      df.divideScalar(Lf);
      fr.ua = mk(shP, du, f.clone(), Lu, MREF.ua, false);
      fr.fa = mk(el, df, f.clone(), Lf, MREF.fa, false);
      return fr;
    }

    /**
     * Evaluates a muscle control point [seg, t, a, l] through the EXACT SAME 4×4 bone matrix
     * used to place the corresponding OpenSim 3D bone mesh — guaranteeing zero attachment drift!
     */
    _evalBonePoint(m, pt, ptIdx, side, boneMat, spineDeltaY, SKREF) {
      const [seg, t, a, l] = pt;
      const kSide = side === 'L' ? 1 : -1;
      const id = m.id;
      const xLoc = t * (SKREF[seg] || MREF.trunk);

      if (seg === 'hipj') {
        // Gluteus maximus medial origins anchor directly onto the sacrum bone; lateral origins onto the ilium wing!
        const pPelvis = V(xLoc, a, l).applyMatrix4(boneMat.pelvis[side]);
        if (/^glute_max/.test(id) && ptIdx === 0) {
          // hipj local l = -0.090 corresponds to midline z = 0 on sacrum
          const sacW = smoothstep(0.005, -0.045, l);
          if (sacW > 0.001) {
            const pSacrum = V(xLoc, a, (0.090 + l) * kSide).applyMatrix4(boneMat.sacrum);
            return pPelvis.lerp(pSacrum, sacW);
          }
        }
        return pPelvis;
      }

      if (seg === 'pelvis') {
        // Medial spinal/sacral points use sacrum; lateral iliac crest points use pelvis wing!
        const hipjL = l - 0.090;
        if (Math.abs(l) < 0.045 && a < 0) {
          return V(xLoc, a, l * kSide).applyMatrix4(boneMat.sacrum);
        }
        return V(xLoc, a, hipjL).applyMatrix4(boneMat.pelvis[side]);
      }

      if (seg === 'trunk') {
        // Clavicular attachments follow boneMat.clavicle[side] exactly!
        const onClavicle =
          (id === 'deltoid_anterior' && ptIdx <= 1) ||
          (id === 'pec_major_clavicular' && ptIdx <= 1) ||
          (id === 'trap_clavicular' && ptIdx === 1);
        if (onClavicle) {
          return V(xLoc, a, l).applyMatrix4(boneMat.clavicle[side]);
        }
        // Scapular / acromial attachments follow boneMat.scapula[side] exactly!
        return V(xLoc, a, l).applyMatrix4(boneMat.scapula[side]);
      }

      if (seg === 'spine') {
        // Midline spinal points (traps, erectors, medial lats) follow deformed spine mesh!
        const isRibPoint =
          /^pec_major_(sternal|abdominal)/.test(id) ||
          /^ext_oblique/.test(id) ||
          id === 'rectus_abdominis' ||
          (/^lat_dorsi/.test(id) && l > 0.045);
        if (isRibPoint) {
          const pRib = V(xLoc, a, l * kSide).applyMatrix4(boneMat.ribs);
          if (xLoc < 0.36) {
            const lumW = 1 - smoothstep(0.18, 0.36, xLoc);
            pRib.x += spineDeltaY(xLoc) * lumW * 0.7;
          }
          return pRib;
        }
        return V(xLoc, a + spineDeltaY(xLoc), l * kSide).applyMatrix4(boneMat.spine);
      }

      if (seg === 'thigh') return V(xLoc, a, l).applyMatrix4(boneMat.femur[side]);
      if (seg === 'ua') return V(xLoc, a, l).applyMatrix4(boneMat.humerus[side]);
      if (seg === 'shank') return V(xLoc, a, l).applyMatrix4(boneMat.tibia[side]);
      if (seg === 'fa') return V(xLoc, a, l).applyMatrix4(boneMat.ulna[side]);
      if (seg === 'foot') return V(xLoc, a, l).applyMatrix4(boneMat.foot[side]);
      return V(xLoc, a, l * kSide).applyMatrix4(boneMat.spine);
    }

    _makeCores(s, P, ctx) {
      const c = [];
      const hipC = V(ctx.hipAcetab ? ctx.hipAcetab.x : 0, (ctx.hipAcetab ? ctx.hipAcetab.y : ctx.hipY) + 0.015, 0);
      c.push({
        e: true, p: hipC, q: ctx.qApt, qi: ctx.qApt.clone().invert(),
        r: V(0.092, 0.105 * ctx.pelvisVertScale, 0.138 * ctx.pelvisZScale),
        tag: ['trunk', 'pelvis', 'spine', 'hipj'],
      });
      const idQ = new THREE.Quaternion();
      const waistC = V(0.014 + Math.max(0, ctx.g.tL * 0.025), ctx.hipY + 0.17, 0);
      c.push({
        e: true, p: waistC, q: idQ, qi: idQ,
        r: V(0.086 * (0.72 + 0.28 * ctx.ribXScale), 0.145, 0.114 * (0.62 + 0.38 * ctx.ribZScale)),
        tag: ['trunk', 'pelvis', 'spine', 'hipj'],
      });
      const ribC = V(0.008 + ctx.dyStern * 0.45, ctx.hipY + 0.355, 0);
      c.push({
        e: true, p: ribC, q: idQ, qi: idQ,
        r: V(0.098 * ctx.ribXScale, 0.172, 0.136 * ctx.ribZScale),
        tag: ['trunk', 'pelvis', 'spine', 'hipj'],
      });

      const cap = (a, b, r0, r1, tag) => c.push({ e: false, a: P[a], b: P[b], r0, r1, tag });
      cap('hip' + s, 'knee' + s, 0.048, 0.032, ['thigh', 'patella']);
      cap('knee' + s, 'ankle' + s, 0.030, 0.020, ['shank', 'foot', 'patella']);
      cap('sh' + s, 'el' + s, 0.030, 0.022, ['ua']);
      cap('el' + s, 'ha' + s, 0.022, 0.015, ['fa']);
      // Smooth spherical humeral head core matched to real bone head radius
      cap('sh' + s, 'sh' + s, 0.032, 0.032, ['ua', 'trunk']);
      cap('knee' + s, 'knee' + s, 0.042, 0.042, ['thigh', 'shank', 'patella']);
      return c;
    }

    _update3DMuscles(zoneId, pose, boneMat, spineDeltaY, SKREF, ctx) {
      const zone = zoneId === 'glutes' ? glutesZone : shouldersZone;

      for (const s of ['L', 'R']) {
        const cores = this._makeCores(s, pose.P, ctx);

        FORMS_MDEF.forEach((m, idx) => {
          const mesh = this.muscMeshes[s][idx];
          const vis = FVIS[m.id];
          const basePath = (vis && vis.cleanPath) ? vis.cleanPath : m.path;
          const sgSet = new Set(basePath.map((pt) => pt[0]));
          if (sgSet.has('thigh')) sgSet.add('trunk');
          // Keep upper-arm muscles (biceps/triceps/brachialis) colliding ONLY with arm/shoulder cores, never ribcage!
          const isArmM = /^(biceps_|triceps_|brachialis|brachioradialis)/.test(m.id);
          const mCores = isArmM
            ? cores.filter((c) => !c.e && c.tag.some((t) => t === 'ua' || t === 'fa'))
            : cores.filter((c) => c.tag.some((t) => sgSet.has(t)));

          // Evaluate EVERY control point through the EXACT bone 4×4 matrix!
          const pts = basePath.map((pt, pi) => this._evalBonePoint(m, pt, pi, s, boneMat, spineDeltaY, SKREF));

          const baseW = (vis && vis.w) || m.w;
          const baseTh = (vis && vis.th) || m.th;
          const baseBelly = (vis && vis.belly) || m.belly;
          const baseApo = vis && vis.apo !== undefined ? vis.apo : (m.apo || 0);

          const styledM = {
            ...m,
            w: Array.isArray(baseW) ? baseW.slice() : baseW,
            th: baseTh,
            belly: baseBelly,
            apo: baseApo,
          };

          const isPrimary = zone.highlightMuscles.primary.test(m.id);
          const isSecondary = zone.highlightMuscles.secondary.test(m.id);
          const act = isPrimary ? 0.92 : isSecondary ? 0.42 : 0.04;

          this._drawMuscleOrganic(mesh, pts, styledM, act, mCores);
        });
      }
    }

    /**
     * Fills a closed manifold SculptedSheet mesh from a smooth 2D centerline surface C[ui][vj].
     * Guarantees:
     *  - v=0 and v=1 stay 100% locked onto exact bone origins/insertions
     *  - Seamless rounded organic margins along u=0 and u=1 (zero flat paper edges)
     *  - Consistent outward-facing normals on both Left and Right mirrored sides
     */
    _fillSculptSheet(mesh, spec, side, grid, thickFn, tendFn, actVal, outGuideFn, cores) {
      const nu = spec.nu;
      const nv = spec.nv;
      const nRing = nu * 2;

      // Optional gentle core push for interior stations ONLY (never moves bony origins/insertions!)
      if (cores && cores.length) {
        const hit = { d: 0, s: V(0, 0, 0), n: V(0, 0, 0), f: V(0, 0, 0), k: null };
        for (let ui = 0; ui <= nu; ui++) {
          for (let j = 1; j < nv; j++) {
            const v = j / nv;
            const w = smoothstep(0.0, 0.16, v) * smoothstep(1.0, 0.84, v);
            HOST.coreHit(grid[ui][j], cores, hit);
            if (hit.d < 0.003) {
              const target = hit.s.clone().addScaledVector(hit.n, 0.003);
              grid[ui][j].lerp(target, w);
            }
          }
        }
      }

      // 1 light Laplacian smoothing pass over interior surface nodes for silky clay-like continuity
      const tmp = Array.from({ length: nu + 1 }, (_, ui) =>
        Array.from({ length: nv + 1 }, (__, j) => grid[ui][j].clone()),
      );
      for (let ui = 1; ui < nu; ui++) {
        for (let j = 1; j < nv; j++) {
          tmp[ui][j]
            .copy(grid[ui][j]).multiplyScalar(0.56)
            .addScaledVector(grid[ui - 1][j], 0.11)
            .addScaledVector(grid[ui + 1][j], 0.11)
            .addScaledVector(grid[ui][j - 1], 0.11)
            .addScaledVector(grid[ui][j + 1], 0.11);
        }
      }
      for (let ui = 1; ui < nu; ui++) {
        for (let j = 1; j < nv; j++) grid[ui][j].copy(tmp[ui][j]);
      }

      // Check sheet orientation once at center against outward guide so outer face ALWAYS faces outward!
      const cU = Math.floor(nu / 2);
      const cV = Math.floor(nv / 2);
      const tuC = grid[Math.min(nu, cU + 1)][cV].clone().sub(grid[Math.max(0, cU - 1)][cV]);
      const tvC = grid[cU][Math.min(nv, cV + 1)].clone().sub(grid[cU][Math.max(0, cV - 1)]);
      const nCheck = side === 'L' ? tuC.clone().cross(tvC) : tvC.clone().cross(tuC);
      const revU = nCheck.dot(outGuideFn(grid[cU][cV])) < 0;
      if (revU) {
        grid.reverse();
      }

      // Compute smooth outward normals at every grid point (u, v)
      const normals = Array.from({ length: nu + 1 }, () => new Array(nv + 1));
      const tu = V(0, 0, 0);
      const tv = V(0, 0, 0);
      for (let ui = 0; ui <= nu; ui++) {
        const u0 = Math.max(0, ui - 1);
        const u1 = Math.min(nu, ui + 1);
        for (let j = 0; j <= nv; j++) {
          const v0 = Math.max(0, j - 1);
          const v1 = Math.min(nv, j + 1);
          tu.copy(grid[u1][j]).sub(grid[u0][j]);
          tv.copy(grid[ui][v1]).sub(grid[ui][v0]);
          const n = side === 'L' ? tu.clone().cross(tv) : tv.clone().cross(tu);
          if (n.lengthSq() < 1e-10) n.copy(outGuideFn(grid[ui][j]));
          n.normalize();
          normals[ui][j] = n;
        }
      }

      // Write closed manifold vertices (rounded cross-section around u perimeter)
      const g = mesh.geometry;
      const pos = g.attributes.position.array;
      const actArr = g.attributes.act.array;
      const tendArr = g.attributes.tend.array;
      const p = V(0, 0, 0);
      const n = V(0, 0, 0);

      for (let j = 0; j <= nv; j++) {
        const v = j / nv;
        for (let i = 0; i <= nRing; i++) {
          const theta = (i / nRing) * Math.PI * 2;
          const uFrac = 0.5 - 0.5 * Math.cos(theta);
          const uPos = uFrac * nu;
          const uA = Math.min(nu, Math.floor(uPos));
          const uB = Math.min(nu, uA + 1);
          const uf = uPos - uA;
          p.copy(grid[uA][j]).lerp(grid[uB][j], uf);
          n.copy(normals[uA][j]).lerp(normals[uB][j], uf).normalize();

          const origU = revU ? 1 - uFrac : uFrac;
          const th = thickFn(origU, v);
          const sTh = Math.sin(theta);
          // Smooth rounded bevel at u=0 and u=1 margins, thick fleshy belly on outer side, snug tuck inside
          const off = sTh >= 0
            ? th * Math.pow(sTh, 0.58)
            : -th * 0.24 * Math.pow(-sTh, 0.58);

          const idx = j * (nRing + 1) + i;
          pos[idx * 3] = p.x + n.x * off;
          pos[idx * 3 + 1] = p.y + n.y * off;
          pos[idx * 3 + 2] = p.z + n.z * off;
          actArr[idx] = actVal;
          tendArr[idx] = tendFn(origU, v);
        }
      }

      g.attributes.position.needsUpdate = true;
      g.attributes.act.needsUpdate = true;
      g.attributes.tend.needsUpdate = true;
      g.computeVertexNormals();
    }

    /**
     * Generates all 6 flagship sculpted 3D anatomical muscles directly from boneMat.*:
     * glute_max, glute_med, deltoid, trapezius, pec_major, lat_dorsi.
     * Every origin & insertion row sits strictly on the real 3D OpenSim bone surface!
     */
    _updateSculptedMuscles(zoneId, pose, boneMat, spineDeltaY, ctx) {
      const { g, sh, hipY, hipHalfW, gp, sp } = ctx;
      const gVol = lerp(0.56, 1.56, gp.gluteVolume / 100);
      const dVol = lerp(0.58, 1.54, sp.deltVolume / 100);
      const dBall = sh.tDA < 0 ? 1 + (-sh.tDA) * 0.24 : 1;
      const trVol = lerp(0.62, 1.48, sp.trapsHeight / 100);

      let gluteMinX = 0;
      let glutePeakY = hipY;
      let gluteTopY = hipY + 0.12;
      let gluteBotY = hipY - 0.10;

      const sampleCurve = (pts, nv) => new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5).getPoints(nv);

      for (const s of ['L', 'R']) {
        const kSide = s === 'L' ? 1 : -1;
        const mPel = boneMat.pelvis[s];
        const mSac = boneMat.sacrum;
        const mFem = boneMat.femur[s];
        const mClav = boneMat.clavicle[s];
        const mScap = boneMat.scapula[s];
        const mHum = boneMat.humerus[s];
        const mRibs = boneMat.ribs;
        const mSp = boneMat.spine;
        const cores = this._makeCores(s, pose.P, ctx);
        const hipCores = cores.filter((c) => c.tag.some((t) => t === 'pelvis' || t === 'hipj' || t === 'thigh'));
        const shCores = cores.filter((c) => c.tag.some((t) => t === 'ua' || t === 'trunk'));
        const ribCores = cores.filter((c) => c.tag.some((t) => t === 'spine' || t === 'trunk'));

        const actOf = (spec) =>
          spec.primaryZone === zoneId ? 0.92 : spec.secondaryZone === zoneId ? 0.42 : 0.04;

        // ---- 1. UNIFIED SCULPTED GLUTEUS MAXIMUS ----
        {
          const spec = SCULPT_SPECS[0];
          const insShift = g.tA * 0.055; // high vs low femoral insertion in meters
          const gluteDomeBack = lerp(0.024, 0.070, gp.gluteVolume / 100);
          const gluteDomeLat = lerp(0.010, 0.030, gp.gluteVolume / 100);
          const grid = [];

          for (let ui = 0; ui <= spec.nu; ui++) {
            const u = ui / spec.nu; // 0 = upper iliac crest -> 0.5 = mid sacrum -> 1 = lower sacrotuberous/fold

            // Origin welded continuously across posterior iliac crest (boneMat.pelvis) -> dorsal sacrum & sacrotuberous line (boneMat.sacrum)
            const tPel = clamp(u / 0.30, 0, 1);
            const pOrigPel = V(
              lerp(0.162, 0.134, tPel),
              lerp(-0.044, -0.078, tPel),
              lerp(0.020, -0.036, tPel),
            ).applyMatrix4(mPel);
            const tSac = clamp((u - 0.14) / 0.86, 0, 1);
            const pOrigSac = V(
              lerp(0.156, 0.016, tSac),
              lerp(-0.090, -0.110, tSac),
              lerp(0.038, 0.010, tSac) * kSide,
            ).applyMatrix4(mSac);
            const sacBlend = smoothstep(0.12, 0.32, u);
            const p0 = pOrigPel.clone().lerp(pOrigSac, sacBlend);
            // Smoothly follow sacrumHeight on upper-posterior iliac transition so high sacrum visibly lifts upper glute shelf!
            if (u < 0.32) {
              p0.y += g.tSH * 0.018 * (1 - u / 0.32);
            }

            // Insertion welded strictly along IT band over trochanter -> gluteal tuberosity on boneMat.femur
            const insX = clamp(lerp(0.022, 0.172, Math.pow(u, 0.90)) + insShift * (0.45 + 0.55 * u), 0.014, 0.250);
            const insY = lerp(-0.010, -0.024, u);
            const insZ = lerp(0.058, 0.034, u);
            const p1 = V(insX, insY, insZ).applyMatrix4(mFem);

            // Sculpted organic buttock dome: full lower-medial cushion closing the gluteal fold cleanly over ischium!
            const uBell = Math.sin(Math.pow(u, 0.82) * Math.PI);
            const lowerFill = smoothstep(0.50, 0.95, u);
            const shelfLift = (1 - u) * Math.max(0, g.tSP * 0.016 + g.tL * 0.014);
            const sacVertShift = g.tSH * 0.024 * (1 - u * 0.65);
            const m1 = p0.clone().lerp(p1, 0.34);
            m1.x -= gluteDomeBack * (0.58 + 0.54 * uBell + 0.12 * lowerFill) + shelfLift;
            m1.y += (0.012 * (1 - u) - 0.026 * lowerFill) * gVol + sacVertShift;
            m1.z += kSide * (0.014 + gluteDomeLat * 0.65 * uBell - 0.016 * lowerFill);

            const m2 = p0.clone().lerp(p1, 0.68);
            m2.x -= gluteDomeBack * (0.46 + 0.50 * uBell);
            m2.y += -(0.008 * u + 0.014 * lowerFill) * gVol + sacVertShift * 0.55;
            m2.z += kSide * (0.018 + gluteDomeLat * (0.58 + 0.44 * uBell));

            const curvePts = sampleCurve([p0, m1, m2, p1], spec.nv);
            grid.push(curvePts);

            if (s === 'L') {
              for (const q of curvePts) {
                if (q.x < gluteMinX) {
                  gluteMinX = q.x;
                  glutePeakY = q.y;
                }
                if (q.y > gluteTopY) gluteTopY = q.y;
                if (q.y < gluteBotY) gluteBotY = q.y;
              }
            }
          }

          const baseTh = lerp(0.020, 0.046, gp.gluteVolume / 100);
          this._fillSculptSheet(
            this.sculptMeshes[s].glute_max,
            spec,
            s,
            grid,
            (u, v) => {
              const vProf = Math.pow(Math.sin(Math.PI * clamp(v, 0, 1)), 0.76) * (1.14 - 0.28 * v);
              const uProf = 0.44 + 0.56 * Math.sin(Math.PI * u);
              return baseTh * vProf * uProf;
            },
            (u, v) => Math.max(1 - smoothstep(0.0, 0.10, v), smoothstep(0.84, 1.0, v)) * 0.72,
            actOf(spec),
            () => V(-0.82, 0.06, 0.56 * kSide).normalize(),
            hipCores,
          );
          if (s === 'L') gluteMinX -= baseTh * 0.92;
        }

        // ---- 2. UNIFIED SCULPTED GLUTEUS MEDIUS ----
        {
          const spec = SCULPT_SPECS[1];
          const grid = [];
          const gmVol = lerp(0.78, 1.34, gp.gluteVolume / 100);

          for (let ui = 0; ui <= spec.nu; ui++) {
            const u = ui / spec.nu; // 0 = anterior iliac crest -> 0.5 = lateral crest -> 1 = posterior ilium
            const ox = u < 0.5 ? lerp(0.136, 0.173, u * 2) : lerp(0.173, 0.154, (u - 0.5) * 2);
            const oy = lerp(0.040, -0.056, u);
            const oz = u < 0.5 ? lerp(0.044, 0.052, u * 2) : lerp(0.052, 0.010, (u - 0.5) * 2);
            const p0 = V(ox, oy, oz).applyMatrix4(mPel);

            const p1 = V(
              lerp(0.016, 0.012, u),
              lerp(0.008, -0.022, u),
              lerp(0.054, 0.052, u) + 0.006 * Math.sin(Math.PI * u),
            ).applyMatrix4(mFem);

            const mid = p0.clone().lerp(p1, 0.48);
            const uRound = Math.sin(Math.PI * u);
            mid.z += kSide * (0.014 + 0.014 * gmVol * uRound);
            mid.x += lerp(0.008, -0.018, u);

            grid.push(sampleCurve([p0, mid, p1], spec.nv));
          }

          const baseTh = 0.022 * gmVol;
          this._fillSculptSheet(
            this.sculptMeshes[s].glute_med,
            spec,
            s,
            grid,
            (u, v) => baseTh * Math.pow(Math.sin(Math.PI * v), 0.78) * (0.48 + 0.52 * Math.sin(Math.PI * u)),
            (u, v) => Math.max(1 - smoothstep(0.0, 0.09, v), smoothstep(0.82, 1.0, v)) * 0.70,
            actOf(spec),
            () => V(-0.18, 0.25, 0.95 * kSide).normalize(),
            hipCores,
          );
        }

        // ---- 3. UNIFIED SCULPTED 3-HEAD DELTOID CAP ----
        {
          const spec = SCULPT_SPECS[2];
          const grid = [];
          const shP = pose.P['sh' + s];
          const insX = clamp(0.132 + sh.tDA * 0.052, 0.076, 0.192);
          const capRadius = 0.034 + lerp(0.006, 0.022, sp.deltVolume / 100) * dBall;

          for (let ui = 0; ui <= spec.nu; ui++) {
            const u = ui / spec.nu; // 0 = anterior clavicle -> 0.48 = lateral acromion -> 1 = posterior scapular spine
            let p0;
            if (u <= 0.36) {
              const t = u / 0.36;
              p0 = V(lerp(0.534, 0.548, t), lerp(0.014, 0.002, t), lerp(0.088, 0.150, t)).applyMatrix4(mClav);
            } else if (u <= 0.62) {
              const t = (u - 0.36) / 0.26;
              const pCl = V(0.548, 0.002, 0.150).applyMatrix4(mClav);
              const pAc = V(lerp(0.548, 0.538, t), lerp(0.002, -0.036, t), lerp(0.164, 0.178, t)).applyMatrix4(mScap);
              p0 = pCl.clone().lerp(pAc, smoothstep(0, 0.35, t));
            } else {
              const t = (u - 0.62) / 0.38;
              p0 = V(lerp(0.538, 0.506, t), lerp(-0.036, -0.082, t), lerp(0.176, 0.104, t)).applyMatrix4(mScap);
            }

            // V-tip insertion locked tightly onto lateral humerus deltoid tuberosity!
            const p1 = V(
              insX + 0.012 * Math.sin(Math.PI * u),
              lerp(0.008, -0.008, u),
              0.012,
            ).applyMatrix4(mHum);

            // Smooth spherical wrap around humeral head center shP (flush with acromion, never floating!)
            const az = lerp(0.96, -1.04, u);
            const dirOut = V(Math.sin(az), -0.08, Math.cos(az) * kSide).normalize();
            const m1 = shP.clone().addScaledVector(dirOut, capRadius);
            m1.y = Math.min(m1.y, p0.y - 0.005);

            const m2 = p0.clone().lerp(p1, 0.62);
            const rMid = capRadius * (0.64 + (sh.tDA < 0 ? (-sh.tDA) * 0.10 : 0));
            const dirMid = V(Math.sin(az) * 0.85, 0, Math.cos(az) * kSide).normalize();
            const armCenter = V(insX * 0.56, 0, 0).applyMatrix4(mHum);
            m2.copy(armCenter).addScaledVector(dirMid, rMid);

            grid.push(sampleCurve([p0, m1, m2, p1], spec.nv));
          }

          const baseTh = lerp(0.013, 0.026, sp.deltVolume / 100) * dBall;
          this._fillSculptSheet(
            this.sculptMeshes[s].deltoid,
            spec,
            s,
            grid,
            (u, v) => {
              const vPeak = Math.pow(Math.sin(Math.PI * Math.pow(v, 0.76)), 0.88);
              const hAnt = Math.exp(-Math.pow((u - 0.20) / 0.16, 2));
              const hLat = Math.exp(-Math.pow((u - 0.50) / 0.18, 2));
              const hPost = Math.exp(-Math.pow((u - 0.80) / 0.16, 2));
              const headMod = 0.88 + 0.12 * Math.max(hAnt * 0.95, hLat * 1.14, hPost * 0.92);
              const uEdge = 0.44 + 0.56 * Math.sin(Math.PI * u);
              return baseTh * vPeak * headMod * uEdge;
            },
            (u, v) => Math.max(1 - smoothstep(0.0, 0.09, v), smoothstep(0.80, 1.0, v)) * 0.72,
            actOf(spec),
            () => V(0.0, 0.08, 1.0 * kSide).normalize(),
            shCores,
          );
        }

        // ---- 4. UNIFIED SCULPTED TRAPEZIUS HOOD ----
        {
          const spec = SCULPT_SPECS[3];
          const grid = [];
          const topX = clamp(0.614 + sh.tTR * 0.038, 0.574, 0.652);
          const botX = 0.305;

          for (let ui = 0; ui <= spec.nu; ui++) {
            const u = ui / spec.nu;
            const sx = lerp(topX, botX, Math.pow(u, 0.95));
            const sy = lerp(-0.056, -0.098, Math.sin(clamp(u * 1.35, 0, 1) * Math.PI * 0.5)) + spineDeltaY(sx);
            const p0 = V(sx, sy, 0.006 * kSide).applyMatrix4(mSp);

            let p1;
            if (u <= 0.30) {
              const t = u / 0.30;
              p1 = V(lerp(0.538, 0.549, t), lerp(0.002, -0.008, t), lerp(0.096, 0.152, t)).applyMatrix4(mClav);
            } else if (u <= 0.58) {
              const t = (u - 0.30) / 0.28;
              const pCl = V(0.549, -0.008, 0.152).applyMatrix4(mClav);
              const pSc = V(lerp(0.548, 0.526, t), lerp(-0.012, -0.064, t), lerp(0.176, 0.148, t)).applyMatrix4(mScap);
              p1 = pCl.clone().lerp(pSc, smoothstep(0, 0.30, t));
            } else {
              const t = (u - 0.58) / 0.42;
              p1 = V(lerp(0.526, 0.504, t), lerp(-0.064, -0.088, t), lerp(0.148, 0.096, t)).applyMatrix4(mScap);
            }

            const m1 = p0.clone().lerp(p1, 0.46);
            if (u < 0.42) {
              const upW = 1 - u / 0.42;
              m1.y += (0.003 + sh.tTR * 0.016) * upW;
              m1.x -= 0.015 * (1 - upW * 0.35);
              m1.z += kSide * 0.010 * upW;
            } else {
              m1.x -= 0.024 * Math.sin(clamp((u - 0.32) / 0.68, 0, 1) * Math.PI);
            }

            grid.push(sampleCurve([p0, m1, p1], spec.nv));
          }

          const baseTh = 0.015 * trVol;
          this._fillSculptSheet(
            this.sculptMeshes[s].trapezius,
            spec,
            s,
            grid,
            (u, v) => {
              const upperExtra = u < 0.35 ? 1.18 : 0.88;
              const vProf = Math.pow(Math.sin(Math.PI * v), 0.72);
              const uProf = 0.48 + 0.52 * Math.sin(Math.PI * u);
              return baseTh * upperExtra * vProf * uProf;
            },
            (u, v) => Math.max(1 - smoothstep(0.0, 0.14, v), smoothstep(0.84, 1.0, v)) * 0.72,
            actOf(spec),
            () => V(-0.88, 0.35, 0.32 * kSide).normalize(),
            ribCores,
          );
        }

        // ---- 5. UNIFIED SCULPTED PECTORALIS MAJOR FAN ----
        {
          const spec = SCULPT_SPECS[4];
          const grid = [];

          for (let ui = 0; ui <= spec.nu; ui++) {
            const u = ui / spec.nu;
            let p0;
            if (u <= 0.28) {
              const t = u / 0.28;
              p0 = V(lerp(0.536, 0.522, t), lerp(0.014, 0.020, t), lerp(0.104, 0.020, t)).applyMatrix4(mClav);
            } else if (u <= 0.85) {
              const t = (u - 0.28) / 0.57;
              p0 = V(lerp(0.502, 0.382, t), lerp(0.044, 0.072, t), lerp(0.012, 0.018, t) * kSide).applyMatrix4(mRibs);
            } else {
              const t = (u - 0.85) / 0.15;
              p0 = V(lerp(0.382, 0.362, t), lerp(0.072, 0.066, t), lerp(0.018, 0.068, t) * kSide).applyMatrix4(mRibs);
            }

            const p1 = V(lerp(0.078, 0.056, u), 0.015, 0.008).applyMatrix4(mHum);

            const chestX = lerp(0.505, 0.376, u);
            const m1 = V(chestX, lerp(0.054, 0.084, Math.sin(u * Math.PI * 0.85)), lerp(0.095, 0.085, u) * kSide).applyMatrix4(mRibs);
            m1.lerp(p0.clone().lerp(p1, 0.45), 0.42);
            const m2 = p0.clone().lerp(p1, 0.74);
            m2.x += 0.016 * Math.sin(Math.PI * u);

            grid.push(sampleCurve([p0, m1, m2, p1], spec.nv));
          }

          const baseTh = 0.018;
          this._fillSculptSheet(
            this.sculptMeshes[s].pec_major,
            spec,
            s,
            grid,
            (u, v) => baseTh * Math.pow(Math.sin(Math.PI * v), 0.76) * (0.45 + 0.55 * Math.sin(Math.PI * u)),
            (u, v) => Math.max(1 - smoothstep(0.0, 0.08, v), smoothstep(0.84, 1.0, v)) * 0.75,
            actOf(spec),
            () => V(0.95, 0.05, 0.30 * kSide).normalize(),
            ribCores,
          );
        }

        // ---- 6. UNIFIED SCULPTED LATISSIMUS DORSI WING ----
        {
          const spec = SCULPT_SPECS[5];
          const grid = [];

          for (let ui = 0; ui <= spec.nu; ui++) {
            const u = ui / spec.nu;
            const tSp = clamp(u / 0.78, 0, 1);
            const sx = lerp(0.415, 0.160, tSp);
            const sy = lerp(-0.102, -0.082, tSp) + spineDeltaY(sx);
            const pSp = V(sx, sy, lerp(0.008, 0.018, tSp) * kSide).applyMatrix4(mSp);

            const tPel = clamp((u - 0.72) / 0.28, 0, 1);
            const pPel = V(lerp(0.160, 0.150, tPel), lerp(-0.072, -0.024, tPel), lerp(-0.018, 0.038, tPel)).applyMatrix4(mPel);
            const p0 = pSp.clone().lerp(pPel, smoothstep(0.70, 0.86, u));

            const p1 = V(lerp(0.062, 0.084, u), 0.002, -0.008).applyMatrix4(mHum);

            // Cleanly drapes over posterior ribs without any rib bone poking through!
            const rx1 = lerp(0.425, 0.265, u);
            const m1 = V(rx1, lerp(-0.114, -0.090, u), lerp(0.088, 0.120, u) * kSide).applyMatrix4(mRibs);
            const rx2 = lerp(0.445, 0.395, u);
            const m2 = V(rx2, lerp(-0.082, -0.044, u), lerp(0.136, 0.140, u) * kSide).applyMatrix4(mRibs);
            m2.lerp(p1, 0.24);

            grid.push(sampleCurve([p0, m1, m2, p1], spec.nv));
          }

          const baseTh = 0.015;
          this._fillSculptSheet(
            this.sculptMeshes[s].lat_dorsi,
            spec,
            s,
            grid,
            (u, v) => baseTh * Math.pow(Math.sin(Math.PI * v), 0.78) * (0.48 + 0.52 * Math.sin(Math.PI * u)),
            (u, v) => {
              const tlFascia = smoothstep(0.32, 0.78, u) * (1 - smoothstep(0.06, 0.32, v));
              const endT = Math.max(1 - smoothstep(0.0, 0.09, v), smoothstep(0.84, 1.0, v));
              return clamp(Math.max(tlFascia * 0.82, endT * 0.72), 0, 0.85);
            },
            actOf(spec),
            () => V(-0.74, -0.05, 0.67 * kSide).normalize(),
            ribCores,
          );
        }
      }

      return { minX: gluteMinX, peakY: glutePeakY, topY: gluteTopY, botY: gluteBotY };
    }

    /**
     * Silky-smooth organic 3D muscle mesh generator:
     * - Centripetal Catmull-Rom spline (zero angular kinks)
     * - Smooth fusiform/teardrop taper at both origin & insertion (zero chopped-off ribbon ends)
     * - Per-vertex core surface wrapping (wide muscles hug pelvis, ribcage, and humeral head organically)
     */
    _drawMuscleOrganic(mesh, pts, m, actVal, cores) {
      const g = mesh.geometry;
      const pos = g.attributes.position.array;
      const nor = g.attributes.normal.array;
      const actArr = g.attributes.act.array;
      const tendArr = g.attributes.tend.array;

      // Centripetal Catmull-Rom spline sampling (C1/C2 continuous smooth path)
      let cs;
      if (pts.length >= 3) {
        const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
        cs = curve.getPoints(MNL);
      } else {
        cs = [];
        for (let j = 0; j <= MNL; j++) cs.push(pts[0].clone().lerp(pts[pts.length - 1], j / MNL));
      }

      const b0 = clamp(m.belly[0], 0.01, 0.45);
      const b1 = clamp(m.belly[1], b0 + 0.14, 0.99);
      const fan = Array.isArray(m.w);
      const layer = 0.0028 * (FLAYER[m.id] || 0) + 0.002;
      const hit = { d: 0, s: V(0, 0, 0), n: V(0, 0, 0), f: V(0, 0, 0), k: null };

      const ro = [];
      const hd = new Float32Array(MNL + 1);
      const hs = [];
      const hk = [];
      for (let j = 0; j <= MNL; j++) {
        HOST.coreHit(cs[j], cores, hit);
        ro.push((fan ? hit.f : hit.n).clone());
        hd[j] = hit.d;
        hs.push(hit.s.clone());
        hk.push(hit.k ? [hit.k] : []);
      }

      // Smooth surface normals along the spline so cross-sections never twist sharply
      const smoothedO = [];
      for (let j = 0; j <= MNL; j++) {
        const o = V(0, 0, 0);
        for (let q = -3; q <= 3; q++) o.add(ro[clamp(j + q, 0, MNL)]);
        smoothedO.push(o.normalize());
      }

      const tng = V(0, 0, 0);
      const out = V(0, 0, 0);
      const side = V(0, 0, 0);
      const ctr = V(0, 0, 0);
      const vv = V(0, 0, 0);

      for (let j = 0; j <= MNL; j++) {
        const s = j / MNL;
        tng.copy(cs[Math.min(MNL, j + 1)]).sub(cs[Math.max(0, j - 1)]).normalize();
        out.copy(smoothedO[j]).addScaledVector(tng, -smoothedO[j].dot(tng));
        if (out.lengthSq() < 1e-10) out.set(0, 1, 0).cross(tng);
        out.normalize();
        side.copy(tng).cross(out).normalize();

        // Smooth fusiform/organic belly curve (rounded ends, never blunt chopped rectangles!)
        const u = s > b0 && s < b1 ? (s - b0) / (b1 - b0) : 0;
        const inB = s > b0 && s < b1 ? Math.pow(Math.sin(Math.PI * u), 0.82) : 0;
        // Soft taper at extreme origin/insertion tips so tendons blend organically into bone
        const tipTaper = smoothstep(0.0, 0.055, s) * smoothstep(1.0, 0.945, s);
        const tt = Math.min(m.th * 0.22, 0.0038) * (0.35 + 0.65 * tipTaper);

        let hw;
        if (fan) {
          const [w0, wm, w1] = m.w;
          const wc = 2 * wm - (w0 + w1) / 2;
          const fw = Math.max(0.004, ((1 - s) * (1 - s) * w0 + 2 * s * (1 - s) * wc + s * s * w1) / 2);
          const endW = m.apo ? fw * m.apo : Math.min(fw * 0.55, 0.012);
          hw = lerp(endW, fw, smoothstep(0, 0.36, inB)) * (0.52 + 0.48 * tipTaper);
        } else {
          const endW = m.apo ? (m.w / 2) * m.apo : Math.min(m.w * 0.28, 0.010) / 2;
          hw = lerp(endW, m.w / 2, smoothstep(0, 0.42, inB)) * (0.45 + 0.55 * tipTaper);
        }
        const ht = lerp(tt, m.th / 2, inB);

        // Keep origin & insertion tips tightly docked on the bone point (hd), lift belly softly onto core
        const bellyLift = smoothstep(0, 0.25, tipTaper);
        const basePt = (hd[j] > 0 || bellyLift < 0.2) ? cs[j] : hs[j];
        ctr.copy(basePt).addScaledVector(out, (hd[j] > 0 ? ht * 0.42 : ht * 0.92) * bellyLift + layer * bellyLift);

        const td = 1 - smoothstep(0.0, 0.38, inB);
        const wide = hw > 0.018;

        for (let i = 0; i <= MNR; i++) {
          const co = COS_RING[i];
          const si = SIN_RING[i];
          const v = j * (MNR + 1) + i;
          vv.copy(ctr).addScaledVector(out, ht * co).addScaledVector(side, hw * si);

          // Wrap wide muscles organically around underlying 3D pelvis/ribcage/shoulder cores!
          if (wide && (co < 0 || fan) && bellyLift > 0.3 && hk[j].length) {
            HOST.coreHit(vv, hk[j], hit);
            if (hit.d < 0.001) {
              vv.copy(hit.s).addScaledVector(hit.n, 0.0012 + layer * 0.5 + (co > 0 ? 1.85 * ht * co : 0));
            }
          }

          pos[v * 3] = vv.x;
          pos[v * 3 + 1] = vv.y;
          pos[v * 3 + 2] = vv.z;
          const nx = (out.x * co) / (ht || 1e-4) + (side.x * si) / (hw || 1e-4);
          const ny = (out.y * co) / (ht || 1e-4) + (side.y * si) / (hw || 1e-4);
          const nz = (out.z * co) / (ht || 1e-4) + (side.z * si) / (hw || 1e-4);
          const nl = Math.hypot(nx, ny, nz) || 1;
          nor[v * 3] = nx / nl;
          nor[v * 3 + 1] = ny / nl;
          nor[v * 3 + 2] = nz / nl;
          actArr[v] = actVal;
          tendArr[v] = td;
        }
      }

      g.attributes.position.needsUpdate = true;
      g.attributes.normal.needsUpdate = true;
      g.attributes.act.needsUpdate = true;
      g.attributes.tend.needsUpdate = true;
      // Compute smooth averaged vertex normals so wrapped muscles have zero creases!
      g.computeVertexNormals();
    }

    _updateShell(c) {
      const { g, sh, hipY, shY, shY0, hipHalfW, shHalfW, tiltRad, ribXScale, ribZScale, pelvisVertScale, P, gp, sp, gluteBounds } = c;

      const R = this.torsoRings;
      const S = this.torsoSegs;
      const pos = this.torsoGeo.attributes.position.array;

      const yMin = hipY - 0.135;
      const yMax = shY0 + 0.135;
      const crestY = hipY + 0.125 * pelvisVertScale;
      const trochY = hipY - 0.018 - g.tH * 0.022;
      const waistY = Math.max(crestY + 0.075, hipY + 0.215);
      const ribY = hipY + 0.36;
      const chestY = hipY + 0.43;

      const crestLat = hipHalfW + 0.068 * (1 + g.tW * 0.16) + g.tV * 0.008;
      const trochLat = hipHalfW + 0.078 * (1 + g.tW * 0.10) + g.tV * 0.017 + g.tA * 0.006;
      const dipGap = crestY - trochY;
      const dipStrength = clamp((dipGap - 0.095) / 0.11, 0, 1) * clamp(0.036 - g.tV * 0.006 - g.tA * 0.003, 0.005, 0.040);
      const waistLat = 0.126 * (0.55 + 0.45 * ribZScale) + g.tW * 0.004 - g.tL * 0.004;
      const ribLat = 0.156 * ribZScale;
      const shShoulderLat = Math.max(shHalfW - 0.012, 0.104 * ribZScale);

      // Sync skin silhouette directly to the actual sculpted 3D glute mesh bounds (zero ghost bubble!)
      const baseBackX = 0.088 * (0.62 + 0.38 * ribXScale);
      const glutePeakY = gluteBounds ? gluteBounds.peakY : hipY;
      const targetBackExtent = gluteBounds ? Math.max(baseBackX + 0.025, -gluteBounds.minX + 0.008) : (baseBackX + 0.055);
      const gluteBackExtra = Math.max(0.022, targetBackExtent - baseBackX);
      const sigUp = gluteBounds ? clamp((gluteBounds.topY - glutePeakY) * 0.92, 0.055, 0.115) : 0.075;
      const sigDn = gluteBounds ? clamp((glutePeakY - gluteBounds.botY) * 0.92, 0.050, 0.110) : 0.068;

      const lordArch = lerp(-0.005, 0.040, gp.lumbarLordosis / 100);
      const bellyShift = Math.max(0, (tiltRad - 0.08) * 0.060);
      const trapClimbY = shY + 0.065 + sh.tTR * 0.042;

      for (let ri = 0; ri < R; ri++) {
        const v = ri / (R - 1);
        const y = lerp(yMin, yMax, v);

        let latW;
        if (y < trochY) {
          latW = lerp(trochLat * 0.85, trochLat, smoothstep(yMin, trochY, y));
        } else if (y < crestY) {
          const t = (y - trochY) / Math.max(0.02, crestY - trochY);
          latW = lerp(trochLat, crestLat, smoothstep(0, 1, t)) - dipStrength * Math.sin(t * Math.PI);
        } else if (y < waistY) {
          latW = lerp(crestLat, waistLat, smoothstep(crestY, waistY, y));
        } else if (y < ribY) {
          latW = lerp(waistLat, ribLat, smoothstep(waistY, ribY, y));
        } else if (y < shY) {
          latW = lerp(ribLat, shShoulderLat, smoothstep(ribY, shY, y));
        } else if (y < trapClimbY) {
          const t = smoothstep(shY, trapClimbY, y);
          const neckW = 0.058 + sh.tTR * 0.005;
          const pCurve = lerp(0.55, 1.45, sp.trapsHeight / 100);
          latW = lerp(shShoulderLat * 0.92, neckW, Math.pow(t, pCurve));
        } else {
          latW = 0.057 + sh.tTR * 0.004;
        }

        let frontX;
        if (y < crestY) {
          frontX = lerp(0.098, 0.112 + bellyShift * 0.55, smoothstep(yMin, crestY, y));
        } else if (y < waistY) {
          frontX = lerp(0.112 + bellyShift * 0.55, 0.102 * (0.62 + 0.38 * ribXScale) + bellyShift * 0.45, smoothstep(crestY, waistY, y));
        } else if (y < chestY) {
          frontX = lerp(0.102 * (0.62 + 0.38 * ribXScale) + bellyShift * 0.4, 0.132 * ribXScale, smoothstep(waistY, chestY, y));
        } else if (y < shY + 0.04) {
          frontX = lerp(0.132 * ribXScale, 0.095 * (0.65 + 0.35 * ribXScale), smoothstep(chestY, shY + 0.04, y));
        } else {
          frontX = lerp(0.095 * (0.65 + 0.35 * ribXScale), 0.058, smoothstep(shY + 0.04, yMax, y));
        }

        const dyG = y - glutePeakY;
        const rawBell = dyG >= 0
          ? Math.exp(-Math.pow(dyG / sigUp, 2.0))
          : Math.exp(-Math.pow(-dyG / sigDn, 2.1));
        const bottomTuck = smoothstep(yMin, yMin + 0.045, y);
        const gDome = Math.max(0, rawBell * bottomTuck);

        const lumStart = Math.max(hipY + 0.11, glutePeakY + sigUp * 0.72);
        const lumU = clamp((y - lumStart) / 0.22, 0, 1);
        const lumHollow = (y > lumStart && y < lumStart + 0.22) ? lordArch * Math.sin(lumU * Math.PI) : 0;

        let backX;
        if (y < shY + 0.04) {
          const thor = smoothstep(waistY, ribY + 0.05, y) * (1 - smoothstep(ribY + 0.05, shY + 0.06, y)) * 0.024 * ribXScale;
          backX = baseBackX + thor - lumHollow + gDome * gluteBackExtra;
        } else {
          const t = smoothstep(shY + 0.04, yMax, y);
          const trapBack = (1 - t) * (0.014 + Math.max(0, sh.tTR) * 0.014);
          backX = lerp(baseBackX + trapBack, 0.056, t);
        }
        backX = Math.max(0.042, backX);

        for (let si = 0; si <= S; si++) {
          const th = (si / S) * Math.PI * 2;
          const ct = Math.cos(th);
          const st = Math.sin(th);
          const isBack = ct < 0;
          let rx = isBack ? backX : frontX;
          let rz = latW;

          if (isBack && gDome > 0.02) {
            const backAmt = -ct;
            const cleft = Math.exp(-Math.pow(st / 0.16, 2)) * 0.024 * gDome * backAmt;
            const cheek = Math.exp(-Math.pow((Math.abs(st) - 0.50) / 0.36, 2)) * 0.015 * gDome * backAmt;
            rx = Math.max(0.04, rx - cleft + cheek);
          }

          if (!isBack && y > waistY + 0.06 && y < shY - 0.02) {
            const chestBand = Math.sin(clamp((y - (waistY + 0.06)) / (shY - 0.02 - (waistY + 0.06)), 0, 1) * Math.PI);
            const pec = Math.exp(-Math.pow((Math.abs(st) - 0.44) / 0.32, 2)) * 0.012 * chestBand * ct;
            rx += pec;
          }

          const idx = (ri * (S + 1) + si) * 3;
          pos[idx] = ct * rx;
          pos[idx + 1] = y;
          pos[idx + 2] = st * rz;
        }
      }
      this.torsoGeo.attributes.position.needsUpdate = true;
      this.torsoGeo.computeVertexNormals();

      // Paired legs
      const LR = this.legRings;
      const LS = this.legSegs;
      for (const s of ['L', 'R']) {
        const kSide = s === 'L' ? 1 : -1;
        const gLeg = this.legMeshes[s].geometry;
        const pArr = gLeg.attributes.position.array;
        const hipP = P['hip' + s];
        const kneeP = P['knee' + s];
        const ankP = P['ankle' + s];

        for (let ri = 0; ri < LR; ri++) {
          const u = ri / (LR - 1);
          let cx; let cy; let cz; let rLat; let rAP;
          if (u < 0.52) {
            const t = u / 0.52;
            cy = lerp(hipY - 0.06, kneeP.y, t);
            cx = lerp(hipP.x - 0.005, kneeP.x, t);
            cz = lerp(hipP.z + kSide * 0.012, kneeP.z, t);
            const topR = 0.080 + g.tW * 0.008 + g.tV * 0.008;
            rLat = lerp(topR, 0.052, Math.pow(t, 0.85));
            rAP = lerp(topR * 1.04, 0.056, Math.pow(t, 0.85));
          } else {
            const t = (u - 0.52) / 0.48;
            cy = lerp(kneeP.y, ankP.y, t);
            cx = lerp(kneeP.x, ankP.x, t);
            cz = lerp(kneeP.z, ankP.z, t);
            const calf = Math.sin(clamp((t - 0.05) / 0.65, 0, 1) * Math.PI) * 0.014;
            rLat = lerp(0.052, 0.034, t) + calf * 0.7;
            rAP = lerp(0.056, 0.036, t) + calf;
          }
          for (let si = 0; si <= LS; si++) {
            const th = (si / LS) * Math.PI * 2;
            const idx = (ri * (LS + 1) + si) * 3;
            pArr[idx] = cx + Math.cos(th) * rAP;
            pArr[idx + 1] = cy;
            pArr[idx + 2] = cz + Math.sin(th) * rLat;
          }
        }
        gLeg.attributes.position.needsUpdate = true;
        gLeg.computeVertexNormals();
      }

      // Paired arms + deltoid caps
      const AR = this.armRings;
      const AS = this.armSegs;
      const deltEndU = clamp(0.24 + sh.tDA * 0.11, 0.14, 0.38);
      const deltBulge = 0.012 + (sp.deltVolume / 100) * 0.026 * (sh.tDA < 0 ? 1 + (-sh.tDA) * 0.26 : 1);

      for (const s of ['L', 'R']) {
        const kSide = s === 'L' ? 1 : -1;
        const gArm = this.armMeshes[s].geometry;
        const pArr = gArm.attributes.position.array;
        const shP = P['sh' + s];
        const elP = P['el' + s];
        const haP = P['ha' + s];

        for (let ri = 0; ri < AR; ri++) {
          const u = ri / (AR - 1);
          let cx; let cy; let cz;
          if (u < 0.56) {
            const t = u / 0.56;
            cx = lerp(shP.x, elP.x, t);
            cy = lerp(shP.y + 0.035, elP.y, t);
            cz = lerp(shP.z, elP.z, t);
          } else {
            const t = (u - 0.56) / 0.44;
            cx = lerp(elP.x, haP.x, t);
            cy = lerp(elP.y, haP.y, t);
            cz = lerp(elP.z, haP.z, t);
          }
          const capRound = u < 0.06 ? Math.sin((u / 0.06) * Math.PI * 0.5) : 1;
          const deltEnv = u < deltEndU ? Math.sin(clamp(u / deltEndU, 0, 1) * Math.PI) : 0;
          const baseR = u < 0.56 ? lerp(0.044, 0.037, u / 0.56) : lerp(0.037, 0.025, (u - 0.56) / 0.44);
          const rAP = (baseR + deltEnv * deltBulge * 0.92) * capRound;
          const rLat = (baseR + deltEnv * deltBulge * 1.05) * capRound;

          for (let si = 0; si <= AS; si++) {
            const th = (si / AS) * Math.PI * 2;
            const st = Math.sin(th);
            const outBoost = st * kSide > 0 ? deltEnv * deltBulge * 0.35 * (st * kSide) : 0;
            const idx = (ri * (AS + 1) + si) * 3;
            pArr[idx] = cx + Math.cos(th) * rAP;
            pArr[idx + 1] = cy;
            pArr[idx + 2] = cz + st * (rLat + outBoost);
          }
        }
        gArm.attributes.position.needsUpdate = true;
        gArm.computeVertexNormals();
      }

      if (this.headMesh) {
        this.headMesh.position.set(P.head.x, P.head.y - 0.032, 0);
      } else {
        this.headFallback.position.copy(P.head);
      }
    }

    /** Computes EVERY X-ray landmark pin directly through boneMat so pins NEVER drift off bones! */
    _updatePinsAndCallouts(zoneId, boneMat, spineDeltaY, c) {
      const { g, sh } = c;
      const list = [];
      if (zoneId === 'glutes') {
        const crestL = V(0.165, 0.012, 0.048).applyMatrix4(boneMat.pelvis.L);
        const crestR = V(0.165, 0.012, 0.048).applyMatrix4(boneMat.pelvis.R);
        const sacrumP = V(0.110, -0.112, 0).applyMatrix4(boneMat.sacrum);
        const trochL = V(0.010, -0.010, 0.056).applyMatrix4(boneMat.femur.L);
        const trochR = V(0.010, -0.010, 0.056).applyMatrix4(boneMat.femur.R);
        const insX = clamp(0.125 + g.tA * 0.055, 0.06, 0.23);
        const insL = V(insX, -0.020, 0.042).applyMatrix4(boneMat.femur.L);
        const lumbarP = V(0.24, -0.050 + spineDeltaY(0.24), 0).applyMatrix4(boneMat.spine);

        list.push(
          { pt: crestL, label: 'Гребень таза', showTag: true },
          { pt: crestR, label: '', showTag: false },
          { pt: sacrumP, label: 'Крестец', showTag: true },
          { pt: trochL, label: 'Большой вертел', showTag: true },
          { pt: trochR, label: '', showTag: false },
          { pt: insL, label: 'Прикрепление', showTag: true },
          { pt: lumbarP, label: `Поясница (${g.tiltDeg}°)`, showTag: true },
        );
      } else {
        const scP = V(0.524, 0.014, 0.018).applyMatrix4(boneMat.clavicle.L);
        const acromL = V(0.546, -0.008, 0.168).applyMatrix4(boneMat.scapula.L);
        const acromR = V(0.546, -0.008, 0.168).applyMatrix4(boneMat.scapula.R);
        const insX = clamp(0.132 + sh.tDA * 0.052, 0.076, 0.192);
        const deltInsL = V(insX, 0.000, 0.012).applyMatrix4(boneMat.humerus.L);
        const deltInsR = V(insX, 0.000, 0.012).applyMatrix4(boneMat.humerus.R);
        const scapL = V(0.506, -0.080, 0.118).applyMatrix4(boneMat.scapula.L);
        const ribL = V(0.35, 0.052, 0.124).applyMatrix4(boneMat.ribs);

        list.push(
          { pt: scP, label: 'Ключица / грудина', showTag: true },
          { pt: acromL, label: 'Акромион', showTag: true },
          { pt: acromR, label: '', showTag: false },
          { pt: deltInsL, label: 'Прикрепл. дельты', showTag: true },
          { pt: deltInsR, label: '', showTag: false },
          { pt: scapL, label: 'Лопатка', showTag: true },
          { pt: ribL, label: 'Рёберная дуга', showTag: true },
        );
      }

      for (let i = 0; i < this.pins.length; i++) {
        const item = list[i];
        if (item) {
          this.pins[i].visible = true;
          this.pins[i].position.copy(item.pt);
        } else {
          this.pins[i].visible = false;
        }
      }
      this.callouts = list.filter((x) => x.showTag);
    }
  }

  /* ================= 5. Состояние и менеджер 3D-сцены ================= */

  const formsGroup = new THREE.Group();
  formsGroup.visible = false;
  scene.add(formsGroup);

  const rigA = new FormsRig('A');
  const rigB = new FormsRig('B');
  formsGroup.add(rigA.root, rigB.root);

  const fState = {
    active: false,
    zoneId: anatomyZones[0].id,
    layer: 'muscles',
    comparing: false,
    editSlot: 'a',
    viewId: 'split',
    showLabels: true,
    openL: true,
    openR: true,
    zones: {},
  };

  for (const z of anatomyZones) {
    fState.zones[z.id] = {
      single: neutralParams(z),
      a: presetParams(z, z.defaultCompare[0]),
      b: presetParams(z, z.defaultCompare[1]),
    };
  }

  const camLeft = camera.clone();
  const camRight = camera.clone();
  const splitOrbit = { leftYaw: 0, leftPitch: 0, rightYaw: 0, rightPitch: 0 };
  let splitDrag = null;
  let formsDirty = true;

  const currentZone = () => anatomyZones.find((z) => z.id === fState.zoneId) || anatomyZones[0];
  const currentZS = () => fState.zones[fState.zoneId];
  const activeEditParams = () => {
    const zs = currentZS();
    return fState.comparing ? (fState.editSlot === 'a' ? zs.a : zs.b) : zs.single;
  };

  function isPhone() {
    return matchMedia('(max-width:760px)').matches;
  }
  function isSingleDrawerWidth() {
    return isPhone() || (stage.clientWidth || window.innerWidth) < 1200;
  }

  const appEl = document.getElementById('app');
  const modeSwitch = document.getElementById('modeSwitch');
  const formsTitle = document.getElementById('formsTitle');
  const formsMeta = document.getElementById('formsMeta');
  const formsViews = document.getElementById('formsViews');
  const formsSplitUi = document.getElementById('formsSplitUi');
  const formsDrawerL = document.getElementById('formsDrawerL');
  const formsDrawerR = document.getElementById('formsDrawerR');
  const formsParamsPane = document.getElementById('formsParamsPane');
  const formsExplainPane = document.getElementById('formsExplainPane');
  const formsRailL = document.getElementById('formsRailL');
  const formsRailR = document.getElementById('formsRailR');
  const formsLayerSeg = document.getElementById('formsLayerSeg');
  const formsCmpSeg = document.getElementById('formsCmpSeg');
  const formsLabelsBtn = document.getElementById('formsLabelsBtn');
  const formsResetBtn = document.getElementById('formsResetBtn');

  const boneTags = [];
  function ensureBoneTags(n) {
    while (boneTags.length < n) {
      const el = document.createElement('div');
      el.className = 'tag bone-tag';
      el.style.display = 'none';
      tagsEl.appendChild(el);
      boneTags.push(el);
    }
  }
  function hideBoneTags() {
    for (const el of boneTags) el.style.display = 'none';
  }

  /* ================= 6. Управление панелями и адаптивностью ================= */

  function syncFormsDrawers() {
    if (!fState.active) {
      formsDrawerL.hidden = true;
      formsDrawerR.hidden = true;
      return;
    }
    const ph = isPhone();
    if (isSingleDrawerWidth() && fState.openL && fState.openR) fState.openR = false;
    formsDrawerL.hidden = !fState.openL;
    formsDrawerR.hidden = !fState.openR;

    formsRailL.querySelectorAll('.rbtn').forEach((b) => {
      const isEx = b.dataset.fpane === 'explain';
      if (!ph && isEx) b.style.display = 'none';
      else b.style.display = '';
      b.setAttribute('aria-expanded', b.dataset.fpane === 'params' ? fState.openL : fState.openR);
    });
    formsRailR.style.display = ph ? 'none' : '';
    formsRailR.querySelectorAll('.rbtn').forEach((b) => {
      b.setAttribute('aria-expanded', fState.openR);
    });

    appEl.classList.toggle('sheet-open', !!(fState.openL || fState.openR));
    appEl.classList.toggle('both-open', !!(fState.openL && fState.openR));

    if (ph) {
      const openDr = fState.openL ? formsDrawerL : fState.openR ? formsDrawerR : null;
      const tabH = formsRailL.offsetHeight || 54;
      const shH = openDr ? openDr.offsetHeight : 0;
      appEl.style.setProperty('--ftab-h', tabH + 'px');
      appEl.style.setProperty('--fsheet-h', shH + 'px');
    } else {
      const rw = (formsRailL.offsetWidth || 72) + 24;
      appEl.style.setProperty('--l-off', rw + (fState.openL ? formsDrawerL.offsetWidth + 4 : 0) + 'px');
      appEl.style.setProperty('--r-off', rw + (fState.openR ? formsDrawerR.offsetWidth + 4 : 0) + 'px');
    }
    formsDirty = true;
  }

  function getFormsFreeRect() {
    const sr = stage.getBoundingClientRect();
    const W = sr.width;
    const H = sr.height;
    const ht = document.querySelector('.hud-top').getBoundingClientRect();
    const hb = document.getElementById('formsHudBottom').getBoundingClientRect();
    let x0 = 10;
    let x1 = W - 10;
    let y0 = Math.max(10, ht.bottom - sr.top + 8);
    let y1 = hb.height > 0 ? Math.min(H - 10, hb.top - sr.top - 8) : H - 10;
    if (isPhone()) {
      const openDr = fState.openL ? formsDrawerL : fState.openR ? formsDrawerR : null;
      const drH = openDr && !openDr.hidden ? openDr.offsetHeight : 0;
      const tabH = formsRailL.offsetHeight || 52;
      y1 = Math.min(y1, H - tabH - drH - 8);
    } else {
      if (formsRailL.offsetWidth) x0 = Math.max(x0, formsRailL.getBoundingClientRect().right - sr.left + 8);
      if (formsRailR.offsetWidth) x1 = Math.min(x1, formsRailR.getBoundingClientRect().left - sr.left - 8);
      if (!formsDrawerL.hidden) x0 = Math.max(x0, formsDrawerL.getBoundingClientRect().right - sr.left + 8);
      if (!formsDrawerR.hidden) x1 = Math.min(x1, formsDrawerR.getBoundingClientRect().left - sr.left - 8);
    }
    if (x1 - x0 < 140) { x0 = 10; x1 = W - 10; }
    if (y1 - y0 < 120) { y0 = 10; y1 = H - 10; }
    return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0, W, H };
  }

  /* ================= 7. Камеры и рендер 1-вида / 2-ракурсов / А vs Б ================= */

  function snapFormsCamera(viewId) {
    const zone = currentZone();
    if (viewId) fState.viewId = viewId;
    if (fState.comparing && fState.viewId === 'split') {
      fState.viewId = zone.defaultCompareView || 'side';
    }
    splitOrbit.leftYaw = 0;
    splitOrbit.leftPitch = 0;
    splitOrbit.rightYaw = 0;
    splitOrbit.rightPitch = 0;

    const vDef = zone.views.find((v) => v.id === fState.viewId) || zone.views[1];
    const dir = (vDef && vDef.dir ? vDef.dir : V(0, 0.06, 1)).clone().normalize();
    const target = V(0, zone.cameraTargetY, 0);
    const dist = zone.cameraDist * (fState.comparing ? 1.12 : 1.0);
    camera.position.copy(target).addScaledVector(dir, dist);
    controls.target.copy(target);
    controls.update();
    renderViewButtons();
    formsDirty = true;
  }

  function setViewportCamera(cam, baseDir, yawOff, pitchOff, targetY, dist, aspect) {
    const sph = new THREE.Spherical().setFromVector3(baseDir.clone().normalize());
    sph.theta += yawOff;
    sph.phi = clamp(sph.phi + pitchOff, 0.25, Math.PI - 0.25);
    const dir = new THREE.Vector3().setFromSpherical(sph);
    const target = V(0, targetY, 0);
    cam.fov = 34;
    cam.aspect = Math.max(0.2, aspect);
    cam.updateProjectionMatrix();
    cam.position.copy(target).addScaledVector(dir, dist);
    cam.up.set(0, 1, 0);
    cam.lookAt(target);
    cam.updateMatrixWorld();
  }

  function updateSplitOverlayUI(rect) {
    const zone = currentZone();
    const zs = currentZS();
    const isDual = !fState.comparing && fState.viewId === 'split';
    if (!isDual && !fState.comparing) {
      formsSplitUi.innerHTML = '';
      return;
    }

    const midX = Math.round(rect.x0 + rect.w / 2);
    const topY = Math.round(rect.y0 + 6);
    const divH = Math.max(40, Math.round(rect.h - 12));

    if (isDual) {
      const [vL, vR] = zone.splitPair;
      formsSplitUi.innerHTML =
        `<div class="forms-split-divider" style="left:${midX}px;top:${topY}px;height:${divH}px"></div>` +
        `<div class="forms-vp-badge" style="left:${Math.round(rect.x0 + 8)}px;top:${topY}px">${vL.label}</div>` +
        `<div class="forms-vp-badge" style="left:${midX + 10}px;top:${topY}px">${vR.label}</div>`;
    } else {
      const nameA = zone.presets.find((p) => matchesPreset(zone, zs.a, p.id))?.name || 'Свои настройки';
      const nameB = zone.presets.find((p) => matchesPreset(zone, zs.b, p.id))?.name || 'Свои настройки';
      const volKey = zone.lockedMuscleKeys[0];
      const volPct = Math.round(zs.a[volKey] ?? 50);
      formsSplitUi.innerHTML =
        `<div class="forms-split-divider" style="left:${midX}px;top:${topY + 26}px;height:${Math.max(40, divH - 26)}px"></div>` +
        `<div class="forms-cmp-note" style="left:${midX}px;top:${topY}px;transform:translateX(-50%)">Одинаковый объём мышц: <b>${volPct}%</b> · крутите 3D синхронно</div>` +
        `<button class="forms-vp-badge clickable${fState.editSlot === 'a' ? ' active' : ''}" data-pick-slot="a" style="left:${Math.round(rect.x0 + 8)}px;top:${topY + 30}px"><span class="forms-vp-pill">А</span><span>${nameA}</span><span class="forms-vp-metric">${zone.shortMetric(zs.a)}</span></button>` +
        `<button class="forms-vp-badge clickable${fState.editSlot === 'b' ? ' active' : ''}" data-pick-slot="b" style="left:${midX + 10}px;top:${topY + 30}px"><span class="forms-vp-pill">Б</span><span>${nameB}</span><span class="forms-vp-metric">${zone.shortMetric(zs.b)}</span></button>`;

      formsSplitUi.querySelectorAll('[data-pick-slot]').forEach((btn) => {
        btn.onclick = () => {
          fState.editSlot = btn.dataset.pickSlot;
          renderFormsUI();
          formsDirty = true;
        };
      });
    }
  }

  function updateBoneCalloutTags(rig, cam, vpX, vpY, vpW, vpH) {
    if (fState.layer !== 'xray' || !fState.showLabels || fState.comparing) {
      hideBoneTags();
      return;
    }
    const list = rig.callouts || [];
    ensureBoneTags(list.length);
    const placed = [];
    for (let i = 0; i < boneTags.length; i++) {
      const el = boneTags[i];
      const item = list[i];
      if (!item) { el.style.display = 'none'; continue; }
      const p = item.pt.clone().project(cam);
      if (p.z < -1 || p.z > 1) { el.style.display = 'none'; continue; }
      el.style.display = '';
      const html = `<i></i>${item.label}`;
      if (el._h !== html) { el.innerHTML = html; el._h = html; }
      const bw = el.offsetWidth || 88;
      const bh = el.offsetHeight || 20;
      let sx = vpX + (p.x * 0.5 + 0.5) * vpW;
      let sy = vpY + (-p.y * 0.5 + 0.5) * vpH - bh / 2;
      const isLeft = sx < vpX + vpW * 0.5;
      sx = isLeft ? sx - bw - 14 : sx + 14;
      sx = clamp(sx, vpX + 6, vpX + vpW - bw - 6);
      sy = clamp(sy, vpY + 32, vpY + vpH - bh - 6);
      placed.push({ el, x: sx, y: sy, w: bw, h: bh });
    }
    placed.sort((a, b) => a.y - b.y);
    for (let i = 1; i < placed.length; i++) {
      for (let j = 0; j < i; j++) {
        const a = placed[j];
        const b = placed[i];
        if (b.x < a.x + a.w + 4 && a.x < b.x + b.w + 4 && b.y < a.y + a.h + 4 && a.y < b.y + b.h + 4) {
          b.y = Math.min(vpY + vpH - b.h - 6, a.y + a.h + 4);
        }
      }
    }
    for (const t of placed) {
      t.el.style.visibility = 'visible';
      t.el.style.transform = `translate(${t.x.toFixed(0)}px,${t.y.toFixed(0)}px)`;
    }
  }

  function renderForms() {
    const zone = currentZone();
    const zs = currentZS();
    const rect = getFormsFreeRect();
    const W = stage.clientWidth;
    const H = stage.clientHeight;
    if (W < 10 || H < 10) return;

    if (formsDirty) {
      rigA.setLayer(fState.layer);
      rigB.setLayer(fState.layer);
      if (fState.comparing) {
        rigA.update(zone.id, zs.a);
        rigB.update(zone.id, zs.b);
      } else {
        rigA.update(zone.id, zs.single);
      }
      updateSplitOverlayUI(rect);
      formsDirty = false;
    }

    const isDual = !fState.comparing && fState.viewId === 'split';
    controls.enabled = !isDual;

    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, W, H);
    renderer.clear();

    if (isDual) {
      const halfW = Math.floor(rect.w / 2);
      const vpH = Math.floor(rect.h);
      const yGL = Math.max(0, Math.floor(H - rect.y1));
      const aspect = halfW / Math.max(1, vpH);
      const dist = zone.cameraDist * (aspect < 0.72 ? 1.28 : 1.06);
      const [vL, vR] = zone.splitPair;

      rigA.root.visible = true;
      rigB.root.visible = false;
      renderer.setScissorTest(true);

      const xL = Math.floor(rect.x0);
      setViewportCamera(camLeft, vL.dir, splitOrbit.leftYaw, splitOrbit.leftPitch, zone.cameraTargetY, dist, aspect);
      renderer.setViewport(xL, yGL, halfW, vpH);
      renderer.setScissor(xL, yGL, halfW, vpH);
      renderer.render(scene, camLeft);

      const xR = xL + halfW;
      const wR = Math.floor(rect.w) - halfW;
      setViewportCamera(camRight, vR.dir, splitOrbit.rightYaw, splitOrbit.rightPitch, zone.cameraTargetY, dist, wR / Math.max(1, vpH));
      renderer.setViewport(xR, yGL, wR, vpH);
      renderer.setScissor(xR, yGL, wR, vpH);
      renderer.render(scene, camRight);

      renderer.setScissorTest(false);
      updateBoneCalloutTags(rigA, camRight, xR, rect.y0, wR, vpH);
    } else if (fState.comparing) {
      const halfW = Math.floor(rect.w / 2);
      const vpH = Math.floor(rect.h);
      const yGL = Math.max(0, Math.floor(H - rect.y1));
      const aspect = halfW / Math.max(1, vpH);
      controls.update();
      camera.aspect = Math.max(0.2, aspect);
      camera.updateProjectionMatrix();

      renderer.setScissorTest(true);
      const xL = Math.floor(rect.x0);

      rigA.root.visible = true;
      rigB.root.visible = false;
      renderer.setViewport(xL, yGL, halfW, vpH);
      renderer.setScissor(xL, yGL, halfW, vpH);
      renderer.render(scene, camera);

      const xR = xL + halfW;
      const wR = Math.floor(rect.w) - halfW;
      rigA.root.visible = false;
      rigB.root.visible = true;
      renderer.setViewport(xR, yGL, wR, vpH);
      renderer.setScissor(xR, yGL, wR, vpH);
      renderer.render(scene, camera);

      renderer.setScissorTest(false);
      hideBoneTags();
    } else {
      const vpX = Math.floor(rect.x0);
      const vpW = Math.floor(rect.w);
      const vpH = Math.floor(rect.h);
      const yGL = Math.max(0, Math.floor(H - rect.y1));

      rigA.root.visible = true;
      rigB.root.visible = false;
      controls.update();
      camera.aspect = Math.max(0.2, vpW / Math.max(1, vpH));
      camera.updateProjectionMatrix();
      renderer.setScissorTest(true);
      renderer.setViewport(vpX, yGL, vpW, vpH);
      renderer.setScissor(vpX, yGL, vpW, vpH);
      renderer.render(scene, camera);
      renderer.setScissorTest(false);
      updateBoneCalloutTags(rigA, camera, vpX, rect.y0, vpW, vpH);
    }
  }

  const glCanvas = document.getElementById('gl');
  glCanvas.addEventListener('pointerdown', (e) => {
    if (!fState.active || fState.comparing || fState.viewId !== 'split') return;
    const rect = getFormsFreeRect();
    const sr = stage.getBoundingClientRect();
    const lx = e.clientX - sr.left;
    const pane = lx < rect.x0 + rect.w / 2 ? 'left' : 'right';
    splitDrag = { pane, x: e.clientX, y: e.clientY, id: e.pointerId };
    try { glCanvas.setPointerCapture(e.pointerId); } catch (_) {}
  });
  glCanvas.addEventListener('pointermove', (e) => {
    if (!splitDrag || e.pointerId !== splitDrag.id) return;
    const dx = e.clientX - splitDrag.x;
    const dy = e.clientY - splitDrag.y;
    splitDrag.x = e.clientX;
    splitDrag.y = e.clientY;
    if (splitDrag.pane === 'left') {
      splitOrbit.leftYaw -= dx * 0.008;
      splitOrbit.leftPitch = clamp(splitOrbit.leftPitch - dy * 0.006, -0.7, 0.7);
    } else {
      splitOrbit.rightYaw -= dx * 0.008;
      splitOrbit.rightPitch = clamp(splitOrbit.rightPitch - dy * 0.006, -0.7, 0.7);
    }
  });
  const endSplitDrag = (e) => {
    if (splitDrag && e.pointerId === splitDrag.id) splitDrag = null;
  };
  glCanvas.addEventListener('pointerup', endSplitDrag);
  glCanvas.addEventListener('pointercancel', endSplitDrag);

  /* ================= 8. Интерфейс панелей (ползунки, пресеты, разбор) ================= */

  function renderViewButtons() {
    const zone = currentZone();
    const list = fState.comparing ? zone.views.filter((v) => v.id !== 'split') : zone.views;
    formsViews.innerHTML = list
      .map((v) => `<button data-fview="${v.id}" aria-pressed="${fState.viewId === v.id}">${v.label}</button>`)
      .join('');
    formsViews.querySelectorAll('button').forEach((b) => {
      b.onclick = () => snapFormsCamera(b.dataset.fview);
    });
  }

  function setParamValue(key, val) {
    const zone = currentZone();
    const zs = currentZS();
    if (!fState.comparing) {
      zs.single[key] = val;
    } else if (zone.lockedMuscleKeys.includes(key)) {
      zs.a[key] = val;
      zs.b[key] = val;
    } else if (fState.editSlot === 'a') {
      zs.a[key] = val;
    } else {
      zs.b[key] = val;
    }
    formsDirty = true;
    renderExplainPane();
    syncPresetHighlights();
  }

  function syncPresetHighlights() {
    const zone = currentZone();
    const curP = activeEditParams();
    formsParamsPane.querySelectorAll('.f-preset').forEach((btn) => {
      btn.setAttribute('aria-pressed', matchesPreset(zone, curP, btn.dataset.preset));
    });
  }

  function renderSliderRow(p, val, extraLabel) {
    const row = document.createElement('div');
    row.className = `f-slider-row kind-${p.kind}`;
    row.innerHTML =
      `<div class="f-slider-top">` +
      `<label class="f-slider-lbl" for="fp-${p.key}"><i class="f-dot ${p.kind}"></i>${p.label}${extraLabel || ''}</label>` +
      `<output class="f-slider-out" id="fp-${p.key}-o">${p.describe(val)}</output>` +
      `</div>` +
      `<input type="range" id="fp-${p.key}" min="${p.min}" max="${p.max}" step="${p.step || 1}" value="${val}">` +
      `<div class="f-ends"><span>${p.minLabel}</span><span>${p.maxLabel}</span></div>` +
      (p.hint ? `<div class="hint">${p.hint}</div>` : '');
    const inp = row.querySelector('input');
    const out = row.querySelector('output');
    inp.addEventListener('input', () => {
      const v = parseFloat(inp.value);
      out.textContent = p.describe(v);
      setParamValue(p.key, v);
    });
    return row;
  }

  function renderParamsPane() {
    const zone = currentZone();
    const zs = currentZS();
    const curP = activeEditParams();
    formsParamsPane.innerHTML = '';

    const zTitle = document.createElement('h3');
    zTitle.textContent = 'Зона тела';
    formsParamsPane.appendChild(zTitle);

    const zGrid = document.createElement('div');
    zGrid.className = 'f-zones';
    for (const z of anatomyZones) {
      const b = document.createElement('button');
      b.className = 'f-zone-btn';
      b.setAttribute('aria-pressed', z.id === zone.id);
      b.innerHTML = `<strong>${z.shortTitle}</strong><span>${z.subtitle}</span>`;
      b.onclick = () => {
        if (fState.zoneId === z.id) return;
        fState.zoneId = z.id;
        fState.viewId = fState.comparing ? z.defaultCompareView : 'split';
        snapFormsCamera(fState.viewId);
        renderFormsUI();
      };
      zGrid.appendChild(b);
    }
    formsParamsPane.appendChild(zGrid);

    if (fState.comparing) {
      const slotSeg = document.createElement('div');
      slotSeg.className = 'field';
      slotSeg.innerHTML =
        `<span class="lbl">Настройка фигуры (объём мышц общий)</span>` +
        `<div class="seg" role="group">` +
        `<button data-slot="a" aria-pressed="${fState.editSlot === 'a'}">Фигура А</button>` +
        `<button data-slot="b" aria-pressed="${fState.editSlot === 'b'}">Фигура Б</button>` +
        `</div>`;
      slotSeg.querySelectorAll('button').forEach((b) => {
        b.onclick = () => {
          fState.editSlot = b.dataset.slot;
          renderFormsUI();
          formsDirty = true;
        };
      });
      formsParamsPane.appendChild(slotSeg);
    }

    const prHead = document.createElement('div');
    prHead.className = 'sec-head';
    prHead.innerHTML = `<h3>Готовые типажи${fState.comparing ? ' (для ' + (fState.editSlot === 'a' ? 'А' : 'Б') + ')' : ''}</h3><button class="linkbtn" id="fPresetReset">Нейтральный</button>`;
    prHead.querySelector('#fPresetReset').onclick = () => applyPreset('neutral');
    formsParamsPane.appendChild(prHead);

    const prBox = document.createElement('div');
    prBox.className = 'f-presets';
    for (const pr of zone.presets) {
      const b = document.createElement('button');
      b.className = 'f-preset';
      b.dataset.preset = pr.id;
      b.textContent = pr.name;
      b.setAttribute('aria-pressed', matchesPreset(zone, curP, pr.id));
      b.onclick = () => applyPreset(pr.id);
      prBox.appendChild(b);
    }
    formsParamsPane.appendChild(prBox);

    if (fState.comparing) {
      for (const p of zone.params.filter((x) => zone.lockedMuscleKeys.includes(x.key))) {
        const box = document.createElement('div');
        box.className = 'f-shared-box';
        box.appendChild(renderSliderRow(p, zs.a[p.key] ?? p.defaultValue, ' · общий'));
        formsParamsPane.appendChild(box);
      }
    }

    const sHead = document.createElement('h3');
    sHead.textContent = fState.comparing
      ? `Кости и прикрепления (${fState.editSlot === 'a' ? 'Фигура А' : 'Фигура Б'})`
      : 'Кости, посадка и мышцы';
    formsParamsPane.appendChild(sHead);

    const paramsToShow = fState.comparing
      ? zone.params.filter((x) => !zone.lockedMuscleKeys.includes(x.key))
      : zone.params;
    for (const p of paramsToShow) {
      formsParamsPane.appendChild(renderSliderRow(p, curP[p.key] ?? p.defaultValue, ''));
    }

    const leg = document.createElement('div');
    leg.className = 'f-legend';
    leg.innerHTML =
      `<span><i class="f-dot bone"></i>Кость</span>` +
      `<span><i class="f-dot posture"></i>Наклон / посадка</span>` +
      `<span><i class="f-dot attachment"></i>Прикрепление</span>` +
      `<span><i class="f-dot muscle"></i>Мышца</span>`;
    formsParamsPane.appendChild(leg);
  }

  function applyPreset(presetId) {
    const zone = currentZone();
    const zs = currentZS();
    const next = presetParams(zone, presetId);
    if (!fState.comparing) {
      zs.single = next;
    } else {
      for (const k of zone.lockedMuscleKeys) next[k] = zs.a[k] ?? 50;
      if (fState.editSlot === 'a') zs.a = next;
      else zs.b = next;
    }
    formsDirty = true;
    renderFormsUI();
  }

  function renderExplainPane() {
    const zone = currentZone();
    const zs = currentZS();
    const insight = fState.comparing ? zone.explain(zs.a, zs.b) : zone.explain(zs.single);
    const metrics = zone.metrics(fState.comparing ? (fState.editSlot === 'a' ? zs.a : zs.b) : zs.single);

    const metricsHtml =
      `<div class="f-metrics">` +
      metrics
        .map(
          (m) =>
            `<div class="f-metric${m.num ? ' num' : ''}${m.tone ? ' tone-' + m.tone : ''}"><span>${m.label}</span><b>${m.value}</b></div>`,
        )
        .join('') +
      `</div>`;

    const bulletsHtml = insight.visualChanges.length
      ? `<h3>Что меняется визуально</h3><ul class="f-bullets">${insight.visualChanges.map((x) => `<li>${x}</li>`).join('')}</ul>`
      : '';

    formsExplainPane.innerHTML =
      metricsHtml +
      `<p class="f-summary">${insight.summary}</p>` +
      bulletsHtml +
      `<div class="f-card"><h4>Кость (не меняется)</h4><ul>${insight.boneFactors.map((x) => `<li>${x}</li>`).join('')}</ul></div>` +
      `<div class="f-card train"><h4>Мышца (что реально менять в зале)</h4><ul>${insight.muscleFocus.map((x) => `<li>${x}</li>`).join('')}</ul></div>`;
  }

  function renderFormsUI() {
    const zone = currentZone();
    formsTitle.textContent = `Анатомия и формы · ${zone.shortTitle}`;
    formsMeta.textContent = zone.description;
    renderViewButtons();
    renderParamsPane();
    renderExplainPane();

    formsLayerSeg.querySelectorAll('button').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.layer === fState.layer);
    });
    formsCmpSeg.querySelectorAll('button').forEach((b) => {
      b.setAttribute('aria-pressed', (b.dataset.cmp === 'compare') === fState.comparing);
    });
    formsLabelsBtn.style.display = fState.layer === 'xray' && !fState.comparing ? '' : 'none';
    formsLabelsBtn.setAttribute('aria-pressed', fState.showLabels);
    formsDirty = true;
  }

  /* ================= 9. Переключение режимов и обработчики событий ================= */

  function setAppMode(mode) {
    const on = mode === 'forms';
    if (fState.active === on) return;
    fState.active = on;
    appEl.classList.toggle('forms-mode', on);
    modeSwitch.querySelectorAll('button').forEach((b) => {
      b.setAttribute('aria-selected', b.dataset.mode === mode);
    });

    HOST.setExerciseVisible(!on);
    formsGroup.visible = on;

    if (on) {
      if (isPhone()) {
        fState.openL = false;
        fState.openR = false;
      } else {
        fState.openL = true;
        fState.openR = (stage.clientWidth || window.innerWidth) >= 1200;
      }
      syncFormsDrawers();
      renderFormsUI();
      snapFormsCamera(fState.comparing ? currentZone().defaultCompareView : 'split');
      requestAnimationFrame(() => { syncFormsDrawers(); formsDirty = true; });
    } else {
      controls.enabled = true;
      hideBoneTags();
      formsSplitUi.innerHTML = '';
      syncFormsDrawers();
    }
  }

  modeSwitch.querySelectorAll('button').forEach((b) => {
    b.onclick = () => setAppMode(b.dataset.mode);
  });

  formsLayerSeg.querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      fState.layer = b.dataset.layer;
      renderFormsUI();
    };
  });

  formsCmpSeg.querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      const nextCmp = b.dataset.cmp === 'compare';
      if (fState.comparing === nextCmp) return;
      fState.comparing = nextCmp;
      const zone = currentZone();
      fState.viewId = nextCmp ? zone.defaultCompareView : 'split';
      snapFormsCamera(fState.viewId);
      renderFormsUI();
    };
  });

  formsLabelsBtn.onclick = () => {
    fState.showLabels = !fState.showLabels;
    formsLabelsBtn.setAttribute('aria-pressed', fState.showLabels);
    formsDirty = true;
  };

  formsResetBtn.onclick = () => {
    const zone = currentZone();
    const zs = currentZS();
    if (!fState.comparing) {
      zs.single = neutralParams(zone);
    } else {
      zs.a = presetParams(zone, zone.defaultCompare[0]);
      zs.b = presetParams(zone, zone.defaultCompare[1]);
    }
    snapFormsCamera(fState.comparing ? zone.defaultCompareView : 'split');
    renderFormsUI();
  };

  document.querySelectorAll('[data-fpane]').forEach((b) => {
    b.onclick = () => {
      const kind = b.dataset.fpane;
      if (kind === 'params') {
        fState.openL = !fState.openL;
        if (isSingleDrawerWidth() && fState.openL) fState.openR = false;
      } else {
        fState.openR = !fState.openR;
        if (isSingleDrawerWidth() && fState.openR) fState.openL = false;
      }
      syncFormsDrawers();
    };
  });

  document.querySelectorAll('[data-fclose]').forEach((b) => {
    b.onclick = () => {
      if (b.dataset.fclose === 'L') fState.openL = false;
      else fState.openR = false;
      syncFormsDrawers();
    };
  });

  window.addEventListener('pm:skel-ready', () => {
    rigA.syncSkeleton();
    rigB.syncSkeleton();
    formsDirty = true;
  });
  window.addEventListener('pm:head-ready', () => {
    rigA.syncHead();
    rigB.syncHead();
    formsDirty = true;
  });

  function syncThemeColors() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark' ||
      (document.documentElement.getAttribute('data-theme') !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    FMAT.shellSkin.color.setHex(dark ? 0x9b8270 : 0xc8a48c);
    FMAT.shellXray.color.setHex(dark ? 0x7cb0e0 : 0x5c85ad);
    FMAT.bone.color.setHex(dark ? 0xf2e8d2 : 0xf0e6d0);
    FMAT.datum.color.setHex(dark ? 0x7c8b94 : 0x7a848a);
    formsDirty = true;
  }
  syncThemeColors();

  window.__pmFormsHook = {
    get active() { return fState.active; },
    render: () => renderForms(),
    onResize: () => {
      if (!fState.active) return;
      syncFormsDrawers();
      formsDirty = true;
    },
    onTheme: () => syncThemeColors(),
    setMode: setAppMode,
    state: fState,
  };

  try {
    const qp = new URLSearchParams(location.search);
    if (qp.get('zone') && anatomyZones.some((z) => z.id === qp.get('zone'))) {
      fState.zoneId = qp.get('zone');
    }
    if (qp.get('mode') === 'forms') {
      setTimeout(() => setAppMode('forms'), 0);
    }
  } catch (_) {}
})();
