/* ============================================================================
   «Анатомия и формы» — модульный 3D-симулятор для «Плечо силы 3D»
   Использует реальные 3D-кости OpenSim (skeleton.bin), 3D-мышцы (muscles.js)
   и процедурный силуэт с шейдером Френеля.
   Реестр зон: window.anatomyZones (легко добавлять спину, грудь, руки, икры).
   ============================================================================ */
(function () {
  'use strict';

  const HOST = window.__pmFormsHost;
  if (!HOST) return;

  const {
    THREE, renderer, scene, camera, controls, stage, tagsEl,
    SKEL, MDEF, MREF, BODY, MAT, segFrames, segMatrix, mPath, drawMuscle,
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
      secondary: /^(glute_med|glute_min|tfl|hamstrings_)/,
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
    shortMetric: (p) => {
      const s = computeGluteStats(p);
      return `Т/Б ${s.whr.toFixed(2)}`;
    },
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
    shortMetric: (p) => {
      const s = computeShoulderStats(p);
      return `V ${s.vRatio.toFixed(2)}`;
    },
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

  /* ================= 2. 3D-материалы (Френель-силуэт, кости, мышцы) ================= */

  function makeShellMaterial(hex, alphaCenter, alphaRim) {
    const mat = new THREE.MeshStandardMaterial({
      color: hex,
      roughness: 0.62,
      metalness: 0.02,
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

  function makeFormsMuscleMaterial(opacity) {
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.52,
      metalness: 0.0,
      transparent: opacity < 0.99,
      opacity,
      depthWrite: opacity >= 0.99,
    });
    const u = {
      uMus: { value: new THREE.Color(0x9a413b) },
      uTend: { value: new THREE.Color(0xcbd1d8) },
      uHot: { value: new THREE.Color(0xdd3e2c) },
      uGlow: { value: new THREE.Color(0xff5a3c) },
    };
    mat.userData.u = u;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader =
        'attribute float act;\nattribute float tend;\nattribute vec2 muv;\nvarying float vAct;\nvarying float vTend;\nvarying vec2 vMU;\n' +
        sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvAct=act;vTend=tend;vMU=muv;');
      sh.fragmentShader =
        'uniform vec3 uMus;\nuniform vec3 uTend;\nuniform vec3 uHot;\nuniform vec3 uGlow;\nvarying float vAct;\nvarying float vTend;\nvarying vec2 vMU;\n' +
        sh.fragmentShader
          .replace(
            '#include <color_fragment>',
            '#include <color_fragment>\nfloat fib=.9+.1*sin(vMU.x*6.2832*16.+sin(vMU.y*23.)*.8);\nvec3 mus=mix(uMus,uHot,smoothstep(0.,1.,vAct))*fib;\ndiffuseColor.rgb*=mix(mus,uTend,vTend);',
          )
          .replace(
            '#include <emissivemap_fragment>',
            '#include <emissivemap_fragment>\ntotalEmissiveRadiance+=uGlow*.28*vAct*vAct*(1.-vTend);',
          );
    };
    return mat;
  }

  const FMAT = {
    bone: new THREE.MeshStandardMaterial({ color: 0xefe5ce, roughness: 0.48, metalness: 0.02, side: THREE.DoubleSide }),
    shellSkin: makeShellMaterial(0xc8a48c, 0.16, 0.62),
    shellXray: makeShellMaterial(0x7ca2c4, 0.04, 0.42),
    muscSolid: makeFormsMuscleMaterial(1.0),
    muscGhost: makeFormsMuscleMaterial(0.22),
    pin: new THREE.MeshBasicMaterial({ color: 0xe63d2f, depthTest: false }),
    pinRing: new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }),
    datum: new THREE.LineBasicMaterial({ color: 0x808a90, transparent: true, opacity: 0.34 }),
    datumAccent: new THREE.LineBasicMaterial({ color: 0xd94336, transparent: true, opacity: 0.44 }),
  };

  // Keep visible superficial/structural muscles (~58 muscles per side) for fast crisp 3D morphing
  const KEEP_MUSCLE = /^(glute_|tfl$|hamstrings_|quads_|adductor_(longus|magnus_isch|gracilis)|sartorius$|calf_gastroc|calf_soleus|shin_tibialis_anterior|es_iliocostalis|es_longissimus|rectus_abdominis|ext_oblique_|lat_dorsi_|pec_major_|deltoid_|trap_|teres_major|infraspinatus|biceps_|triceps_|brachialis|brachioradialis)/;
  const FORMS_MDEF = MDEF.filter((m) => KEEP_MUSCLE.test(m.id));
  const MNR = 12;
  const MNL = 22;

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

  /* ================= 4. 3D-риг человека (кости + мышцы + силуэт + пины) ================= */

  const PIN_GEO = new THREE.SphereGeometry(0.010, 14, 10);
  const RING_GEO = new THREE.SphereGeometry(0.014, 14, 10);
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
      this.pins = [];
      this.callouts = [];
      this.headMesh = null;

      this._buildMuscles();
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
          const wRef = (Array.isArray(m.w) ? Math.max(...m.w) : m.w) / 0.05;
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

    _buildShell() {
      // 1. Continuous torso + pelvis + glutes + neck loft
      this.torsoRings = 56;
      this.torsoSegs = 48;
      this.torsoGeo = createLoftGeometry(this.torsoRings, this.torsoSegs);
      this.torsoMesh = new THREE.Mesh(this.torsoGeo, FMAT.shellSkin);
      this.torsoMesh.renderOrder = 3;
      this.shellGroup.add(this.torsoMesh);

      // 2. Paired legs (thigh -> knee -> ankle)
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

      // 3. Paired arms + deltoid cap (acromion -> deltoid -> biceps/triceps -> forearm)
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

      // 4. Fallback sculpted head (replaced cleanly when head2.bin loads)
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
      // Subtle 3D horizontal reference rings around figure at fixed neutral landmark heights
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

      // 1. Standing anatomical dimensions (meters)
      const H = 1.76;
      const ah = 0.08;
      const shankL = 0.43;
      const thighL = 0.435;
      const hipY = ah + shankL + thighL; // 0.945 m
      const trunkL = 0.505;
      const shY0 = hipY + trunkL; // 1.450 m
      const headY = shY0 + 0.215;

      // Pelvis width & height
      const hipHalfW0 = 0.090;
      const hipHalfW = hipHalfW0 * (1 + g.tW * 0.24);
      const pelvisZScale = (hipHalfW / hipHalfW0) * (1 + g.tW * 0.08);
      const pelvisVertScale = 1 + g.tH * 0.28;

      // Anterior pelvic tilt (around +Z by -tiltRad: top -> +X front, sacrum -> -X back & +Y up)
      const tiltDeg = lerp(4, 28, gp.lumbarLordosis / 100);
      const tiltRad = tiltDeg * D;
      const qApt = new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -tiltRad);

      // Ribcage width & depth
      const ribZScale = 1 + sh.tRC * 0.24;
      const ribXScale = 1 + sh.tRC * 0.25;

      // Clavicle length & frontal slope angle
      const clavScale = 1 + sh.tCL * 0.28;
      const clavRad = lerp(-13, 13, sp.clavicleAngle / 100) * D;
      const clavDx0 = 0.017;
      const clavDz0 = 0.139;
      const dxAcrom = (clavDx0 * Math.cos(clavRad) + clavDz0 * clavScale * Math.sin(clavRad)) - clavDx0;
      const dzAcrom = (-clavDx0 * Math.sin(clavRad) + clavDz0 * clavScale * Math.cos(clavRad)) - clavDz0;

      const shY = shY0 + dxAcrom;
      const ribOuterZ = 0.132 * ribZScale;
      const shHalfW = Math.max(0.186 + dzAcrom, ribOuterZ + 0.036);
      const uaL = 0.318;
      const faL = 0.275;

      // Relaxed athletic standing pose P
      const armOut = Math.max(0.028, (ribOuterZ + 0.044) - shHalfW);
      const P = {
        hipMid: V(0, hipY, 0),
        shMid: V(0, shY0, 0),
        head: V(0.012, headY, 0),
      };
      for (const [s, k] of [['L', 1], ['R', -1]]) {
        const footZ = Math.max(0.082, hipHalfW * 0.96);
        P['ankle' + s] = V(0, ah, footZ * k);
        P['knee' + s] = V(0.008, ah + shankL, hipHalfW * 0.98 * k);
        P['hip' + s] = V(0, hipY, hipHalfW * k);
        P['heel' + s] = V(-0.055, 0, footZ * k);
        P['toe' + s] = V(0.185, 0, footZ * k);
        P['sh' + s] = V(-0.008, shY, shHalfW * k);
        P['el' + s] = V(-0.014, shY - uaL, (shHalfW + armOut) * k);
        P['ha' + s] = V(0.018, shY - uaL - faL, (shHalfW + armOut + 0.015) * k);
      }

      const pose = { P, u: V(0, 1, 0), front: V(1, 0, 0) };
      const fr = { L: this._makeFrames(pose, 'L', hipHalfW, shHalfW, trunkL, thighL, shankL, uaL, faL), R: this._makeFrames(pose, 'R', hipHalfW, shHalfW, trunkL, thighL, shankL, uaL, faL) };

      // 2. Update real OpenSim 3D Skeleton meshes!
      const SKREF = {
        trunk: MREF.trunk, spine: MREF.trunk, pelvis: MREF.trunk, hipj: MREF.trunk,
        thigh: MREF.thigh, shank: MREF.shank, foot: MREF.foot, ua: MREF.ua, fa: MREF.fa,
      };
      const mTmpA = new THREE.Matrix4();
      const mTmpB = new THREE.Matrix4();
      const mApt = new THREE.Matrix4().makeTranslation(0, hipY, 0)
        .multiply(new THREE.Matrix4().makeRotationFromQuaternion(qApt))
        .multiply(new THREE.Matrix4().makeTranslation(0, -hipY, 0));

      // Sacrum shift parameters in pelvis frame
      const sacrumUp = g.tSH * 0.032 + g.tH * 0.022;
      const sacrumBack = g.tSP * 0.030;
      const sacrumPitch = g.tSP * 12 * D;

      // Deform real OpenSim spine lumbar region smoothly with anterior pelvic tilt / lordosis!
      if (this.spineMesh && this.spineOrig) {
        const posArr = this.spineMesh.geometry.attributes.position.array;
        const orig = this.spineOrig;
        const lordArch = lerp(-0.006, 0.044, gp.lumbarLordosis / 100);
        // S1 top shifts slightly backward/forward with tilt & sacrum projection
        const s1ShiftY = -sacrumBack * 0.35 + Math.sin(tiltRad) * 0.055;
        for (let i = 0; i < orig.length; i += 3) {
          const ox = orig[i];
          const oy = orig[i + 1];
          const oz = orig[i + 2];
          let dy = 0;
          if (ox < 0.40) {
            const u = clamp((ox - 0.142) / (0.39 - 0.142), 0, 1);
            dy = lordArch * Math.sin(u * Math.PI) + s1ShiftY * (1 - u) * (1 - u);
          }
          posArr[i] = ox;
          posArr[i + 1] = oy + dy;
          posArr[i + 2] = oz;
        }
        this.spineMesh.geometry.attributes.position.needsUpdate = true;
        this.spineMesh.geometry.computeVertexNormals();
      }

      const scPivot = V(0.525, 0.015, 0.014);
      const dyStern = (ribXScale - 1) * 0.050;
      const dyScapBack = (ribXScale - 1) * -0.045;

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
        } else if (p.name === 'pelvis') {
          // Pelvis wing: scale vertically above acetabulum & flare laterally keeping symphysis docked at z=0
          const Fp = { ...F.hipj, sa: 1, sl: 1, L: MREF.trunk };
          segMatrix(Fp, MREF.trunk, m.matrix, 0);
          const symKeep = 0.088 * pelvisZScale - hipHalfW;
          mTmpA.makeTranslation(0, 0, symKeep).multiply(mTmpB.makeScale(pelvisVertScale, 1 + g.tW * 0.06, pelvisZScale));
          m.matrix.multiply(mTmpA);
          m.matrix.premultiply(mApt);
        } else if (p.name === 'sacrum') {
          const Fs = { ...F.pelvis, sa: 1, sl: 1 + g.tW * 0.14, L: MREF.trunk };
          segMatrix(Fs, MREF.trunk, m.matrix, 0);
          // Shift sacrum vertically & posteriorly, then tilt around its top S1
          mTmpA.makeTranslation(sacrumUp, -sacrumBack, 0);
          mTmpB.makeTranslation(0.15, -0.05, 0)
            .multiply(new THREE.Matrix4().makeRotationZ(-sacrumPitch))
            .multiply(new THREE.Matrix4().makeTranslation(-0.15, 0.05, 0));
          m.matrix.multiply(mTmpA).multiply(mTmpB);
          m.matrix.premultiply(mApt);
        } else if (p.name === 'ribs') {
          const Fr = { ...F.spine, sa: 1, sl: 1 };
          segMatrix(Fr, MREF.trunk, m.matrix, 0);
          // Anchor posterior ribs near spine (y = -0.06), expand width (z) & AP depth (y)
          mTmpA.makeTranslation(0, -0.058, 0)
            .multiply(mTmpB.makeScale(1, ribXScale, ribZScale))
            .multiply(new THREE.Matrix4().makeTranslation(0, 0.058, 0));
          m.matrix.multiply(mTmpA);
        } else if (p.name === 'clavicle') {
          const Fc = { ...F.trunk, sa: 1, sl: 1 };
          segMatrix(Fc, MREF.trunk, m.matrix, 0);
          // Pivot at sternoclavicular joint, scale length along z, rotate angle in frontal plane (x-z)
          mTmpA.makeTranslation(scPivot.x, scPivot.y + dyStern, scPivot.z)
            .multiply(new THREE.Matrix4().makeRotationY(clavRad))
            .multiply(mTmpB.makeScale(1, 1, clavScale))
            .multiply(new THREE.Matrix4().makeTranslation(-scPivot.x, -scPivot.y, -scPivot.z));
          m.matrix.multiply(mTmpA);
        } else if (p.name === 'scapula') {
          const Fsc = { ...F.trunk, sa: 1, sl: 1 };
          segMatrix(Fsc, MREF.trunk, m.matrix, 0);
          const extraZ = Math.max(0, shHalfW - (0.186 + dzAcrom));
          mTmpA.makeTranslation(dxAcrom, dyScapBack, dzAcrom + extraZ);
          m.matrix.multiply(mTmpA);
        } else if (p.name === 'femur') {
          // Drop/flare greater trochanter slightly with pelvisHeight so crest-trochanter gap opens dramatically!
          const Ff = { ...F.thigh, sl: F.thigh.sl * (1 + g.tH * 0.12 + g.tW * 0.05) };
          segMatrix(Ff, MREF.thigh, m.matrix, 0);
        } else {
          segMatrix(F[p.seg], SKREF[p.seg], m.matrix, p.ankle ? ah : 0);
        }
        m.matrixWorldNeedsUpdate = true;
      }

      // 3. Update real OpenSim 3D Muscles with bone-coupled origins & slider-driven insertions/volumes!
      this._update3DMuscles(zoneId, pose, fr, {
        g, sh, qApt, hipY, hipHalfW, shHalfW, shY, shY0, dxAcrom, dzAcrom, dyStern, dyScapBack,
        ribXScale, ribZScale, pelvisVertScale, pelvisZScale, sacrumUp, sacrumBack, gp, sp,
      });

      // 4. Update sculpted Fresnel outer body silhouette shell!
      this._updateShell({
        g, sh, hipY, shY, shY0, headY, hipHalfW, shHalfW, thighL, shankL, ah, uaL, faL,
        tiltRad, ribXScale, ribZScale, pelvisVertScale, sacrumUp, sacrumBack, dxAcrom, P, gp, sp,
      });

      // 5. Update 3D attachment landmark pins & callout anchors (for X-ray mode!)
      this._updatePinsAndCallouts(zoneId, {
        g, sh, hipY, shY, shY0, hipHalfW, shHalfW, qApt, tiltRad, pelvisVertScale, pelvisZScale,
        sacrumUp, sacrumBack, ribXScale, ribZScale, dxAcrom, dyStern, P, gp, sp,
      });

      // 6. Position horizontal datum reference rings cleanly for the active zone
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
      fr.trunk = mk(P.hipMid, u.clone(), f.clone(), trunkL, MREF.trunk, true, shHalfW / (MREF.sw / 2));
      fr.pelvis = mk(P.hipMid, u.clone(), f.clone(), trunkL, MREF.trunk, true, hipHalfW / (MREF.hw / 2));
      fr.spine = mk(P.hipMid, u.clone(), f.clone(), trunkL, MREF.trunk, true, trunkL / MREF.trunk);
      const kp = hipHalfW / (MREF.hw / 2);
      fr.hipj = mk(P['hip' + s], u.clone(), f.clone(), MREF.trunk * kp, MREF.trunk, true, kp);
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

    _makeCores(s, P, ctx) {
      // Ellipsoid & bone cores so muscles drape cleanly without sinking into the pelvis/ribcage
      const c = [];
      const hipC = V(0, ctx.hipY + 0.01, 0);
      c.push({ e: true, p: hipC, q: ctx.qApt, qi: ctx.qApt.clone().invert(), r: V(0.095, 0.11 * ctx.pelvisVertScale, 0.145 * ctx.pelvisZScale), tag: ['trunk', 'pelvis', 'spine', 'hipj'] });
      const waistC = V(0.015 + Math.max(0, ctx.g.tL * 0.025), ctx.hipY + 0.16, 0);
      const idQ = new THREE.Quaternion();
      c.push({ e: true, p: waistC, q: idQ, qi: idQ, r: V(0.088 * (0.75 + 0.25 * ctx.ribXScale), 0.14, 0.115 * (0.65 + 0.35 * ctx.ribZScale)), tag: ['trunk', 'pelvis', 'spine', 'hipj'] });
      const ribC = V(0.01 + ctx.dyStern * 0.5, ctx.hipY + 0.34, 0);
      c.push({ e: true, p: ribC, q: idQ, qi: idQ, r: V(0.102 * ctx.ribXScale, 0.17, 0.138 * ctx.ribZScale), tag: ['trunk', 'pelvis', 'spine', 'hipj'] });

      const cap = (a, b, r0, r1, tag) => c.push({ e: false, a: P[a], b: P[b], r0, r1, tag });
      cap('hip' + s, 'knee' + s, 0.048, 0.032, ['thigh', 'patella']);
      cap('knee' + s, 'ankle' + s, 0.030, 0.020, ['shank', 'foot', 'patella']);
      cap('sh' + s, 'el' + s, 0.028, 0.022, ['ua']);
      cap('el' + s, 'ha' + s, 0.022, 0.015, ['fa']);
      cap('sh' + s, 'sh' + s, 0.040, 0.040, ['ua', 'trunk']);
      cap('knee' + s, 'knee' + s, 0.042, 0.042, ['thigh', 'shank', 'patella']);
      return c;
    }

    _update3DMuscles(zoneId, pose, fr, ctx) {
      const zone = zoneId === 'glutes' ? glutesZone : shouldersZone;
      const gVol = lerp(0.55, 1.72, ctx.gp.gluteVolume / 100);
      const gMedVol = lerp(0.70, 1.38, ctx.gp.gluteVolume / 100);
      const dVol = lerp(0.55, 1.75, ctx.sp.deltVolume / 100);
      const dBall = ctx.sh.tDA < 0 ? 1 + (-ctx.sh.tDA) * 0.24 : 1;
      const trVol = lerp(0.62, 1.52, ctx.sp.trapsHeight / 100);
      const lordArch = lerp(-0.006, 0.044, ctx.gp.lumbarLordosis / 100);
      const hipPivot = V(0, ctx.hipY, 0);

      for (const s of ['L', 'R']) {
        const kSide = s === 'L' ? 1 : -1;
        const F = fr[s];
        const cores = this._makeCores(s, pose.P, ctx);

        FORMS_MDEF.forEach((m, idx) => {
          const mesh = this.muscMeshes[s][idx];
          const sgSet = new Set(m.path.map((pt) => pt[0]));
          if (sgSet.has('ua') || sgSet.has('fa') || sgSet.has('thigh')) sgSet.add('trunk');
          const mCores = cores.filter((c) => c.tag.some((t) => sgSet.has(t)));

          // Clone base path points and apply exact anatomical morphing
          const isGluteMax = /^glute_max/.test(m.id);
          const isGluteMed = /^glute_(med|min)/.test(m.id);
          const isDelt = /^deltoid_/.test(m.id);
          const isTrap = /^trap_/.test(m.id);
          const isRibMusc = /^(pec_major|lat_dorsi|rectus_abdominis|ext_oblique|es_)/.test(m.id);

          let modM = m;
          // Modify femoral insertion for gluteAttachment, or humeral insertion for deltAttachment
          if (isGluteMax || isDelt || isTrap) {
            const newPath = m.path.map((pt, pi) => {
              const copy = pt.slice();
              if (isGluteMax && copy[0] === 'thigh') {
                copy[1] = clamp(copy[1] + ctx.g.tA * 0.13, 0.04, 0.42);
              }
              if (isDelt && copy[0] === 'ua') {
                if (pi === m.path.length - 1) {
                  copy[1] = clamp(0.41 + ctx.sh.tDA * 0.16, 0.23, 0.58);
                } else if (copy[1] > 0.05) {
                  copy[1] = clamp(copy[1] + ctx.sh.tDA * 0.08, 0.06, 0.42);
                }
              }
              if (isTrap && (m.id === 'trap_upper' || m.id === 'trap_clavicular') && pi === 0) {
                // Keep cervical origin cleanly on the posterior neck (below skull base, never protruding under chin!)
                copy[1] = clamp(copy[1] + ctx.sh.tTR * 0.045, 0.98, 1.15);
                copy[2] = Math.min(copy[2], -0.032);
              }
              return copy;
            });
            modM = { ...m, path: newPath };
          }

          // Compute 3D world path
          const pts = mPath(F, modM);

          // Apply 3D skeletal morph offsets to path vertices
          for (let j = 0; j < pts.length; j++) {
            const pt = pts[j];
            const seg = pts.sg ? pts.sg[j] : modM.path[Math.min(j, modM.path.length - 1)][0];

            // Pelvic tilt + pelvis height + sacrum projection on pelvis/hipj points
            if (seg === 'pelvis' || seg === 'hipj') {
              const relY = pt.y - ctx.hipY;
              if (relY > 0) pt.y = ctx.hipY + relY * ctx.pelvisVertScale;
              if (isGluteMax) {
                pt.x -= ctx.sacrumBack * 1.15;
                pt.y += ctx.sacrumUp * 0.9;
                // Push belly outward cleanly with gluteVolume so real 3D silhouette swells
                if (j > 0 && j < pts.length - 1) {
                  pt.x -= (gVol - 1) * 0.032;
                  pt.z += kSide * (gVol - 1) * 0.014;
                }
              }
              pt.sub(hipPivot).applyQuaternion(ctx.qApt).add(hipPivot);
            }

            // Lumbar curve & ribcage width on trunk/spine muscles
            if (isRibMusc && (seg === 'spine' || seg === 'trunk')) {
              const u = clamp((pt.y - (ctx.hipY + 0.08)) / 0.24, 0, 1);
              if (pt.y < ctx.hipY + 0.34) {
                pt.x += lordArch * Math.sin(u * Math.PI) * 0.75;
              }
              const isAbs = m.id === 'rectus_abdominis';
              pt.z *= isAbs ? (0.72 + 0.28 * ctx.ribZScale) : (0.28 + 0.72 * ctx.ribZScale);
              if (pt.x > 0) pt.x *= 0.25 + 0.75 * ctx.ribXScale;
              else pt.x *= 0.45 + 0.55 * ctx.ribXScale;
            }

            // Deltoid & trapezius origin follow clavicle angle/length & traps height
            if ((isDelt || isTrap) && seg === 'trunk') {
              pt.y += ctx.dxAcrom;
            }
            if (isTrap && (m.id === 'trap_upper' || m.id === 'trap_clavicular')) {
              if (j > 0 && j < pts.length - 1) {
                pt.y += ctx.sh.tTR * 0.036;
              }
              pt.x = Math.min(pt.x, -0.012);
            }
            if (isDelt && j > 0 && j < pts.length - 1) {
              pt.z += kSide * (dVol - 1) * 0.016 * dBall;
            }
          }

          // Muscle thickness & width scaling (strictly driven by volume sliders!)
          let wMul = 1;
          let thMul = 1;
          if (isGluteMax) {
            wMul = lerp(0.82, 1.24, ctx.gp.gluteVolume / 100);
            thMul = gVol;
          } else if (isGluteMed) {
            wMul = lerp(0.86, 1.18, ctx.gp.gluteVolume / 100);
            thMul = gMedVol;
          } else if (isDelt) {
            wMul = lerp(0.80, 1.30, ctx.sp.deltVolume / 100) * dBall;
            thMul = dVol * dBall;
          } else if (isTrap) {
            wMul = lerp(0.85, 1.25, ctx.sp.trapsHeight / 100);
            thMul = trVol;
          }

          const scaledM = (wMul !== 1 || thMul !== 1)
            ? {
                ...modM,
                w: Array.isArray(modM.w) ? modM.w.map((v) => v * wMul) : modM.w * wMul,
                th: modM.th * thMul,
              }
            : modM;

          const L = this._pathLen(pts);
          const rest = { L, tp: scaledM.belly[0] * L, td: (1 - scaledM.belly[1]) * L };
          const isPrimary = zone.highlightMuscles.primary.test(m.id);
          const isSecondary = zone.highlightMuscles.secondary.test(m.id);
          const act = isPrimary ? 0.62 : isSecondary ? 0.26 : 0.05;

          this._drawMuscleCustom(mesh, pts, { m: scaledM, act, stretch: 1 }, rest, mCores, F.shank);
        });
      }
    }

    _pathLen(pts) {
      let L = 0;
      for (let i = 1; i < pts.length; i++) L += pts[i].distanceTo(pts[i - 1]);
      return L || 1e-4;
    }

    _drawMuscleCustom(mesh, pts, st, rest, cores, shank) {
      // Uses exact ribbon geometry logic matching index.html's drawMuscle, tuned for MNR=12, MNL=22
      const m = st.m;
      const g = mesh.geometry;
      const pos = g.attributes.position.array;
      const nor = g.attributes.normal.array;
      const actArr = g.attributes.act.array;
      const tendArr = g.attributes.tend.array;

      // Chaikin smooth + resample
      let a = pts.map((p) => p.clone());
      for (let it = 0; it < 2 && a.length > 2; it++) {
        const b = [a[0]];
        for (let i = 0; i + 1 < a.length; i++) {
          const p = a[i];
          const q = a[i + 1];
          if (i > 0) b.push(p.clone().lerp(q, 0.25));
          if (i < a.length - 2) b.push(p.clone().lerp(q, 0.75));
        }
        b.push(a[a.length - 1]);
        a = b;
      }
      const cum = [0];
      for (let i = 1; i < a.length; i++) cum.push(cum[i - 1] + a[i].distanceTo(a[i - 1]));
      const L = cum[cum.length - 1] || 1e-6;
      const cs = [];
      let ki = 0;
      for (let j = 0; j <= MNL; j++) {
        const s = (j / MNL) * L;
        while (ki < a.length - 2 && cum[ki + 1] < s) ki++;
        const t = (s - cum[ki]) / (cum[ki + 1] - cum[ki] || 1e-9);
        cs.push(a[ki].clone().lerp(a[ki + 1], clamp(t, 0, 1)));
      }

      const b0 = clamp(rest.tp / L, 0, 0.45);
      const b1 = clamp(1 - rest.td / L, b0 + 0.1, 1);
      const fan = Array.isArray(m.w);
      const hit = { d: 0, s: V(0, 0, 0), n: V(0, 0, 0), f: V(0, 0, 0), k: null };
      const ro = [];
      const hd = new Float32Array(MNL + 1);
      const hs = [];
      for (let j = 0; j <= MNL; j++) {
        HOST.coreHit(cs[j], cores, hit);
        ro.push((fan ? hit.f : hit.n).clone());
        hd[j] = hit.d;
        hs.push(hit.s.clone());
      }
      const smoothedO = [];
      for (let j = 0; j <= MNL; j++) {
        const o = V(0, 0, 0);
        for (let q = -2; q <= 2; q++) o.add(ro[clamp(j + q, 0, MNL)]);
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

        const inB = s > b0 && s < b1 ? Math.pow(Math.sin((Math.PI * (s - b0)) / (b1 - b0)), 0.5) : 0;
        const tt = Math.min(m.th * 0.25, 0.004);
        let hw;
        if (fan) {
          const [w0, wm, w1] = m.w;
          const wc = 2 * wm - (w0 + w1) / 2;
          const fw = Math.max(0.004, ((1 - s) * (1 - s) * w0 + 2 * s * (1 - s) * wc + s * s * w1) / 2);
          hw = lerp(m.apo ? fw * m.apo : Math.min(fw, 0.006), fw, smoothstep(0, 0.35, inB) + ((s <= b0 && b0 < 0.02) || (s >= b1 && b1 > 0.98) ? 1 : 0));
        } else {
          hw = lerp(m.apo ? (m.w / 2) * m.apo : Math.min(m.w * 0.3, 0.012) / 2, m.w / 2, inB);
        }
        const ht = lerp(tt, m.th / 2, inB);
        ctr.copy(hd[j] > 0 ? cs[j] : hs[j]).addScaledVector(out, (hd[j] > 0 ? ht * 0.5 : ht) + 0.003);
        const td = 1 - smoothstep(0, 0.25, inB);

        for (let i = 0; i <= MNR; i++) {
          const ang = (i / MNR) * Math.PI * 2;
          const co = Math.cos(ang);
          const si = Math.sin(ang);
          const v = j * (MNR + 1) + i;
          vv.copy(ctr).addScaledVector(out, ht * co).addScaledVector(side, hw * si);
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
          actArr[v] = st.act;
          tendArr[v] = td;
        }
      }
      g.attributes.position.needsUpdate = true;
      g.attributes.normal.needsUpdate = true;
      g.attributes.act.needsUpdate = true;
      g.attributes.tend.needsUpdate = true;
    }

    _updateShell(c) {
      const { g, sh, hipY, shY, shY0, headY, hipHalfW, shHalfW, tiltRad, ribXScale, ribZScale, pelvisVertScale, sacrumBack, sacrumUp, dxAcrom, P, gp, sp } = c;

      // ---- 1. Continuous lofted torso + pelvis + glutes + traps + neck ----
      const R = this.torsoRings;
      const S = this.torsoSegs;
      const pos = this.torsoGeo.attributes.position.array;

      const yMin = hipY - 0.135; // just below subgluteal fold
      const yMax = shY0 + 0.135; // upper neck
      const crestY = hipY + 0.125 * pelvisVertScale;
      const trochY = hipY - 0.018 - g.tH * 0.022;
      const waistY = Math.max(crestY + 0.075, hipY + 0.215);
      const ribY = hipY + 0.36;
      const chestY = hipY + 0.43;

      // Key anatomical silhouette widths/depths driven directly by bone + muscle params
      const crestLat = hipHalfW + 0.068 * (1 + g.tW * 0.16) + g.tV * 0.008;
      const trochLat = hipHalfW + 0.078 * (1 + g.tW * 0.10) + g.tV * 0.017 + g.tA * 0.006;
      const dipGap = crestY - trochY;
      const dipStrength = clamp((dipGap - 0.095) / 0.11, 0, 1) * clamp(0.036 - g.tV * 0.006 - g.tA * 0.003, 0.005, 0.040);
      const waistLat = 0.126 * (0.55 + 0.45 * ribZScale) + g.tW * 0.004 - g.tL * 0.004;
      const ribLat = 0.156 * ribZScale;
      const shShoulderLat = Math.max(shHalfW - 0.010, ribLat + 0.018);

      // Posterior glute bulge hugging the real 3D OpenSim gluteus maximus cleanly!
      const glutePeakY = hipY + 0.012 + g.tSH * 0.022 + Math.sin(tiltRad) * 0.024 - g.tA * 0.014;
      const gluteBackExtra =
        0.026 +
        (gp.gluteVolume / 100) * 0.042 +
        sacrumBack * 0.90 +
        Math.sin(tiltRad) * 0.045;
      const upperShelfBoost = Math.max(0, g.tSP * 0.018 + g.tL * 0.014);

      // Lumbar hollow & belly shift
      const lordArch = lerp(-0.005, 0.042, gp.lumbarLordosis / 100);
      const bellyShift = Math.max(0, (tiltRad - 0.08) * 0.065);

      // Trapezius top climb along neck
      const trapClimbY = shY + 0.065 + sh.tTR * 0.048;

      for (let ri = 0; ri < R; ri++) {
        const v = ri / (R - 1);
        const y = lerp(yMin, yMax, v);

        // Smooth base lateral half-width along torso height
        let latW;
        if (y < trochY) {
          const t = smoothstep(yMin, trochY, y);
          latW = lerp(trochLat * 0.85, trochLat, t);
        } else if (y < crestY) {
          const t = (y - trochY) / Math.max(0.02, crestY - trochY);
          const dipBell = Math.sin(t * Math.PI);
          latW = lerp(trochLat, crestLat, smoothstep(0, 1, t)) - dipStrength * dipBell;
        } else if (y < waistY) {
          const t = smoothstep(crestY, waistY, y);
          latW = lerp(crestLat, waistLat, t);
        } else if (y < ribY) {
          const t = smoothstep(waistY, ribY, y);
          latW = lerp(waistLat, ribLat, t);
        } else if (y < shY) {
          const t = smoothstep(ribY, shY, y);
          latW = lerp(ribLat, shShoulderLat, t);
        } else if (y < trapClimbY) {
          const t = smoothstep(shY, trapClimbY, y);
          const neckW = 0.058 + sh.tTR * 0.005;
          // Convex traps when trapsHeight is high, crisp angular shoulder when low
          const pCurve = lerp(0.55, 1.45, sp.trapsHeight / 100);
          latW = lerp(shShoulderLat * 0.92, neckW, Math.pow(t, pCurve));
        } else {
          latW = 0.057 + sh.tTR * 0.004;
        }

        // Anterior & posterior base depths
        let frontX = 0.105 * (0.55 + 0.45 * ribXScale);
        let backX = 0.095 * (0.58 + 0.42 * ribXScale);

        // Lower pelvis & pubis front
        if (y < crestY) {
          const t = smoothstep(yMin, crestY, y);
          frontX = lerp(0.098, 0.112 + bellyShift * 0.55, t);
        } else if (y < waistY) {
          frontX = lerp(0.112 + bellyShift * 0.55, 0.102 * (0.62 + 0.38 * ribXScale) + bellyShift * 0.45, smoothstep(crestY, waistY, y));
        } else if (y < chestY) {
          frontX = lerp(0.102 * (0.62 + 0.38 * ribXScale) + bellyShift * 0.4, 0.132 * ribXScale, smoothstep(waistY, chestY, y));
        } else if (y < shY + 0.04) {
          frontX = lerp(0.132 * ribXScale, 0.095 * (0.65 + 0.35 * ribXScale), smoothstep(chestY, shY + 0.04, y));
        } else {
          frontX = lerp(0.095 * (0.65 + 0.35 * ribXScale), 0.058, smoothstep(shY + 0.04, yMax, y));
        }

        // Back curve: C2-smooth glute dome + upper shelf + lumbar lordosis hollow + thoracic curve + neck
        const dyG = y - glutePeakY;
        const sigUp = lerp(0.062, 0.088, clamp(g.shelfScore, 0, 1)) + Math.max(0, g.tSH) * 0.012;
        const sigDn = 0.052 + g.tA * 0.016;
        const rawBell = dyG >= 0
          ? Math.exp(-Math.pow(dyG / sigUp, 2.1))
          : Math.exp(-Math.pow(-dyG / sigDn, 2.2));
        const bottomTuck = smoothstep(yMin, yMin + 0.050, y);
        const shelfBell = dyG > 0
          ? Math.exp(-Math.pow((dyG - sigUp * 0.45) / (sigUp * 0.52), 2)) * upperShelfBoost * 4.2
          : 0;
        const gDome = Math.max(0, (rawBell + shelfBell) * bottomTuck);

        // Lumbar hollow centered around y = hipY + 0.19
        const lumU = clamp((y - (hipY + 0.07)) / 0.25, 0, 1);
        const lumHollow = (y > hipY + 0.07 && y < hipY + 0.32) ? lordArch * Math.sin(lumU * Math.PI) : 0;

        if (y < shY + 0.04) {
          const thor = smoothstep(waistY, ribY + 0.05, y) * (1 - smoothstep(ribY + 0.05, shY + 0.06, y)) * 0.025 * ribXScale;
          backX = 0.088 * (0.62 + 0.38 * ribXScale) + thor - lumHollow + gDome * gluteBackExtra;
        } else {
          const t = smoothstep(shY + 0.04, yMax, y);
          const trapBack = (1 - t) * (0.015 + Math.max(0, sh.tTR) * 0.018);
          backX = lerp(0.088 * (0.62 + 0.38 * ribXScale) + trapBack, 0.056, t);
        }
        backX = Math.max(0.042, backX);

        // Build ring vertices around θ ∈ [0, 2π] (cosθ = +X front / -X back, sinθ = ±Z lateral)
        for (let si = 0; si <= S; si++) {
          const th = (si / S) * Math.PI * 2;
          const ct = Math.cos(th);
          const st = Math.sin(th);
          const isBack = ct < 0;
          let rx = isBack ? backX : frontX;
          let rz = latW;

          // Subtle bilateral gluteal cleft & cheek sculpting on posterior lower half
          if (isBack && gDome > 0.02) {
            const backAmt = -ct;
            const cleft = Math.exp(-Math.pow(st / 0.16, 2)) * 0.026 * gDome * backAmt;
            const cheek = Math.exp(-Math.pow((Math.abs(st) - 0.50) / 0.36, 2)) * 0.016 * gDome * backAmt;
            rx = Math.max(0.04, rx - cleft + cheek);
          }

          // Subtle chest/sternum hollow & pec contour on anterior upper torso
          if (!isBack && y > waistY + 0.06 && y < shY - 0.02) {
            const chestBand = Math.sin(clamp((y - (waistY + 0.06)) / (shY - 0.02 - (waistY + 0.06)), 0, 1) * Math.PI);
            const pec = Math.exp(-Math.pow((Math.abs(st) - 0.44) / 0.32, 2)) * 0.012 * chestBand * ct;
            rx += pec;
          }

          const x = ct * rx;
          const z = st * rz;
          const idx = (ri * (S + 1) + si) * 3;
          pos[idx] = x;
          pos[idx + 1] = y;
          pos[idx + 2] = z;
        }
      }
      this.torsoGeo.attributes.position.needsUpdate = true;
      this.torsoGeo.computeVertexNormals();

      // ---- 2. Paired sculpted legs (thigh -> knee -> shin -> ankle) ----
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
          const u = ri / (LR - 1); // 0 = upper thigh (hipY - 0.08), 1 = ankle
          let cx;
          let cy;
          let cz;
          if (u < 0.52) {
            const t = u / 0.52;
            cy = lerp(hipY - 0.06, kneeP.y, t);
            cx = lerp(hipP.x - 0.005, kneeP.x, t);
            cz = lerp(hipP.z + kSide * 0.012, kneeP.z, t);
          } else {
            const t = (u - 0.52) / 0.48;
            cy = lerp(kneeP.y, ankP.y, t);
            cx = lerp(kneeP.x, ankP.x, t);
            cz = lerp(kneeP.z, ankP.z, t);
          }
          // Taper radius: thigh full -> knee taper -> calf swell -> ankle slim
          let rLat;
          let rAP;
          if (u < 0.52) {
            const t = u / 0.52;
            const topR = 0.080 + g.tW * 0.008 + g.tV * 0.008;
            rLat = lerp(topR, 0.052, Math.pow(t, 0.85));
            rAP = lerp(topR * 1.04, 0.056, Math.pow(t, 0.85));
          } else {
            const t = (u - 0.52) / 0.48;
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

      // ---- 3. Paired sculpted arms + deltoid caps (шарик vs длинное прикрепление!) ----
      const AR = this.armRings;
      const AS = this.armSegs;
      const deltEndU = clamp(0.24 + sh.tDA * 0.11, 0.14, 0.38); // fraction along full arm
      const deltBulge = 0.012 + (sp.deltVolume / 100) * 0.028 * (sh.tDA < 0 ? 1 + (-sh.tDA) * 0.28 : 1);

      for (const s of ['L', 'R']) {
        const kSide = s === 'L' ? 1 : -1;
        const gArm = this.armMeshes[s].geometry;
        const pArr = gArm.attributes.position.array;
        const shP = P['sh' + s];
        const elP = P['el' + s];
        const haP = P['ha' + s];

        for (let ri = 0; ri < AR; ri++) {
          const u = ri / (AR - 1); // 0 = acromion top, 1 = wrist
          let cx;
          let cy;
          let cz;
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

          // Top cap closes smoothly over acromion
          const capRound = u < 0.06 ? Math.sin((u / 0.06) * Math.PI * 0.5) : 1;
          const deltEnv = u < deltEndU ? Math.sin(clamp(u / deltEndU, 0, 1) * Math.PI) : 0;
          const baseR = u < 0.56 ? lerp(0.044, 0.037, u / 0.56) : lerp(0.037, 0.025, (u - 0.56) / 0.44);
          const rAP = (baseR + deltEnv * deltBulge * 0.92) * capRound;
          const rLat = (baseR + deltEnv * deltBulge * 1.05) * capRound;

          for (let si = 0; si <= AS; si++) {
            const th = (si / AS) * Math.PI * 2;
            const st = Math.sin(th);
            // Extra lateral deltoid flare outward away from torso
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

      // ---- 4. Head ----
      if (this.headMesh) {
        this.headMesh.position.set(P.head.x, P.head.y - 0.032, 0);
      } else {
        this.headFallback.position.copy(P.head);
      }
    }

    _updatePinsAndCallouts(zoneId, c) {
      const { g, sh, hipY, shY, shY0, hipHalfW, shHalfW, qApt, pelvisVertScale, pelvisZScale, sacrumUp, sacrumBack, ribXScale, ribZScale, dyStern, P } = c;
      const hipPivot = V(0, hipY, 0);
      const aptPt = (x, y, z) => V(x, y, z).sub(hipPivot).applyQuaternion(qApt).add(hipPivot);

      const list = [];
      if (zoneId === 'glutes') {
        const crestL = aptPt(0.01, hipY + 0.145 * pelvisVertScale, hipHalfW + 0.050 * pelvisZScale);
        const crestR = aptPt(0.01, hipY + 0.145 * pelvisVertScale, -(hipHalfW + 0.050 * pelvisZScale));
        const sacrumP = aptPt(-0.088 - sacrumBack, hipY + 0.095 + sacrumUp, 0);
        const trochL = V(-0.012, hipY - 0.015 - g.tH * 0.012, hipHalfW + 0.055 * (1 + g.tH * 0.12));
        const trochR = V(-0.012, hipY - 0.015 - g.tH * 0.012, -(hipHalfW + 0.055 * (1 + g.tH * 0.12)));
        const insL = P.hipL.clone().lerp(P.kneeL, clamp(0.18 + g.tA * 0.13, 0.07, 0.36)).add(V(-0.025, 0, 0.028));
        const lumbarP = V(-0.04 + Math.max(0, g.tL * 0.032), hipY + 0.21, 0);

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
        const scP = V(0.048 + dyStern, shY0 + 0.02, 0.015);
        const acromL = V(-0.008, shY + 0.022, shHalfW);
        const acromR = V(-0.008, shY + 0.022, -shHalfW);
        const deltInsL = P.shL.clone().lerp(P.elL, clamp(0.41 + sh.tDA * 0.16, 0.23, 0.58)).add(V(0, 0, 0.020));
        const deltInsR = P.shR.clone().lerp(P.elR, clamp(0.41 + sh.tDA * 0.16, 0.23, 0.58)).add(V(0, 0, -0.020));
        const scapL = V(-0.092 * ribXScale, shY - 0.06, Math.min(shHalfW - 0.03, 0.115 * ribZScale));
        const ribL = V(0.055 * ribXScale, shY0 - 0.20, 0.132 * ribZScale);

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
    layer: 'muscles', // 'muscles' | 'xray'
    comparing: false,
    editSlot: 'a', // 'a' | 'b'
    viewId: 'split', // 'split' | 'back' | 'side' | 'front' | 'q34'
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

  // Dedicated secondary camera for dual-angle 3D split view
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

  // DOM references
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

  // Floating 3D bone callout tag pool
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
      if (!item) {
        el.style.display = 'none';
        continue;
      }
      const p = item.pt.clone().project(cam);
      if (p.z < -1 || p.z > 1) {
        el.style.display = 'none';
        continue;
      }
      el.style.display = '';
      const html = `<i></i>${item.label}`;
      if (el._h !== html) { el.innerHTML = html; el._h = html; }
      const bw = el.offsetWidth || 88;
      const bh = el.offsetHeight || 20;
      let sx = vpX + (p.x * 0.5 + 0.5) * vpW;
      let sy = vpY + (-p.y * 0.5 + 0.5) * vpH - bh / 2;
      // Push outward cleanly to left or right of center so labels stay readable
      const isLeft = sx < vpX + vpW * 0.5;
      sx = isLeft ? sx - bw - 14 : sx + 14;
      sx = clamp(sx, vpX + 6, vpX + vpW - bw - 6);
      sy = clamp(sy, vpY + 32, vpY + vpH - bh - 6);
      placed.push({ el, x: sx, y: sy, w: bw, h: bh });
    }
    // Simple non-overlap relaxation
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

    // Clear whole canvas cleanly
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, W, H);
    renderer.clear();

    if (isDual) {
      // TWO LIVE 3D VIEWPORTS SIDE BY SIDE (Back + Profile for Glutes; Front + Profile for Shoulders)
      const halfW = Math.floor(rect.w / 2);
      const vpH = Math.floor(rect.h);
      const yGL = Math.max(0, Math.floor(H - rect.y1));
      const aspect = halfW / Math.max(1, vpH);
      const dist = zone.cameraDist * (aspect < 0.72 ? 1.28 : 1.06);
      const [vL, vR] = zone.splitPair;

      rigA.root.visible = true;
      rigB.root.visible = false;
      renderer.setScissorTest(true);

      // Left viewport
      const xL = Math.floor(rect.x0);
      setViewportCamera(camLeft, vL.dir, splitOrbit.leftYaw, splitOrbit.leftPitch, zone.cameraTargetY, dist, aspect);
      renderer.setViewport(xL, yGL, halfW, vpH);
      renderer.setScissor(xL, yGL, halfW, vpH);
      renderer.render(scene, camLeft);

      // Right viewport
      const xR = xL + halfW;
      const wR = Math.floor(rect.w) - halfW;
      setViewportCamera(camRight, vR.dir, splitOrbit.rightYaw, splitOrbit.rightPitch, zone.cameraTargetY, dist, wR / Math.max(1, vpH));
      renderer.setViewport(xR, yGL, wR, vpH);
      renderer.setScissor(xR, yGL, wR, vpH);
      renderer.render(scene, camRight);

      renderer.setScissorTest(false);
      // Show bone labels cleanly on the right (profile) viewport when X-ray + labels are on
      updateBoneCalloutTags(rigA, camRight, xR, rect.y0, wR, vpH);
    } else if (fState.comparing) {
      // TWO SYNCHRONIZED 3D FIGURES (A on Left, B on Right) WITH SHARED LIVE 360° ORBIT!
      const halfW = Math.floor(rect.w / 2);
      const vpH = Math.floor(rect.h);
      const yGL = Math.max(0, Math.floor(H - rect.y1));
      const aspect = halfW / Math.max(1, vpH);
      controls.update();
      camera.aspect = Math.max(0.2, aspect);
      camera.updateProjectionMatrix();

      renderer.setScissorTest(true);
      const xL = Math.floor(rect.x0);

      // Render Figure A
      rigA.root.visible = true;
      rigB.root.visible = false;
      renderer.setViewport(xL, yGL, halfW, vpH);
      renderer.setScissor(xL, yGL, halfW, vpH);
      renderer.render(scene, camera);

      // Render Figure B with identical camera & lighting!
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
      // SINGLE FULL-FRAME 360° INTERACTIVE 3D VIEW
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

  // Smooth drag-orbit directly inside the «2 ракурса» dual-viewport mode too!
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

    // 1. Modular Zone switcher (rendered dynamically from anatomyZones!)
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

    // 2. Active figure selector when in A vs B comparison mode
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

    // 3. One-click Archetype Presets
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

    // 4. Shared locked muscle volume slider in A vs B mode
    if (fState.comparing) {
      for (const p of zone.params.filter((x) => zone.lockedMuscleKeys.includes(x.key))) {
        const box = document.createElement('div');
        box.className = 'f-shared-box';
        box.appendChild(renderSliderRow(p, zs.a[p.key] ?? p.defaultValue, ' · общий'));
        formsParamsPane.appendChild(box);
      }
    }

    // 5. Skeletal / posture / attachment (+ muscle in single mode) sliders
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

    // Legend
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

  // Left & right rail drawer toggles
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

  // Listen for skeleton.bin / head2.bin readiness & theme updates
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
    FMAT.bone.color.setHex(dark ? 0xf2e8d2 : 0xeee3ca);
    FMAT.datum.color.setHex(dark ? 0x7c8b94 : 0x7a848a);
    formsDirty = true;
  }
  syncThemeColors();

  // Register render/resize hook into index.html's animation loop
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

  // Support deep link ?mode=forms (and optional &zone=shoulders)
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
