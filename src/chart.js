/**
 * Chart.Mobile — canvas-рендерер.
 *
 * Метрики взяты из Figma-компонента Chart.Mobile (393 × 422):
 *   .Chart.PriceBar    — 50, padding 8/6, Caption 9 (без разделителя)
 *   .Chart.Timeline    — 32, Time cell 48 × 22, Caption 9 (без разделителя)
 *   Chart.View         — вертикальные отступы 30 / 30
 *   Volume view        — 64 снизу области цен
 *   свеча              — тело 7.24 при шаге 10.86 (≈ 2/3 шага), фитиль 1
 *   сетка              — 0.5, шаг по цене 64, по времени 48
 */

import {
  fmtPrice, fmtVolume, fmtPct, fmtAxisTime, fmtClock, fmtDate, isMajorBoundary, timeAt,
} from './series.js';
import { DS_ICONS } from './icons-ds.js';
import { OVERLAYS, SETTINGS, computeOverlay, maSignals } from './indicators.js';
import './pane-indicators.js';   // дописывает OVERLAYS и SETTINGS индикаторами отдельной панели
import { CATALOG } from './catalog.js';
import { DS } from './tokens.js';
import { SETS, spreadSet } from './style-sheet.js';
import { SubChart, SUB } from './sub-chart.js';

const CATALOG_BY_ID = new Map(CATALOG.map((x) => [x.id, x]));

/* ── Токены (Finam · Dark) ────────────────────────────────── */
// Роли DS — из src/tokens.js (scripts/sync-tokens.mjs); строками остались
// только цвета, которых в DS нет.
export const C = {
  bgTertiary: DS['bg-base-tertiary'],
  bgInverse: DS['bg-inverse-default'],
  textInverse: DS['text-inverse-default'],
  textSecondary: DS['text-base-secondary'],
  textTertiary: DS['text-base-tertiary'],   // комментарий на линии алерта
  textOnDark: DS['text-ondark-default'],
  textBase: DS['text-base-default'],
  grow: DS['bg-positive-default'],         // data/graph/grow
  fall: DS['bg-negative-default'],         // data/graph/fall
  neutral: DS['text-base-tertiary'],
  textPositive: DS['text-positive-default'],
  textNegative: DS['text-negative-default'],
  textPositiveHover: DS['text-positive-hover'],   // проценты у нажатого алерта
  textNegativeHover: DS['text-negative-hover'],
  textOnSignal: DS['text-onnegative-default'],  // число в стопке сигналов — у обеих сторон
  volume: 'rgba(91, 115, 245, .24)',       // data/graph/volume — в DS нет
  gridLo: DS['alpha-base-16'],             // data/gridline
  gridHi: DS['alpha-base-32'],
  aimLine: DS['border-base-strong'],       // data/aim-line
  legendBg: 'rgba(26, 26, 31, .8)',        // bg/glass/tertiary: подложка бейджей легенды (в DS нет)
  onLight: DS['text-onlight-default'],     // текст на светлой заливке выделенного тега
  onDark: DS['text-ondark-default'],       // текст на тёмной заливке
  legendSelBg: DS['bg-inverse-default'],   // выделенный разноцветный тег (Select state, 5114:138532)
  legendSelText: DS['text-inverse-default'],
  ohlcBg: DS['bg-base-secondary'],         // колонка OHLC
  positiveSecondary: DS['bg-positive-secondary'],  // рамка бейджа P&L
  negativeSecondary: '#3A2025',            // то же для убытка (в макете нет — fall 16 % на фоне)
  // SubChart (src/sub-chart.js)
  paneBorder: DS['bg-base-default'],       // border/base/tertiary — в DS нет, тот же #27272F
  dividerPress: '#4F4F591F',               // opacity/base/12 — подсветка разделителя под пальцем, в DS нет
  dividerPressLine: DS['border-base-select'],  // border/base/select — сама линия разделителя под пальцем
  zeroLine: DS['border-base-strong'],      // нулевая линия осцилляторов (5942:112190)
};


/**
 * Индикатор на графике. cat — id из каталога (src/catalog.js), params —
 * параметры расчёта (src/indicators.js). Имена — по справочнику
 * (docs/indicators): kind — shortName, имя в легенде (SMA, Trail (ATR
 * Relative)); tag — короткое, для карусели и тегов шаблонов (Trail ATR).
 * period — основной показатель: первый параметр, если он целый (период,
 * окно, число уровней), — дописывается к обоим именам: SMA7, BB20, Trail
 * ATR 14. Дробный или текстовый (шаг SAR 0.02, Session у VWAP) — нет.
 */
/** Имя + основной показатель: одно слово — слитно (SMA7, LRC100), несколько
    слов или скобки — через пробел (Trail High-Low 5), иначе число сливается
    с именем. */
function withPeriod(name, period) {
  if (period == null) return name;
  return /^[A-Za-z]+$/.test(name) ? `${name}${period}` : `${name} ${period}`;
}

export function makeIndicator({ id, cat, params, color, palette = null }) {
  const def = OVERLAYS[cat];
  const item = CATALOG_BY_ID.get(cat);
  // копия: настройки правят params на месте, умолчания трогать нельзя
  const ps = [...(params ?? def.params)];
  // у ненастраиваемого параметра (фракталы, уровни) числа в имени нет
  // первое поле — сдвиг (Day MA) — не период: в имени его нет
  const f0 = SETTINGS[cat]?.fields?.[0];
  // у индикатора отдельной панели периодов несколько (MACD 12, 26, 9) —
  // первый в имени ничего не говорит: «MACD Histo», числа — в карусели
  const pane = !!def?.pane;
  const period = !pane && Number.isInteger(ps[0]) && f0 !== null && !f0?.shift ? ps[0] : null;
  const name = SETTINGS[cat]?.name;
  return {
    id, cat, params: ps, kind: name ?? item?.short ?? cat, tag: name ?? item?.tag ?? cat, period, pane,
    // opacity — общая прозрачность из палитры тулбара; у каждой линии ещё
    // своя (styles), см. lineStyles
    color, opacity: 1, hidden: false, values: null, res: null,
    styles: null, fillStyles: null,
    // пресет палитры (3 цвета) — у многоцветных: из него по ролям линий
    // (SETTINGS.colors) берутся цвета по умолчанию
    palette,
  };
}

/** Роль цвета линии k (SETTINGS.colors; линий больше, чем ролей, — последняя). */
const colorRole = (roles, k) => roles[Math.min(k, roles.length - 1)];

/**
 * Цвета n линий по ролям индикатора из набора set (по умолчанию — его
 * пресет): номер — цвет набора, 'grow' / 'fall' — токены роста и падения.
 * Без ролей — у всех линий цвет индикатора, как раньше.
 */
export function lineColors(d, n, set = d.palette) {
  const roles = SETTINGS[d.cat]?.colors;
  if (!roles) return Array.from({ length: n }, () => d.color);
  return Array.from({ length: n }, (_, k) => {
    const r = colorRole(roles, k);
    if (r === 'grow') return C.grow;
    if (r === 'fall') return C.fall;
    if (r === 'indicator') return d.color;
    if (r === 'zero') return C.zeroLine;
    return set?.[r] ?? d.color;
  });
}

/** Набор палитры, раскинутый по линиям индикатора: по ролям, если они
    есть, иначе равным шагом (spreadSet) — так раздают наборы шторка
    стилей и умолчания. */
export function spreadForIndicator(d, set, n) {
  const roles = SETTINGS[d.cat]?.colors;
  return roles?.some((r) => typeof r === 'number') ? lineColors(d, n, set) : spreadSet(set, n);
}

/**
 * Цвет и пресет нового индикатора. У многоцветного (роли с номерами) —
 * свой канон (SETTINGS.preset) или первый пресет палитры, которого ещё нет
 * на графике; цвет индикатора — цвет основной линии. 'grow' / 'fall' у
 * основной линии (уровни, фракталы) — цвет роста или падения. Иначе —
 * следующий свободный цвет (nextColor).
 */
export function initialColors(cat, nextColor, indicators = []) {
  const set = SETTINGS[cat];
  const r0 = set?.colors?.[0];
  // свой цвет из макета (сигнальная линия MACD Histogram — фиолетовая)
  if (set?.color) return { palette: null, color: set.color };
  // есть линия цвета индикатора (Base Line у Laguerre) — он свой, свободный
  if (set?.colors?.includes('indicator')) return { palette: null, color: nextColor() };
  if (set?.colors?.some((r) => typeof r === 'number')) {
    const used = new Set(indicators.map((d) => d.palette?.join()).filter(Boolean));
    // канон — если его пресет ещё не занят, иначе как у всех: первый свободный
    const own = SETS[set.preset];
    const palette = (own && !used.has(own.join()) ? own : null)
      ?? SETS.find((s) => !used.has(s.join())) ?? SETS[indicators.length % SETS.length];
    return { palette, color: palette[r0] };
  }
  if (r0 === 'grow') return { palette: null, color: C.grow };
  if (r0 === 'fall') return { palette: null, color: C.fall };
  return { palette: null, color: nextColor() };
}

/**
 * Стиль каждой линии индикатора — цвет, прозрачность, толщина (×, 1 — как
 * в макете) и тип (сплошная или пунктир, у каждой линии свой). По умолчанию у всех общий цвет индикатора, а прозрачность —
 * та, что задана линии в реестре (у полос канала 0.7). Число линий
 * известно после расчёта, поэтому список достраивается здесь.
 */
/** Относительная яркость цвета #RRGGBB (WCAG 2). */
function luminance(hex) {
  const n = parseInt(hex.slice(1, 7), 16);
  const ch = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(n >> 16) + 0.7152 * ch((n >> 8) & 255) + 0.0722 * ch(n & 255);
}
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
/** Текст на заливке цветом bg: text/onlight или text/ondark — какой контрастнее. */
function onColor(bg) {
  const l = luminance(bg);
  return contrast(l, luminance(C.onLight)) >= contrast(l, luminance(C.onDark)) ? C.onLight : C.onDark;
}

/* Цвет линии, читаемый на фоне bg: не ниже READABLE контраста (WCAG AA для
   текста). Хватает контраста — цвет как есть. Нет — меняем только яркость,
   оттенок и насыщенность те же: на светлом фоне (тёмная тема, тег
   bg/inverse) умножаем линейные RGB на k — яркость падает ровно в k раз, а
   соотношение каналов не меняется; на тёмном (светлая тема) — подмешиваем
   белый в линейном пространстве. Нужная яркость — из формулы контраста,
   без подбора. Жёлтый, голубой, светло-зелёный темнеют до своих «глубоких»
   версий, синий и красный обычно проходят как есть. */
const READABLE = 4.5;
const readableCache = new Map();
const toLin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const toSrgb = (c) => Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
export function readableOn(hex, bg) {
  const key = `${hex}|${bg}`;
  let out = readableCache.get(key);
  if (out) return out;
  const lb = luminance(bg);
  const l = luminance(hex);
  out = hex.slice(0, 7);
  if (contrast(l, lb) < READABLE) {
    const n = parseInt(hex.slice(1, 7), 16);
    const rgb = [n >> 16, (n >> 8) & 255, n & 255].map(toLin);
    const light = lb > 0.179;   // фон ближе к белому, чем к чёрному
    const T = READABLE * 1.02;  // запас на округление каналов до 0…255
    const lin = light
      ? rgb.map((c) => c * Math.max(0, ((lb + 0.05) / T - 0.05) / Math.max(l, 1e-6)))
      : rgb.map((c) => { const t = (T * (lb + 0.05) - 0.05 - l) / (1 - l); return c + (1 - c) * Math.min(1, t); });
    out = `#${lin.map((c) => toSrgb(Math.min(1, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`;
  }
  readableCache.set(key, out);
  return out;
}

/** Сколько стилей линий у индикатора: у трейлингов и SAR — два (нисходящий
    и восходящий тренд одной линии), иначе основная + дополнительные. */
function lineCount(d) {
  const extra = d.res && !d.res.volume ? d.res.lines.length : 0;
  return (SETTINGS[d.cat]?.trend ? 2 : 1) + extra;
}
/** Номер стиля дополнительной линии k: у трендовых первые два — участки. */
const extraStyle = (d, k) => k + (SETTINGS[d.cat]?.trend ? 2 : 1);
/** Номера стилей [нисходящего, растущего] участков: у трейлингов и SAR
    растущий второй, у HMA и Laguerre (trendUp: 0) — первый. */
const trendIdx = (d) => (SETTINGS[d.cat]?.trendUp === 0 ? [1, 0] : [0, 1]);

/** Стиль линии на свече i: у трендовых — по направлению (trend −1 / 1 →
    стиль 0 / 1), иначе стиль основной линии. */
export function mainStyleAt(d, i) {
  const styles = lineStyles(d);
  if (!SETTINGS[d.cat]?.trend) return styles[0];
  const [dn, up] = trendIdx(d);
  return styles[d.res?.trend?.[i] > 0 ? up : dn];
}

/** Основная линия, разложенная по направлению тренда: [нисходящий,
    восходящий] — другие свечи NaN. Считается раз на расчёт. */
function trendParts(r) {
  if (!r.trendParts) {
    const n = r.main.length;
    const dn = new Float64Array(n).fill(NaN);
    const up = new Float64Array(n).fill(NaN);
    // у сплошной линии (HMA) участок доходит до точки смены, иначе между
    // цветами остаётся разрыв в свечу; у ступенек и точек разрыв и так есть
    const join = (r.mainStyle ?? 'line') === 'line';
    for (let i = 0; i < n; i++) {
      (r.trend[i] > 0 ? up : dn)[i] = r.main[i];
      if (join && i && r.trend[i] && r.trend[i - 1] && r.trend[i] !== r.trend[i - 1]) {
        (r.trend[i - 1] > 0 ? up : dn)[i] = r.main[i];
      }
    }
    r.trendParts = { dn, up };
  }
  return r.trendParts;
}

export function lineStyles(d) {
  const n = lineCount(d);
  const prev = d.styles ?? [];
  if (prev.length !== n) d.styles = Array.from({ length: n }, (_, i) => prev[i] ?? defaultLineStyle(d, i));
  return d.styles;
}

/** Стиль линии k по умолчанию — к нему возвращает «Сбросить». */
export function defaultLineStyle(d, k) {
  const colors = lineColors(d, lineCount(d));
  // тип по умолчанию — свой у линии (нулевая у осцилляторов — пунктир)
  return { color: colors[k], opacity: autoOpacity(d, k, colors), width: 1, type: SETTINGS[d.cat]?.lineTypes?.[k] ?? 'solid' };
}

/** Линия k — уровень с собственным цветом (нулевая): общий цвет индикатора её не красит. */
export function isLevelLine(d, k) {
  const roles = SETTINGS[d.cat]?.colors;
  return !!roles && colorRole(roles, k) === 'zero';
}

/**
 * Прозрачность линии k по правилу при цветах линий colors: своим цветом
 * линия выделена и так — без приглушения; тем же, что основная (полосы
 * одним цветом, границы конверта, Chikou), — приглушённая, как в реестре
 * (alpha линии: у полос 0,7). Основная и участки трендовых — всегда 1.
 */
function autoOpacity(d, k, colors) {
  if (!k || colors[k].toUpperCase() !== colors[0].toUpperCase()) return 1;
  const extra = d.res && !d.res.volume ? d.res.lines : [];
  return extra[k - (SETTINGS[d.cat]?.trend ? 2 : 1)]?.alpha ?? 1;
}

/**
 * Перекрасить линии (цвет из палитры — всем один, набор — по ролям) и
 * пересчитать прозрачность по тому же правилу, что у умолчаний: в один
 * цвет — дополнительные линии приглушаются, в разные — снова 100 %.
 * Прозрачность, которую пользователь поменял сам (не совпадает с
 * правилом при прежних цветах), остаётся как есть.
 */
export function applyLineColors(d, colors) {
  const styles = lineStyles(d);
  const before = styles.map((st) => st.color);
  styles.forEach((st, k) => {
    const auto = st.opacity === autoOpacity(d, k, before);
    st.color = colors[k];
    if (auto) st.opacity = autoOpacity(d, k, colors);
  });
}

/**
 * Стили заливок и значков (SETTINGS.fills: облако Ишимоку — «Канал роста»,
 * «Канал падения»; фракталы — «Верхний», «Нижний»): только цвет и
 * прозрачность. По умолчанию — цвета роста и падения свечей, прозрачность —
 * из SETTINGS (у облака 0.12). Общий цвет из палитры тулбара заливок не
 * касается; у индикатора без линий (фракталы) он красит значки.
 */
export function fillStyles(d) {
  const n = SETTINGS[d.cat]?.fills?.length ?? 0;
  const prev = d.fillStyles ?? [];
  if (!d.fillStyles || prev.length !== n) d.fillStyles = Array.from({ length: n }, (_, k) => prev[k] ?? defaultFillStyle(d, k));
  return d.fillStyles;
}
export function defaultFillStyle(d, k) {
  const f = SETTINGS[d.cat]?.fills?.[k];
  // color: 'indicator' — цвет индикатора, 'grow' / 'fall' — токены роста и
  // падения; без роли — первая заливка рост, остальные падение
  const role = f?.color ?? (k ? 'fall' : 'grow');
  const color = role === 'indicator' ? d.color : role === 'fall' ? C.fall : C.grow;
  const st = { color, opacity: f?.opacity ?? FILL_ALPHA };
  // пара (столбцы MACD Histogram): рост и падение одной строкой «Заливка»
  if (f?.pair) { st.color = C.grow; st.color2 = C.fall; }
  if (f?.width != null) st.width = f.width;   // значок: размер 1–5
  return st;
}
const FILL_ALPHA = 0.12;

// Толщина линии индикатора «1» из настроек — штрих 1 pt (в инспекторе
// Figma stroke 1 = 1 pt iOS / 1 dp Android), как «1» в TradingView и
// других мобильных графиках. Было 1.4 — со старого макета: «1 pt» в
// настройках рисовался на 40 % толще, рядом с другими приложениями
// заметно жирнее.
export const IND_LINE_W = 1;
/* Тип линии (Figma line.dash.long / line.dash.short): штрих и зазор при
   толщине 1, растут вместе с ней. Точки (dash-short) — зазор вдвое больше
   штриха, как в иконке Line.Button / Line «Dots» (5105:45992: 3 через 6);
   при 3 / 3 линия читалась как частый пунктир */
export const DASHES = { solid: [], 'dash-long': [8, 4], 'dash-short': [2, 4] };
export const IND_HIT = 8;          // допуск попадания по линии, px
const LEGEND_GAP = 6;       // между значениями линий канала в бейдже легенды

/* Line.Alert: цвет зависит от стороны относительно последней цены,
   на паузе — нейтральный (Figma: колонки «Выше», «Ниже», «Пауза»). */
const ALERT = {
  up:     { line: C.textPositive, fill: C.grow, tint: DS['alpha-positive-8'] },
  down:   { line: C.textNegative, fill: C.fall, tint: DS['alpha-negative-8'] },
  paused: { line: C.aimLine, fill: C.aimLine, tint: DS['alpha-base-8'] },
};
const ALERT_H = 20;        // высота содержимого (полоса 24 с padding 2)
const ALERT_BELL = 20;     // слот колокольчика
const ALERT_BADGE_W = 46;  // бейдж цены на шкале: [w − 48, w − 2]
const ALERT_DEFAULT = 0.56; // пунктир невыделенного алерта приглушён
const ALERT_OTHERS = 0.7;   // при выделении алерта остальные гаснут целиком — линия и колокольчик
const LEGEND_MIN_ALPHA = 0.5; // значения линий в легенде не тусклее — иначе не читаются
const ALERT_UNDER_AIM = 0.5; // горизонталь перекрестия на линии алерта — колокольчик и комментарий тише, проценты читаются
// …когда ближе этого: проценты (кегль 10) и колокольчик 12 по высоте
// перекрываются — 20 (вся полоса алерта) срабатывало слишком рано
const AIM_NEAR = 12;
// Комментарий на линии невыделенного алерта (Figma «State comment»,
// 4604:57486): перед колокольчиком, Caption 9/Regular text/base/tertiary.
// Ширина — свободное место от правого края последней свечи до колокольчика,
// не меньше NOTE_MIN и не больше самого текста; не влез — конец гаснет
// маской-фейдом NOTE_FADE
const NOTE_MIN = 24;
const NOTE_FADE = 8;

/* ── Метрики ──────────────────────────────────────────────── */
export const M = {
  priceBarW: 50,        // Figma .Chart.PriceBar: 50
  timelineH: 32,
  padTop: 30,
  padBottom: 30,
  // точный режим слайдера в расширенных настройках (Figma «Accurate
  // slider», 4557:47103): свечи не заходят под легенду индикаторов и
  // полосу слайдера — внутренние отступы 56 вместо 30
  padFine: 56,
  // fullscreen (Figma Chart.FullScreen.Mobile, 6128:242612): сверху шапка с
  // тикером, котировкой и легендой — отступы в авто-режиме 96 и 48
  padFullTop: 110,
  padFullBottom: 48,
  // шапка fullscreen — строка тикера и счёта (Chart head → Ticker 32): под
  // ней сплошной фон, от её низа Fade 64 bg/base/tertiary → прозрачный;
  // котировка и OHLC лежат уже поверх фейда
  fullHeadH: 46,   // точки страниц 14 + тикер 32 (FullScreen v2, 6280:99477)
  headFadeH: 64,
  // горизонтальный режим (Figma FullScreen.Landscape, 6133:403910): шапка
  // без заливки, Fade 64 от самого верха экрана, отступы 64 и 30; слева —
  // safe zone под Dynamic Island (56): график под ней виден, а бейдж
  // позиции, легенда и шапка начинаются от неё (Chart head x 56,
  // Line.Position → Frame x 56)
  padLandTop: 64,
  padLandBottom: 30,
  landSafeL: 56,
  landSafeLFlip: 20,    // телефон повернули вырезом вправо — слева выреза нет
  landSafeLAndroid: 16, // Android: под safe zone не отступаем, 16 со всех сторон
  volumeH: 64,
  // Отступ справа в свечах («Настройки графика», как rightOffset у
  // TradingView): поле rightBase до шкалы + rightBars шагов свечи. Основа —
  // так, чтобы 3 свечи по умолчанию при шаге 11 дали 52 от центра последней
  // свечи до шкалы, как в макете (48 от её края). Больше rightMax ширины
  // области отступ не растёт — как на вебе
  rightBars: 3,
  rightBase: 52 - 3 * 11,
  rightMax: 0.9,
  futureEdge: 48,       // сдвиг в будущее: от последней свечи у левого края остаётся 48
  selDotStep: 56,       // шаг маркеров выделенного индикатора, px
  pitch: 11,
  bodyRatio: 7.24 / 10.86,
  hair: 0.5,
  gridPriceTarget: 64,
  gridTimeTarget: 44,
  minPitch: 1.25,       // период вписывается целиком: 5D на M30 — 195 свечей, ~1,5 px
  maxPitch: 44,
};

const NICE = [1, 2, 2.5, 5, 10];
function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const e = 10 ** Math.floor(Math.log10(raw));
  const m = raw / e;
  for (const n of NICE) if (m <= n + 1e-9) return n * e;
  return 10 * e;
}

/* Cap 6 × 20 и Arrow 7 × 20 — контуры выгружены из Figma как есть
   (Line.Price / Line.Position → Cap, Arrow). Скругления торца 4/4 и клюва
   4/3/4 заданы самим path, приближать их кривыми вручную не нужно. */
const BADGE_H = 20;
const CAP_W = 6;
const ARROW_W = 7;
const CAP_PATH = new Path2D(
  'M0 14V6C0 4.13623 0 3.20435 0.304482 2.46927C0.710458 1.48915 1.48915 0.710458 '
  + '2.46927 0.304482C3.20435 0 4.13623 0 6 0V20C4.13623 20 3.20435 20 2.46927 '
  + '19.6955C1.48915 19.2895 0.710458 18.5108 0.304482 17.5307C0 16.7956 0 15.8638 0 14Z');
const ARROW_PATH = new Path2D(
  'M6.44501 8.41432L4.65623 3.3035C4.4469 2.70542 4.34223 2.40638 4.20889 '
  + '2.15064C3.61447 1.01062 2.5083 0.225821 1.23592 0.0413761C0.95049 0 0.63366 0 0 '
  + '0V20C0.63366 20 0.95049 20 1.23592 19.9586C2.5083 19.7742 3.61447 18.9894 4.20889 '
  + '17.8494C4.34223 17.5936 4.44689 17.2946 4.65622 16.6965L6.44501 11.5857C6.65072 '
  + '10.9979 6.75357 10.7041 6.79439 10.4028C6.83061 10.1355 6.83061 9.86452 6.79439 '
  + '9.59721C6.75357 9.29592 6.65072 9.00205 6.44501 8.41432Z');

/* bell.filled.24 в масштабе 12 — контур из Figma (Line.Alert → Alert). */
const BELL_PATH = new Path2D(
  'M6 1C6.27614 1 6.5 1.22386 6.5 1.5V2.06568C6.90694 2.13123 7.31288 2.27622 7.71534 '
  + '2.50003C8.92586 3.17321 9.05817 4.4924 9.18454 5.75238C9.24733 6.37838 9.30865 6.98975 9.5 '
  + '7.50003C9.627 7.83869 9.8432 8.02443 10.0421 8.19535C10.2838 8.40295 10.5 8.58869 10.5 '
  + '9.00003C10.5 9.50003 10 9.50003 10 9.50003H2C2 9.50003 1.50001 9.50003 1.5 9.00003C1.49999 '
  + '8.5424 1.80695 8.25907 2.08615 8.00136C2.26452 7.83672 2.43156 7.68253 2.5 7.50003C2.69143 '
  + '6.98955 2.75573 6.37704 2.82156 5.74994C2.95399 4.4885 3.09262 3.168 4.28466 2.50003C4.68706 '
  + '2.27454 5.093 2.12964 5.5 2.06472V1.5C5.5 1.22386 5.72386 1 6 1Z'
  + 'M5.99997 11C5.34686 11 4.79125 10.5826 4.58533 10H7.41462C7.2087 10.5826 6.65308 11 5.99997 11Z');

/* Иконка из design.md как Path2D — для рисования на канвасе (eye.slash в легенде). */
function iconPath(name) {
  const svg = DS_ICONS[name] || '';
  const p = new Path2D();
  for (const d of svg.matchAll(/ d="([^"]+)"/g)) p.addPath(new Path2D(d[1]));
  return p;
}
export const EYE_SLASH = iconPath('eye-slash');

/* Сигналы индикатора (Kit.Chart, Indicators: Signal MA → Indicator.Signal,
   4:36354): значок 20 × 20, контуры выгружены из Figma как есть. Медвежий —
   стрелка data/graph/fall остриём вниз над свечой, бычий — data/graph/grow
   остриём вверх под ней; точка — цвет индикатора, по ней видно, чей сигнал.
   Fading (ослабление тренда) — та же стрелка с клином обратного цвета у
   острия. Сигналы, чьи значки легли бы друг на друга (на одной свече или
   на соседних при мелком шаге), — Indicator.Signal.Stack (4:36436): капля с
   числом, Inter 9 Semi Bold. */
const SIG = 20;
const SIG_GAP = 4;            // от острия до тени свечи — в ките отступа нет, выбран на глаз
const SIG_BEAR = {
  tip: 17.083,               // остриё в значке 20 × 20
  body: new Path2D('M12.1666 9.58301C11.8904 9.58301 11.6666 9.35915 11.6666 9.08301L11.6666 8.74967C11.6666 '
    + '7.8292 10.9204 7.08301 9.99992 7.08301C9.07944 7.08301 8.33325 7.8292 8.33325 8.74967L8.33325 '
    + '9.08301C8.33325 9.35915 8.10939 9.58301 7.83325 9.58301L4.16658 9.58301L4.81823 10.1532C6.59206 '
    + '11.7053 8.07756 13.5587 9.20619 15.6279L9.99984 17.083L10.7937 15.6276C11.9223 13.5586 13.4077 '
    + '11.7054 15.1814 10.1534L15.8333 9.58301L12.1666 9.58301Z'),
  fade: new Path2D('M8.91498 17.083L11.0851 17.083L13.4723 17.083L13.1892 16.8762C12.1794 16.1383 11.2785 '
    + '15.262 10.5128 14.2731L10.0001 13.6108L9.48874 14.2715C8.7225 15.2614 7.82067 16.1386 6.8098 '
    + '16.877L6.52783 17.083L8.91498 17.083Z'),
  dotY: 4.583,
  stack: new Path2D('M9.99959 18.541L10.5918 17.3242C11.1944 16.086 11.9652 14.937 12.8823 13.9098L14.6758 '
    + '11.9011C18.2824 7.86176 15.4152 1.45801 10 1.45801C4.58482 1.45801 1.71763 7.86175 5.32422 '
    + '11.9011L7.11673 13.9088C8.0345 14.9366 8.80572 16.0865 9.40846 17.3257L9.99959 18.541Z'),
  stackTip: 18.541,
  countY: 7.73,              // центр строки числа: Counter 10 × 12.5 в y 1.46
};
const SIG_BULL = {
  tip: 2.917,
  body: new Path2D('M11.6667 10.917C11.6667 10.6409 11.8906 10.417 12.1667 10.417H15.8334L15.1815 '
    + '9.84661C14.8995 9.5998 14.6247 9.34537 14.3575 9.08366C12.9444 7.69973 11.743 6.11234 10.7939 '
    + '4.37236L10 2.91699L9.20635 4.37207C8.25724 6.11216 7.05575 7.69964 5.64265 9.08366C5.37538 '
    + '9.34543 5.10054 9.59993 4.8184 9.8468L4.16675 10.417L7.83341 10.417C8.10934 10.4172 8.33342 '
    + '10.641 8.33342 10.917V11.2503C8.33342 12.1708 9.07961 12.917 10.0001 12.917C10.9206 12.917 '
    + '11.6667 12.1708 11.6667 11.2503V10.917Z'),
  fade: new Path2D('M8.91498 2.91699L11.0851 2.91699L13.4723 2.91699L13.1892 3.12384C12.1794 3.86172 '
    + '11.2785 4.738 10.5128 5.72693L10.0001 6.38921L9.48874 5.72852C8.7225 4.73855 7.82067 3.86142 '
    + '6.8098 3.12297L6.52783 2.91699L8.91498 2.91699Z'),
  dotY: 15.417,
  stack: new Path2D('M9.99959 1.45898L10.5918 2.67579C11.1944 3.91399 11.9652 5.06298 12.8823 '
    + '6.09016L14.6758 8.09886C18.2824 12.1382 15.4152 18.542 10 18.542C4.58482 18.542 1.71763 '
    + '12.1382 5.32422 8.09886L7.11673 6.09125C8.0345 5.06335 8.80572 3.91347 9.40846 2.67429L9.99959 '
    + '1.45898Z'),
  stackTip: 1.459,
  countY: 12.27,
};
const SIG_DOT_R = 1.667;

/* PriceExtreme (Kit.Chart 4:38081): стрелка arrow.turn.* 24 в масштабе 12 и
   точка её острия в этом масштабе — остриё ставим на кончик тени */
const EXTREME_ARROWS = {
  'right-down': { path: iconPath('arrow-turn-right-down'), tip: [6.5, 9.9] },
  'left-down': { path: iconPath('arrow-turn-left-down'), tip: [5.5, 9.9] },
  'right-up': { path: iconPath('arrow-turn-right-up'), tip: [6.5, 2.1] },
  'left-up': { path: iconPath('arrow-turn-left-up'), tip: [5.5, 2.1] },
};

const LABEL_STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256];
function labelStepFor(pitch) {
  for (const k of LABEL_STEPS) if (k * pitch >= M.gridTimeTarget) return k;
  return 256;
}

export class Chart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = 1;
    this.w = 0;
    this.h = 0;

    this.series = null;
    this.pan = 0;            // px, >0 — смотрим в прошлое
    this.pitch = M.pitch;
    this.entryPrice = null;  // цена условной позиции «100»
    this.type = 'candles';   // тип графика: 'candles' | 'line' (шторка «Тип графика»)
    // «Настройки графика» (src/chart-settings.js): цвета свечей и линии и
    // что рисовать. null у цвета — цвет по умолчанию из DS
    this.look = {
      up: null, down: null, flat: null, upA: 1, downA: 1, flatA: 1,
      line: null, lineA: 1, lineW: 2, lineType: 'solid',
      priceLine: true, volume: true, grid: true, positions: true, log: false,
      // PnL позиции и уровней TP / SL: false — в рублях (по умолчанию), true — в %
      pnlPct: false,
      rightBars: M.rightBars,
    };

    // сглаженная вертикальная шкала
    this.lo = 0;
    this.hi = 1;
    this.targetLo = 0;
    this.targetHi = 1;
    this.scaleReady = false;
    // ручной масштаб: шкалу цен потянули пальцем — диапазон держится, пока
    // не нажали «Авто» (кнопка над низом шкалы, src/app.js)
    this.manualScale = false;

    // перекрестие
    this.aim = null;         // {x, y} в px канвы либо null
    this.aimIndex = -1;

    // алерты: [{ id, price, paused }]
    this.alerts = [];
    this.selectedAlertId = null;
    this.pressedAlertId = null;

    // индикаторы поверх цены, см. makeIndicator. На старте график чистый —
    // индикаторы добавляются кнопкой fx
    // видимость — только свой d.hidden у каждого; «Отображать индикаторы»
    // в менеджере прячет и возвращает их разом (src/indicators-ui.js)
    this.indicators = [];
    // торговля на графике (src/trade.js): позиция, TP / SL, ордера, полоса заявки
    this.trade = null;
    // fullscreen: full — отступы M.padFull*, фон шапки и фейд под ней;
    // legendTop — где начинается легенда (src/app.js: под котировкой или
    // OHLC), 0 — вне fullscreen
    this.full = false;
    this.legendTop = 0;
    // горизонтальный режим (вместе с full): отступы M.padLand*, фейд от верха
    this.land = false;
    this.landFlip = false;   // вырез справа: слева отступ landSafeLFlip
    this.android = false;    // Android: слева landSafeLAndroid в любую сторону
    // индикаторы отдельной панели: id → SubChart (src/sub-chart.js) — своя
    // высота и шкала у каждого; порядок секций — порядок в this.indicators
    this.subs = new Map();
    this.paneLegendHits = [];
    this.pressedDivider = null;   // разделитель под пальцем — секция под ним
    this.variant = 'a';      // вариант прототипа: легенда и OHLC рисуются по-разному
    this.selectedIndicatorId = null;
    this.legendHits = [];    // зоны тапа по бейджам легенды
    this.legendAllSelected = false;   // меню легенды открыто — выделены все бейджи

    this._raf = 0;
    this._lastFrame = 0;
    this._dirty = true;
  }

  /* ── Данные ──────────────────────────────────────────────── */

  setSeries(series) {
    this.series = series;
    this.pan = 0;
    this.scaleReady = false;
    this.manualScale = false;
    // условная позиция открыта внутри стартового окна, чтобы бейдж «100»
    // был виден сразу — как в макете Default. Цена одна на все таймфреймы:
    // смена таймфрейма позицию не переоткрывает.
    const n = series.length;
    const back = Math.min(n - 1, 20);
    if (this.entryPrice == null) this.entryPrice = round2(series.c[n - 1 - back]);
    this.computeIndicators();
    // шкалу считаем сразу, не дожидаясь кадра: до первой отрисовки
    // priceAt() иначе отвечает по стартовому диапазону 0…1
    this.updateScale(0);
    this.invalidate();
  }

  /** Вариант прототипа (А — Proto 1, Б — Proto 2): легенда и OHLC рисуются по-разному. */
  setVariant(v) {
    this.variant = v;
    this.invalidate();
  }

  computeIndicators() {
    if (!this.series) return;
    for (const ind of this.indicators) this.computeIndicator(ind);
  }

  computeIndicator(ind) {
    if (!this.series) return;
    ind.res = computeOverlay(this.series, ind.cat, ind.params);
    ind.values = ind.res?.main ?? null;
    lineStyles(ind);
    // сигналы есть не у всех (каталог: signals); у рисуемых поверх цены
    // это скользящие и трейлинги — у них одна логика; у отдельной панели
    // свои (MACD — пересечение сигнальной линии), их считает расчёт
    ind.signalList = ind.res?.signals
      ?? (ind.res && !ind.pane && CATALOG_BY_ID.get(ind.cat)?.signals ? maSignals(this.series, ind.res.main) : null);
  }

  /** Индикаторы поверх цены, которые сейчас рисуются. */
  get visibleIndicators() {
    return this.indicators.filter((d) => !d.hidden && d.values && !d.pane);
  }

  /**
   * Секции отдельной панели сверху вниз, разложенные по высоте: под
   * графиком цены, над таймлайном. Скрытый индикатор секцию убирает
   * целиком (макет «Hidden», 5992:67978) — от него остаётся тег внизу
   * графика цены (drawHiddenPaneTags), а SubChart с высотой и ручной
   * шкалой ждёт в this.subs, пока индикатор не покажут снова. Места мало —
   * секции ужимаются поровну, но не ниже SUB.min, а график — не ниже
   * SUB.mainMin; заданная высота (h) при этом не теряется.
   */
  get panes() {
    const list = [];
    let all = 0;
    for (const d of this.indicators) {
      if (!d.pane) continue;
      all++;
      let sc = this.subs.get(d.id);
      if (!sc) this.subs.set(d.id, sc = new SubChart(d));
      sc.d = d;
      if (!d.hidden) list.push(sc);
    }
    if (this.subs.size !== all) {
      for (const id of this.subs.keys()) {
        if (!this.indicators.some((d) => d.pane && d.id === id)) this.subs.delete(id);
      }
    }
    const room = Math.max(0, this.h - M.timelineH - SUB.mainMin);
    const want = list.reduce((sum, sc) => sum + sc.h, 0);
    const k = want > room && want > 0 ? room / want : 1;
    let y = this.h - M.timelineH;
    for (let i = list.length - 1; i >= 0; i--) {
      const sc = list[i];
      sc.hh = Math.round(k < 1 ? Math.max(SUB.min, sc.h * k) : sc.h);
      y -= sc.hh;
      sc.top = y;
    }
    return list;
  }

  /** Секция под точкой y (или null — график цены, таймлайн). */
  paneAt(y) {
    return this.panes.find((sc) => sc.contains(y)) ?? null;
  }

  /** Секция, в которой сейчас горизонталь перекрестия. */
  get aimPane() {
    return this.aim ? this.paneAt(this.aim.y) : null;
  }

  /** Низ области графиков: над таймлайном — там кончается вертикаль перекрестия. */
  get panesBottom() { return this.h - M.timelineH; }

  /* ── Разделители секций ── */

  /** Номер секции, чей верхний разделитель под y (зона 13: 6 + 1 + 6), или null. */
  dividerAt(y) {
    const list = this.panes;
    for (let k = 0; k < list.length; k++) {
      if (Math.abs(y - (list[k].top + 0.5)) <= SUB.hit) return k;
    }
    return null;
  }

  /** Снимок высот на касании разделителя k — от него считается сдвиг. */
  dividerSnapshot(k) {
    const list = this.panes;
    return { k, hs: list.map((sc) => sc.hh), priceH: this.priceH };
  }

  /**
   * Разделитель тянут на dy: секция под ним растёт или убывает, а соседу
   * сверху (графику цены или секции выше) отходит разница. Края — SUB.min
   * у секции и SUB.mainMin у графика.
   */
  dragDivider(snap, dy) {
    const list = this.panes;
    const sc = list[snap.k];
    if (!sc) return;
    const h0 = snap.hs[snap.k];
    const above = snap.k === 0 ? snap.priceH : snap.hs[snap.k - 1];
    const aboveMin = snap.k === 0 ? SUB.mainMin : SUB.min;
    const d = Math.max(SUB.min - h0, Math.min(above - aboveMin, -dy));
    list.forEach((x, i) => { x.h = snap.hs[i]; });
    sc.h = h0 + d;
    if (snap.k > 0) list[snap.k - 1].h = above - d;
    this.invalidate();
  }

  get badgeW() { return ALERT_BADGE_W; }
  get badgeH() { return ALERT_H; }

  /* ── Геометрия ───────────────────────────────────────────── */

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.invalidate();
  }

  get plotW() { return this.w - M.priceBarW; }
  // область цен — над секциями отдельной панели (SubChart) и таймлайном
  get priceH() { return this.h - M.timelineH - this.panes.reduce((sum, sc) => sum + sc.hh, 0); }
  // fine — точный режим слайдера (src/app.js, onScrub): отступы M.padFine
  // верхний отступ шкалы — ниже легенды индикаторов: бейджи у верхнего края
  // (TP, алерты) не ложатся на неё (Figma Proto 5: первая цена под легендой)
  get yTop() {
    if (this.fine) return M.padFine;
    if (this.land) return M.padLandTop;
    return Math.max(this.full ? M.padFullTop - (this.land ? 14 : 0) : M.padTop, (this.legendBottom || 0) + 14);
  }
  get yBottom() { return this.priceH - (this.fine ? M.padFine : this.land ? M.padLandBottom : this.full ? M.padFullBottom : M.padBottom); }
  /** Левый край интерактивных элементов: в горизонтальном режиме — за safe zone. */
  get safeL() {
    if (!this.land) return 0;
    return this.android ? M.landSafeLAndroid : this.landFlip ? M.landSafeLFlip : M.landSafeL;
  }

  /** x центра свечи i. */
  xOf(i) {
    const n = this.series.length;
    return this.plotW - this.rightGap - (n - 1 - i) * this.pitch + this.pan;
  }

  /** Дробный индекс свечи под координатой x. */
  indexAt(x) {
    const n = this.series.length;
    return (x - this.plotW + this.rightGap + (n - 1) * this.pitch - this.pan) / this.pitch;
  }

  yOf(price) {
    if (this.look.log && this.lo > 0) {
      const L = Math.log; const span = L(this.hi) - L(this.lo) || 1;
      return this.yTop + ((L(this.hi) - L(Math.max(price, 1e-6))) / span) * (this.yBottom - this.yTop);
    }
    const span = this.hi - this.lo || 1;
    return this.yTop + ((this.hi - price) / span) * (this.yBottom - this.yTop);
  }

  priceAt(y) {
    if (this.look.log && this.lo > 0) {
      const L = Math.log; const span = L(this.hi) - L(this.lo) || 1;
      return Math.exp(L(this.hi) - ((y - this.yTop) / (this.yBottom - this.yTop)) * span);
    }
    const span = this.hi - this.lo || 1;
    return this.hi - ((y - this.yTop) / (this.yBottom - this.yTop)) * span;
  }

  panBounds() {
    const n = this.series.length;
    const edge = 60;
    // pan < 0 — пустая зона справа шире 48 по умолчанию; предел — правый
    // край последней свечи в M.futureEdge от левого края графика
    const bodyW = this.pitch * M.bodyRatio;
    const min = Math.min(0, M.futureEdge - bodyW / 2 - (this.plotW - this.rightGap));
    const max = Math.max(0, (n - 1) * this.pitch + this.rightGap - edge);
    return { min, max };
  }

  /** От центра последней свечи до шкалы цен: отступ справа при текущем шаге. */
  get rightGap() {
    return Math.min(M.rightBase + this.look.rightBars * this.pitch, this.plotW * M.rightMax);
  }

  /**
   * Вписать в экран свечи от from до последней (кнопки Chart.RangeSpan):
   * последняя — на обычном месте, первая — в полшага от левого края.
   */
  fitFrom(from) {
    const count = Math.max(1, this.series.length - from);
    // отступ сам зависит от шага: plotW = rightBase + (count + rightBars) · шаг;
    // упёрся в предел rightMax — на свечи остаётся (1 − rightMax) ширины
    const bars = this.look.rightBars;
    let p = (this.plotW - M.rightBase) / (count + bars);
    if (M.rightBase + bars * p > this.plotW * M.rightMax) p = (this.plotW * (1 - M.rightMax)) / count;
    this.pitch = Math.max(M.minPitch, Math.min(M.maxPitch, p));
    this.pan = 0;
    this.scaleReady = false;
    this.manualScale = false;
    this.invalidate();
  }

  /** Шаг свечи по умолчанию — при ручном выборе таймфрейма. */
  resetZoom() {
    this.pitch = M.pitch;
    this.pan = 0;
    this.scaleReady = false;
    this.manualScale = false;
    this.invalidate();
  }

  clampPan(p) {
    const { min, max } = this.panBounds();
    return Math.min(max, Math.max(min, p));
  }

  /** Диапазон для отрисовки: с запасом в одну свечу по краям. */
  visibleRange() {
    const n = this.series.length;
    const from = Math.max(0, Math.floor(this.indexAt(0)) - 1);
    const to = Math.min(n - 1, Math.ceil(this.indexAt(this.plotW)) + 1);
    return { from, to };
  }

  /** Диапазон оси времени и сетки: справа — и за последней свечой. */
  timeRange() {
    const { from } = this.visibleRange();
    return { from, to: Math.ceil(this.indexAt(this.plotW)) + 1 };
  }

  /** Свеча с данными под перекрестием: за последней — сама последняя. */
  get aimBar() {
    return Math.min(this.aimIndex, this.series.length - 1);
  }

  /** Диапазон для автомасштаба: только полностью видимые свечи. */
  scaleRange() {
    const n = this.series.length;
    const from = Math.max(0, Math.ceil(this.indexAt(0)));
    const to = Math.min(n - 1, Math.floor(this.indexAt(this.plotW)));
    return { from, to: Math.max(from, to) };
  }

  /* ── Перекрестие ─────────────────────────────────────────── */

  setAim(x, y) {
    if (x == null) {
      this.aim = null;
      this.aimIndex = -1;
    } else {
      // и в пустой зоне за последней свечой — на её «будущих» местах,
      // но не дальше правого края графика
      const n = this.series.length;
      const last = Math.max(n - 1, Math.floor(this.indexAt(this.plotW)));
      const idx = Math.max(0, Math.min(last, Math.round(this.indexAt(x))));
      this.aimIndex = idx;
      // горизонталь ходит и по секциям отдельной панели — до таймлайна
      this.aim = { x: this.xOf(idx), y: Math.max(2, Math.min(this.panesBottom - 2, y)) };
    }
    this.invalidate();
  }

  /* ── Цикл отрисовки ──────────────────────────────────────── */

  invalidate() {
    this._dirty = true;
    if (!this._raf) this._raf = requestAnimationFrame(this._tick);
  }

  _tick = (now) => {
    this._raf = 0;
    const dt = this._lastFrame ? Math.min(64, now - this._lastFrame) : 16;
    this._lastFrame = now;

    let animating = this.updateScale(dt);
    if (this.series && this.w) for (const sc of this.panes) animating = sc.updateScale(this, dt) || animating;
    this.draw();
    this._dirty = false;
    this.onDraw?.();   // DOM поверх графика, зависящий от сдвига (кнопка возврата)

    if (animating) this._raf = requestAnimationFrame(this._tick);
    else this._lastFrame = 0;
  };

  /** Ручной масштаб от снимка диапазона base {lo, hi}: середина на месте,
   *  factor > 1 — сжать график (диапазон шире), < 1 — растянуть. */
  scaleBy(factor, base) {
    const mid = (base.lo + base.hi) / 2;
    const half = ((base.hi - base.lo) / 2) * factor;
    this.lo = mid - half;
    this.hi = mid + half;
    this.manualScale = true;
    this.invalidate();
  }

  /** Сдвиг диапазона цен вслед за пальцем: dy > 0 — график едет вниз. */
  panPrice(dy) {
    const shift = (dy / (this.yBottom - this.yTop)) * (this.hi - this.lo);
    this.lo += shift;
    this.hi += shift;
    this.invalidate();
  }

  /** «Авто»: шкала возвращается к экстремумам видимых свечей — плавно, тем же
   *  сглаживанием, что и при прокрутке. */
  autoScale() {
    this.manualScale = false;
    this.invalidate();
  }

  /** Автомасштаб по вертикали: цель — экстремумы видимых свечей. */
  updateScale(dt) {
    if (!this.series || !this.w) return false;
    if (this.manualScale && this.scaleReady) return false;
    const { from, to } = this.scaleRange();
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = from; i <= to; i++) {
      if (this.series.l[i] < lo) lo = this.series.l[i];
      if (this.series.h[i] > hi) hi = this.series.h[i];
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;

    // выделенный алерт не должен уезжать за край: шкала растягивается под него,
    // поэтому график остаётся живым и блокировать его не нужно
    const sel = this.selectedAlert();
    if (sel) {
      lo = Math.min(lo, sel.price);
      hi = Math.max(hi, sel.price);
    }
    // то же для выделенного или перетаскиваемого TP / SL и полосы заявки
    for (const p of this.trade?.scalePrices() ?? []) {
      lo = Math.min(lo, p);
      hi = Math.max(hi, p);
    }
    if (hi - lo < 1e-6) { hi = lo + Math.max(0.01, lo * 0.001); }

    this.targetLo = lo;
    this.targetHi = hi;

    if (!this.scaleReady) {
      this.lo = lo;
      this.hi = hi;
      this.scaleReady = true;
      return false;
    }

    // экспоненциальное сглаживание (постоянная времени ≈ 70 мс)
    const k = 1 - Math.exp(-dt / 70);
    const nlo = this.lo + (lo - this.lo) * k;
    const nhi = this.hi + (hi - this.hi) * k;
    const done = Math.abs(nlo - lo) < (hi - lo) * 1e-4 && Math.abs(nhi - hi) < (hi - lo) * 1e-4;
    this.lo = done ? lo : nlo;
    this.hi = done ? hi : nhi;
    return !done;
  }

  /* ── Помощники рисования ─────────────────────────────────── */

  _snap(v, lw) {
    const half = lw / 2;
    return Math.round((v - half) * this.dpr) / this.dpr + half;
  }

  _font(weight, size, tracking = 0) {
    const ctx = this.ctx;
    ctx.font = `${weight} ${size}px Inter, -apple-system, sans-serif`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${tracking}px`;
  }

  /**
   * Ширина цифры для текущего шрифта.
   *
   * Canvas 2D не умеет font-feature-settings, поэтому включить у Inter
   * табличные цифры через шрифт нельзя. Раскладываем числа посимвольно с
   * одинаковым шагом для цифр — иначе живые значения дёргают бейджи и
   * подписи осей при каждом обновлении.
   */
  _digitW() {
    const key = this.ctx.font + '|' + (this.ctx.letterSpacing || '');
    if (!this._digits || this._digits.key !== key) {
      let w = 0;
      for (const d of '0123456789') w = Math.max(w, this.ctx.measureText(d).width);
      this._digits = { key, w };
    }
    return this._digits.w;
  }

  /** Ширина строки с учётом одинакового шага цифр. */
  _tnumWidth(text) {
    const dw = this._digitW();
    let w = 0;
    for (const ch of text) {
      w += ch >= '0' && ch <= '9' ? dw : this.ctx.measureText(ch).width;
    }
    return w;
  }

  /** Рисует строку моноширинными цифрами. align: left | center | right. */
  _tnum(text, x, y, align = 'left') {
    const ctx = this.ctx;
    const dw = this._digitW();
    const total = this._tnumWidth(text);
    let cx = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
    const prev = ctx.textAlign;
    ctx.textAlign = 'left';
    for (const ch of text) {
      if (ch >= '0' && ch <= '9') {
        ctx.fillText(ch, cx + (dw - ctx.measureText(ch).width) / 2, y);
        cx += dw;
      } else {
        ctx.fillText(ch, cx, y);
        cx += ctx.measureText(ch).width;
      }
    }
    ctx.textAlign = prev;
  }

  /**
   * Базовая линия текста в строке высотой lineH — так, как её ставит CSS
   * (и Figma): (lineH − (ascent + descent)) / 2 + ascent. Метрики Inter:
   * ascent 0.96875 em, descent 0.2412 em.
   *
   * textBaseline = 'middle' для этого не годится: Chrome центрирует по
   * em-квадрату, Safari — по метрикам шрифта, и на iPhone текст в бейджах
   * садится ниже, чем в браузере на компьютере.
   */
  _baseline(top, lineH, size) {
    return top + (lineH - 1.20995 * size) / 2 + 0.96875 * size;
  }

  /** Базовая линия текста кегля size, строка которого отцентрована по cy. */
  _mid(cy, size) {
    return cy + (0.96875 - 1.20995 / 2) * size;
  }

  _roundRect(x, y, w, h, r) {
    const ctx = this.ctx;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
    else {
      const rr = Math.min(r, w / 2, h / 2);
      ctx.moveTo(x + rr, y);
      ctx.arcTo(x + w, y, x + w, y + h, rr);
      ctx.arcTo(x + w, y + h, x, y + h, rr);
      ctx.arcTo(x, y + h, x, y, rr);
      ctx.arcTo(x, y, x + w, y, rr);
      ctx.closePath();
    }
  }

  /**
   * Бейдж на линии: Cap + контент + Arrow (Figma Line.Price / Line.Position).
   * dir = 1 — клюв справа (линия позиции), dir = −1 — слева (шкала цен).
   */
  _badge(left, cy, text, fill, textColor, fontSize, weight, tracking, dir = 1) {
    const ctx = this.ctx;
    const contentW = this._badgeContentW(text, fontSize, weight, tracking);
    const total = CAP_W + contentW + ARROW_W;

    ctx.save();
    ctx.fillStyle = fill;
    ctx.translate(left, cy - BADGE_H / 2);
    if (dir < 0) { ctx.translate(total, 0); ctx.scale(-1, 1); }
    ctx.fill(CAP_PATH);
    // полперекрытия по краям, чтобы на стыках не проступала щель от сглаживания
    ctx.fillRect(CAP_W - 0.5, 0, contentW + 1, BADGE_H);
    ctx.translate(CAP_W + contentW, 0);
    ctx.fill(ARROW_PATH);
    ctx.restore();

    ctx.fillStyle = textColor;
    ctx.textBaseline = 'alphabetic';
    this._tnum(text, left + (dir > 0 ? CAP_W : ARROW_W) + contentW / 2, this._mid(cy, fontSize), 'center');
    return { left, right: left + total, width: total };
  }

  /** Ширина цветной середины бейджа: текст + Content px-2. */
  _badgeContentW(text, fontSize, weight, tracking) {
    this._font(weight, fontSize, tracking);
    return this._tnumWidth(text) + 4;
  }

  _dashed(x1, y1, x2, y2, color, dash) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = M.hair;
    ctx.setLineDash(dash);
    ctx.beginPath();
    if (y1 === y2) {
      const y = this._snap(y1, M.hair);
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
    } else {
      const x = this._snap(x1, M.hair);
      ctx.moveTo(x, y1);
      ctx.lineTo(x, y2);
    }
    ctx.stroke();
    ctx.restore();
  }

  /* ── Рендер ──────────────────────────────────────────────── */

  draw() {
    if (!this.series || !this.w) return;
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.fillStyle = C.bgTertiary;
    ctx.fillRect(0, 0, this.w, this.h);

    const ticks = this.priceTicks();

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.plotW, this.priceH);
    ctx.clip();
    if (this.look.grid) this.drawGrid(ticks);
    if (this.look.volume) this.drawVolume();
    if (this.type === 'line') this.drawLine();
    else this.drawCandles();
    this.drawIndicators();
    this.drawSignals();
    this.drawPriceExtremes();
    // своя линия позиции — только без слоя торговли (src/trade.js рисует свою)
    if (!this.trade && this.look.positions) this.drawPositionLine();
    if (this.aim && !this.aimPane) this.drawAimLines();
    ctx.restore();

    this.drawPriceBar(ticks);
    this.paneLegendHits = [];
    for (const sc of this.panes) sc.draw(this);
    this.drawHiddenPaneTags();
    this.drawTimeline();
    // вертикаль перекрестия — одна на график и все секции
    if (this.aim) this._aimVertical();
    if (this.look.priceLine) this.drawLastPriceTag();
    // слой торговли (позиция, заявки, новая заявка) — всегда: это суть прототипа
    if (this.trade) this.trade.drawOver();
    else if (this.look.positions) this.drawPositionPnl();
    this.drawIndicatorBadge();
    this.drawAlerts();
    // fullscreen: фон шапки и Fade под ней — поверх графика и бейджей, но
    // под метками перекрестия и легендой (в Figma легенда лежит над Fade)
    if (this.full) this.drawHeadFade();
    // метки перекрестия — поверх бейджей последней цены, позиции и алертов:
    // это то, на что сейчас смотрят
    if (this.aim) this.drawAimLabels();
    if (this.aim) this.drawCross();
    if (this.pressedDivider != null) this.panes[this.pressedDivider]?.drawPressed(this);
    // в режиме перекрестия легенду индикаторов заменяет колонка OHLC
    // А: в режиме перекрестия легенду заменяет колонка OHLC на канве.
    // Б: OHLC — полоса над графиком (HTML), легенда остаётся.
    // Fullscreen: OHLC в шапке (HTML) в обоих вариантах, легенда остаётся.
    if (this.aim && this.variant === 'a' && !this.full) this.drawOHLC();
    else this.drawIndicatorLegend();
  }

  /**
   * Fullscreen: под строкой тикера (32) — заливка bg/base/tertiary, от её
   * низа Fade (Figma, инстанс Fade 2:5792) высотой 64 в прозрачный: под
   * котировкой и OHLC график уже просвечивает. Во всю ширину, вместе со
   * шкалой цен — как в макете.
   */
  drawHeadFade() {
    const ctx = this.ctx;
    // горизонтальный: заливки под тикером нет, Fade 64 — от верха экрана
    const y0 = this.land ? 0 : M.fullHeadH;
    if (y0) {
      ctx.fillStyle = C.bgTertiary;
      ctx.fillRect(0, 0, this.w, y0);
    }
    // прозрачный конец — тот же цвет с нулевой альфой: через rgba(0,0,0,0)
    // середина фейда темнела бы
    const g = ctx.createLinearGradient(0, y0, 0, y0 + M.headFadeH);
    g.addColorStop(0, C.bgTertiary);
    g.addColorStop(1, `${C.bgTertiary.slice(0, 7)}00`);
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, this.w, M.headFadeH);
  }

  priceTicks() {
    const usable = this.yBottom - this.yTop;
    const span = this.hi - this.lo || 1;
    const step = niceStep((M.gridPriceTarget / usable) * span);
    const digits = step >= 100 ? 0 : 2;
    const out = [];
    const first = Math.ceil(this.lo / step) * step;
    for (let p = first; p <= this.hi + 1e-9; p += step) {
      out.push({ price: p, y: this.yOf(p), digits });
    }
    return out;
  }

  drawGrid(ticks) {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = M.hair;
    ctx.setLineDash([]);

    ctx.strokeStyle = C.gridLo;
    ctx.beginPath();
    for (const t of ticks) {
      const y = this._snap(t.y, M.hair);
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
    }
    ctx.stroke();
    this._vGrid(0, this.priceH);
    ctx.restore();
  }

  /** Вертикали сетки по подписям времени — от y0 до y1 (график и секции). */
  _vGrid(y0, y1) {
    const ctx = this.ctx;
    const { from, to } = this.timeRange();
    const step = labelStepFor(this.pitch);
    const minor = [];
    const major = [];
    for (let i = from; i <= to; i++) {
      if (i % step !== 0) continue;
      (isMajorBoundary(this.series, i) ? major : minor).push(this._snap(this.xOf(i), M.hair));
    }
    ctx.lineWidth = M.hair;
    ctx.setLineDash([]);
    ctx.strokeStyle = C.gridLo;
    ctx.beginPath();
    for (const x of minor) { ctx.moveTo(x, y0); ctx.lineTo(x, y1); }
    ctx.stroke();
    ctx.strokeStyle = C.gridHi;
    ctx.beginPath();
    for (const x of major) { ctx.moveTo(x, y0); ctx.lineTo(x, y1); }
    ctx.stroke();
  }

  drawVolume() {
    const { from, to } = this.visibleRange();
    const sr = this.scaleRange();
    let maxV = 0;
    for (let i = sr.from; i <= sr.to; i++) if (this.series.v[i] > maxV) maxV = this.series.v[i];
    if (maxV <= 0) return;

    const ctx = this.ctx;
    const base = this.priceH;
    const bodyW = Math.max(1, this.pitch * M.bodyRatio);
    ctx.fillStyle = C.volume;
    for (let i = from; i <= to; i++) {
      const hgt = (this.series.v[i] / maxV) * M.volumeH;
      if (hgt < 0.4) continue;
      const x = this.xOf(i) - bodyW / 2;
      ctx.fillRect(x, base - hgt, bodyW, hgt);
    }
  }

  drawCandles() {
    const ctx = this.ctx;
    const { from, to } = this.visibleRange();
    const bodyW = Math.max(1, this.pitch * M.bodyRatio);
    const wickW = Math.max(1 / this.dpr, Math.min(1, bodyW * 0.18));
    const s = this.series;
    const L = this.look;
    const cUp = L.up ?? C.grow;
    const cDown = L.down ?? C.fall;
    const cFlat = L.flat ?? C.neutral;

    for (let i = from; i <= to; i++) {
      const up = s.c[i] > s.o[i];
      const flat = s.c[i] === s.o[i];
      ctx.fillStyle = flat ? cFlat : up ? cUp : cDown;
      ctx.globalAlpha = flat ? L.flatA : up ? L.upA : L.downA;

      const cx = this.xOf(i);
      const yH = this.yOf(s.h[i]);
      const yL = this.yOf(s.l[i]);
      const yO = this.yOf(s.o[i]);
      const yC = this.yOf(s.c[i]);

      const wx = this._snap(cx - wickW / 2, 0);
      ctx.fillRect(wx, yH, Math.max(wickW, 1 / this.dpr), Math.max(yL - yH, 1 / this.dpr));

      const top = Math.min(yO, yC);
      const bh = Math.max(Math.abs(yC - yO), 1);
      ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Линейный график (Figma «Line chart», 2258:20834): цены закрытия, линия 2
   * data/graph/default, скруглённые стыки и концы.
   */
  drawLine() {
    const ctx = this.ctx;
    const { from, to } = this.visibleRange();
    const s = this.series;
    const L = this.look;
    ctx.save();
    ctx.strokeStyle = L.line ?? C.textBase;
    ctx.globalAlpha = L.lineA;
    ctx.lineWidth = L.lineW;
    ctx.lineJoin = 'round';
    // пунктиры — те же, что у линий индикаторов (DASHES)
    const dash = DASHES[L.lineType] ?? [];
    ctx.lineCap = dash.length ? 'butt' : 'round';
    ctx.setLineDash(dash.map((x) => x * L.lineW));
    ctx.beginPath();
    for (let i = from; i <= to; i++) {
      const x = this.xOf(i);
      const y = this.yOf(s.c[i]);
      if (i === from) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  lastPrice() {
    return this.series.c[this.series.length - 1];
  }

  /**
   * Линия последней цены с бейджем справа. В Figma Line.Price лежит поверх
   * шкалы цен, поэтому рисуется после неё, а пунктир доходит ровно до клюва.
   */
  drawLastPriceTag() {
    const s = this.series;
    const n = s.length;
    const price = s.c[n - 1];
    const text = fmtPrice(price, 2);
    // Цвет — от ряда: у линейного графика цвет линии (по умолчанию
    // data/graph/default, текст text/inverse/default — Line chart →
    // Line.Price), у свечей — цвет последней свечи (рост, падение, нейтральная
    // — как в drawCandles; по умолчанию текст text/ondark). Цвет сменили в
    // «Настройках графика» — текст text/onlight или text/ondark, какой
    // контрастнее (onColor, как у тегов легенды)
    const L = this.look;
    const line = this.type === 'line';
    const kind = line ? 'line' : s.c[n - 1] > s.o[n - 1] ? 'up' : s.c[n - 1] === s.o[n - 1] ? 'flat' : 'down';
    const base = { line: C.textBase, up: C.grow, down: C.fall, flat: C.neutral }[kind];
    const color = L[kind] ?? base;
    const ink = L[kind] ? onColor(color) : line ? C.textInverse : C.textOnDark;
    const y = Math.max(11, Math.min(this.priceH - 11, this.yOf(price)));
    const total = CAP_W + this._badgeContentW(text, 9, 400, 0.054) + ARROW_W;
    const left = this.w - 2 - total;

    this._dashed(0, y, left, y, color, [1, 2]);
    this._badge(left, y, text, color, ink, 9, 400, 0.054, -1);
  }

  drawPositionLine() {
    if (this.entryPrice == null) return;
    const y = this.yOf(this.entryPrice);
    if (y < -20 || y > this.priceH + 20) return;

    // бейдж слева (Figma: pl-4), затем pl-2 и пунктир до правого края
    // в горизонтальном — от safe zone (Line.Position → Frame x 56, бейдж +2)
    const b = this._badge(this.land ? this.safeL + 2 : 4, y, '100', C.grow, C.textOnDark, 12, 600, -0.12, 1);
    this._dashed(b.right + 2, y, this.plotW, y, C.grow, [1, 1]);
  }

  drawPriceBar(ticks) {
    const ctx = this.ctx;
    const x0 = this.plotW;
    ctx.fillStyle = C.bgTertiary;
    ctx.fillRect(x0, 0, M.priceBarW, this.priceH);

    // разделителя со свечами нет: в Proto 1 border-left у PriceBar убран

    this._font(400, 9, 0.054);
    ctx.fillStyle = C.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const cx = x0 + M.priceBarW / 2;
    for (const t of ticks) {
      if (t.y < 8 || t.y > this.priceH - 8) continue;
      this._tnum(fmtPrice(t.price, t.digits), cx, this._mid(t.y, 9), 'center');
    }
  }

  drawTimeline() {
    const ctx = this.ctx;
    const y0 = this.panesBottom;   // под секциями отдельной панели
    ctx.fillStyle = C.bgTertiary;
    ctx.fillRect(0, y0, this.w, M.timelineH);

    // и border-top у Timeline тоже

    this._font(400, 9, 0.054);
    ctx.fillStyle = C.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    const { from, to } = this.timeRange();
    const step = labelStepFor(this.pitch);
    const limit = this.plotW - 4;
    // формат — по реальному времени между подписями, а не по шагу свечи:
    // с ночными перерывами 30 свечей M30 — это почти сутки, не 15 часов
    const span = to > from
      ? ((timeAt(this.series, to) - timeAt(this.series, from)) / (to - from)) * step
      : step * this.series.stepSec;
    let prev = '';
    for (let i = from; i <= to; i++) {
      if (i % step !== 0) continue;
      const x = this.xOf(i);
      if (x < 16 || x > limit) continue;
      // сессии разной длины: две подписи могут попасть в один день — вторую не пишем
      const label = fmtAxisTime(timeAt(this.series, i), span);
      if (label === prev) continue;
      prev = label;
      this._tnum(label, x, this._mid(y0 + 16, 9), 'center');
    }

    // Scale type (Figma 2935:158513): валюта шкалы цен в ячейке 50 × 32 под
    // ней, Caption 9/Regular (трекинг 1,6 % — 0,144), text/base/secondary
    this._font(400, 9, 0.144);
    ctx.fillText('RUB', this.plotW + M.priceBarW / 2, this._mid(y0 + M.timelineH / 2, 9));
  }

  /**
   * PriceExtreme (Kit.Chart 4:38081): максимум и минимум полностью видимых
   * свечей — цена и стрелка arrow.turn.* 12 (icon/base/secondary), остриё
   * в 2 от кончика тени. Подпись уходит туда, где места больше: свеча в
   * правой половине — текст слева от стрелки, в левой — справа. Caption
   * 9/Medium·Tnum text/base/default; текст от стрелки через spacing/micro 2,
   * у верхней метки приподнят на 2 (pb 2), у нижней опущен (pt 2).
   */
  drawPriceExtremes() {
    // у линии теней нет — указывать стрелкой не на что
    if (!this.series || this.type === 'line') return;
    const s = this.series;
    const { from, to } = this.scaleRange();
    let iH = -1;
    let iL = -1;
    for (let i = from; i <= to; i++) {
      if (iH < 0 || s.h[i] > s.h[iH]) iH = i;
      if (iL < 0 || s.l[i] < s.l[iL]) iL = i;
    }
    if (iH < 0) return;
    const ctx = this.ctx;
    this._font(500, 9, 0.054);
    ctx.textBaseline = 'alphabetic';
    const mark = (i, price, up) => {
      const x = this.xOf(i);
      const y = this.yOf(price);
      if (y < 0 || y > this.priceH) return;
      const textLeft = x > this.plotW / 2;
      const a = EXTREME_ARROWS[`${textLeft ? 'right' : 'left'}-${up ? 'up' : 'down'}`];
      const ix = x - a.tip[0];
      const iy = up ? y + 2 - a.tip[1] : y - 2 - a.tip[1];
      ctx.save();
      ctx.translate(ix, iy);
      ctx.scale(0.5, 0.5);
      ctx.fillStyle = C.textSecondary;   // icon/base/secondary
      ctx.fill(a.path, 'evenodd');
      ctx.restore();
      const text = fmtPrice(price, 2);
      const cy = iy + (up ? 7 : 5);
      ctx.fillStyle = C.textBase;
      if (textLeft) this._tnum(text, ix - 2, this._mid(cy, 9), 'right');
      else this._tnum(text, ix + 12 + 2, this._mid(cy, 9), 'left');
    };
    mark(iH, s.h[iH], false);
    mark(iL, s.l[iL], true);
  }

  /** Горизонталь перекрестия на графике цены (в секции её рисует SubChart). */
  drawAimLines() {
    const { y } = this.aim;
    this._dashed(4, y, this.plotW, y, C.aimLine, [3, 3]);
  }

  /** Вертикаль перекрестия: через график и все секции, до таймлайна. */
  _aimVertical() {
    const { x } = this.aim;
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.plotW, this.panesBottom);
    ctx.clip();
    this._dashed(x, 0, x, this.panesBottom, C.aimLine, [3, 3]);
    ctx.restore();
  }

  drawAimLabels() {
    const ctx = this.ctx;
    const { x, y } = this.aim;
    const pane = this.aimPane;
    if (pane) pane.drawAimLabel(this);
    else this._aimPriceLabel(y);
    this._aimTimeLabel(x);
  }

  /** Цена под горизонталью и проценты до последней — только на графике цены. */
  _aimPriceLabel(y) {
    const ctx = this.ctx;
    const price = this.priceAt(y);
    const last = this.lastPrice();
    const pct = ((price - last) / last) * 100;

    /* — Price badge: белый прямоугольник, правый край на w − 2 — */
    this._font(400, 9, 0.054);
    const pText = fmtPrice(price, 2);
    const pw = this._tnumWidth(pText);
    const bw = pw + 12;   // padding 4 + внутренний px 2
    const bh = 20;
    const bx = this.w - 2 - bw;
    const by = Math.max(1, Math.min(this.priceH - bh - 1, y - bh / 2));
    this._roundRect(bx, by, bw, bh, 4);
    ctx.fillStyle = C.bgInverse;
    ctx.fill();
    ctx.fillStyle = C.textInverse;
    ctx.textBaseline = 'alphabetic';
    this._tnum(pText, bx + bw / 2, this._mid(by + bh / 2, 9), 'center');

    /* — проценты до последней цены, слева от бейджа — */
    const pctText = `${fmtPct(pct)} %`;
    this._font(400, 10, 0);
    ctx.fillStyle = pct >= 0 ? C.textPositive : C.textNegative;
    this._tnum(pctText, bx - 8, this._mid(y, 10), 'right');
  }

  _aimTimeLabel(x) {
    const ctx = this.ctx;
    /* — метка времени над таймлайном — */
    // время — под вертикальной линией, и в пустой зоне тоже
    const t = timeAt(this.series, this.aimIndex);
    const tTime = fmtClock(t);
    const tDate = fmtDate(t);
    this._font(500, 9, 0.054);
    const w1 = this._tnumWidth(tTime);
    this._font(400, 7, 0.112);
    const w2 = this._tnumWidth(tDate);
    const lw = Math.max(w1, w2) + 12;
    const lh = 24;
    // правым краем не дальше графика: в пустой зоне перекрестие доходит до
    // шкалы, а там у низа бейджи цен (позиция) — метка ушла бы под них
    const lx = Math.max(2, Math.min(this.plotW - lw, x - lw / 2));
    const ly = this.h - 4 - lh;
    this._roundRect(lx, ly, lw, lh, 4);
    ctx.fillStyle = C.bgInverse;
    ctx.fill();
    ctx.fillStyle = C.textInverse;
    this._font(500, 9, 0.054);
    this._tnum(tTime, lx + lw / 2, this._mid(ly + 8, 9), 'center');
    this._font(400, 7, 0.112);
    this._tnum(tDate, lx + lw / 2, this._mid(ly + 17, 7), 'center');
  }

  selectedAlert() {
    return this.alerts.find((a) => a.id === this.selectedAlertId) || null;
  }

  selectedIndicator() {
    return this.indicators.find((d) => d.id === this.selectedIndicatorId) || null;
  }

  /** Подписи индикатора: «SMA7» в легенде, «SMA7» в тегах шаблона,
      «SMA(7,0,Close)» в карусели — shortName и tag из справочника. */
  // SMA в легенде и заголовке — «MA» (Figma Proto 5: MA7, MA(7,0,Close));
  // в чипах шаблонов остаётся тег справочника (SMA7)
  indicatorName(d) { return withPeriod(d.cat === 'SMA' ? 'MA' : d.kind, d.period); }
  indicatorTag(d) { return withPeriod(d.tag, d.period); }
  indicatorTitle(d) {
    const set = SETTINGS[d.cat];
    const n = set?.titleN ?? d.params.length;
    // только настраиваемые: без полей (фракталы) — одно имя
    // titleParams — свой набор (EVWMA: константа вместо периода и множителя)
    // у отдельной панели — только числа: «RSI (14,30,70)», без «Close» и «SMMA»
    const ps = set?.titleParams ? set.titleParams(d.params)
      : d.params.slice(0, n).filter((p, i) => (!set || set.fields[i] !== null) && (!d.pane || typeof p === 'number'));
    const tag = d.cat === 'SMA' ? 'MA' : d.tag;
    // у отдельной панели имя из двух слов — через пробел: «MACD Histo (12,26,9)»
    return ps.length ? `${tag}${d.pane ? ' ' : ''}(${ps.join(',')})` : tag;
  }

  /** Цвет подписи индикатора: общий цвет линий, а у разноцветных — null
      (подпись остаётся цвета текста, Figma «3 colors»). */
  indicatorTextColor(d) {
    // без линий (фракталы, профиль объёма) — по цветам значков и заливок
    // уровни со своим цветом (нулевая линия) подпись не делают разноцветной
    const list = SETTINGS[d.cat]?.noLines ? fillStyles(d)
      : (d.styles ?? [{ color: d.color }]).filter((_, k) => !isLevelLine(d, k));
    const set = new Set(list.map((x) => x.color.toUpperCase()));
    return set.size > 1 ? null : d.color;
  }

  /** Цвет из палитры тулбара — всем линиям сразу. */
  setIndicatorColor(d, color) {
    d.color = color;
    applyLineColors(d, lineStyles(d).map((st, k) => (isLevelLine(d, k) ? st.color : color)));
    if (SETTINGS[d.cat]?.noLines) for (const st of fillStyles(d)) st.color = color;
  }

  /** Значение ряда в дробной позиции свечи — для попадания по линии. poly
      (зигзаг) соединяет точки через пропуски, step держит значение до следующего. */
  _seriesValueAt(v, fi, style) {
    const n = this.series.length;
    const i0 = Math.max(0, Math.min(n - 1, Math.floor(fi)));
    if (style === 'poly') {
      let a = i0; while (a >= 0 && Number.isNaN(v[a])) a--;
      let b = i0 + 1; while (b < n && Number.isNaN(v[b])) b++;
      if (a < 0 || b >= n) return NaN;
      return v[a] + ((v[b] - v[a]) * (fi - a)) / (b - a);
    }
    const i1 = Math.min(n - 1, i0 + 1);
    const v0 = v[i0];
    const v1 = v[i1];
    if (style === 'step' || style === 'dots') return v0;
    if (Number.isNaN(v0)) return v1;
    if (Number.isNaN(v1)) return v0;
    return v0 + (v1 - v0) * Math.max(0, Math.min(1, fi - i0));
  }

  /** Все линии индикатора с их стилями: основная + дополнительные. */
  _indLines(d) {
    const r = d.res;
    if (!r || r.volume) return [];
    return [{ v: r.main, style: r.mainStyle ?? 'line', alpha: 1 }, ...r.lines];
  }

  /** Видимая линия индикатора под точкой (x, y) — ближайшая в пределах IND_HIT. */
  indicatorAt(x, y) {
    if (x > this.plotW) return null;
    const pane = this.paneAt(y);
    if (pane) return pane.hitAt(this, x, y) ? pane.d : null;
    const fi = this.indexAt(x);
    let best = null;
    let bestDist = IND_HIT;
    for (const d of this.visibleIndicators) {
      for (const line of this._indLines(d)) {
        const v = this._seriesValueAt(line.v, fi, line.style);
        if (Number.isNaN(v)) continue;
        const dist = Math.abs(this.yOf(v) - y);
        if (dist <= bestDist) { best = d; bestDist = dist; }
      }
    }
    return best;
  }

  /** Бейдж легенды под точкой (зоны собираются при отрисовке). */
  legendAt(x, y) {
    const hit = this.legendHits.find((r) => x >= r.x - 2 && x <= r.x + r.w + 2 && y >= r.y - 4 && y <= r.y + r.h + 4);
    return hit ? this.indicators.find((d) => d.id === hit.id) : null;
  }

  /** Легенда секции отдельной панели под точкой. */
  paneLegendAt(x, y) {
    const hit = this.paneLegendHits.find((r) => x >= r.x - 2 && x <= r.x + r.w + 2 && y >= r.y - 4 && y <= r.y + r.h + 4);
    return hit ? this.indicators.find((d) => d.id === hit.id) : null;
  }

  /** Координаты колокольчика: у выделенного алерта он сдвинут левее бейджа. */
  _bellCx() {
    // Figma Line.Alert → Alert [323, 343] при ширине 393 — во всех состояниях,
    // иначе колокольчик прыгает при выделении
    return this.w - 60;
  }

  /** Алерты на графике — без черновика нового (draft: цену ещё не ввели). */
  liveAlerts() { return this.alerts.filter((a) => !a.draft); }

  /** Алерт, по колокольчику которого пришёлся тап (зона 32 × 24). */
  alertBellAt(x, y) {
    let best = null;
    let bestDist = 12;
    for (const a of this.liveAlerts()) {
      const cx = this._bellCx();
      if (Math.abs(x - cx) > 16) continue;
      const ay = this.yOf(a.price);
      if (ay < 0 || ay > this.priceH) continue;   // за обрезом колокольчика не видно
      const d = Math.abs(ay - y);
      if (d <= bestDist) { best = a; bestDist = d; }
    }
    return best;
  }

  /** Состояние линии по правилам макета (Default / Selected / Pressed / Inactive). */
  alertState(a) {
    if (a.id === this.selectedAlertId) {
      return this.pressedAlertId === a.id ? 'pressed' : 'selected';
    }
    // остальные — default; при выделенном алерте их ещё гасит drawAlerts
    return 'default';
  }

  /** Линия алерта под точкой: полоса 32 pt (±16) по всей ширине графика —
   *  выделение тапом в варианте Б. Зона касания линии — не меньше 32,
   *  как у линий торговли (src/trade.js). */
  alertLineAt(x, y) {
    if (x < 0 || x > this.plotW) return null;
    let best = null;
    let bestDist = 16;
    for (const a of this.liveAlerts()) {
      const ay = this.yOf(a.price);
      if (ay < 0 || ay > this.priceH) continue;
      const d = Math.abs(ay - y);
      if (d <= bestDist) { best = a; bestDist = d; }
    }
    return best;
  }

  /** Алерт под пальцем для перетаскивания — зона 32 (±16). */
  alertAt(y) {
    let best = null;
    let bestDist = 16;
    for (const a of this.liveAlerts()) {
      const d = Math.abs(this.yOf(a.price) - y);
      if (d <= bestDist) { best = a; bestDist = d; }
    }
    return best;
  }

  /**
   * Line.Alert поверх шкалы цен (Figma: Alert states).
   *   default  — приглушённый пунктир 1/2 и колокольчик, бейджа нет;
   *   selected — подложка 8, пунктир 1/1, drag handle посередине, бейдж-обводка;
   *   pressed  — подложка 20 и залитый бейдж, handle прячется под пальцем;
   *              вместо колокольчика — расстояние до последней цены в процентах
   *              (Figma Alert, 3929:45283: .Line.Position.Results).
   * Пока один алерт выделен, остальные целиком приглушены (ALERT_OTHERS) —
   * выделенный видно среди них сразу.
   */
  drawAlerts() {
    const ctx = this.ctx;
    const last = this.lastPrice();
    // алерт за пределами шкалы не должен залезать на таймлайн: режем по
    // области цен, у края линия уходит под обрез вместе с бейджем
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.w, this.priceH);
    ctx.clip();
    // Над чем сейчас проценты у шкалы: горизонталь перекрестия и линия
    // алерта, которую тянут пальцем, — колокольчики и комментарии других
    // алертов рядом приглушаем (ALERT_UNDER_AIM)
    const pressed = this.liveAlerts().find((x) => this.alertState(x) === 'pressed');
    const focus = [this.aim?.y, pressed && this.yOf(pressed.price)].filter((v) => v != null);
    // выделенный — последним, поверх соседей: его проценты не перекрывает
    // чужой колокольчик
    const order = this.liveAlerts().sort((p, q) => (p.id === this.selectedAlertId) - (q.id === this.selectedAlertId));
    for (const a of order) {
      const y = this.yOf(a.price);
      if (y < -ALERT_H || y > this.priceH + ALERT_H) continue;

      const state = this.alertState(a);
      const c = a.paused ? ALERT.paused : (a.price >= last ? ALERT.up : ALERT.down);
      const active = state === 'selected' || state === 'pressed';
      const bellCx = this._bellCx();
      const bellLeft = bellCx - ALERT_BELL / 2;   // линия и подложка — до колокольчика
      const badgeLeft = this.w - 2 - ALERT_BADGE_W;
      // нажатый: на месте колокольчика проценты, линия кончается перед ними
      const pct = state === 'pressed' ? this._alertPct(a.price, last, bellLeft + ALERT_BELL) : null;
      const lineEnd = pct ? pct.left : bellLeft;

      ctx.save();
      if (this.selectedAlertId != null && !active) ctx.globalAlpha *= ALERT_OTHERS;

      if (active) {
        const bandH = state === 'pressed' ? ALERT_H : 8;
        ctx.fillStyle = c.tint;
        // подложка процентов — тот же opacity 8, одной полосой с линией
        this._roundRect(0, y - bandH / 2, pct ? pct.right : bellLeft, bandH, 4);
        ctx.fill();
        if (state === 'selected') {
          // drag handle 16 × 2.5 посередине, от пунктира отступ 4 с каждой
          // стороны (Figma Select alert: 0–149.5 · 153.5–169.5 · 173.5–323)
          const hx = bellLeft / 2 - 8;
          this._dashed(0, y, hx - 4, y, c.line, [1, 1]);
          this._dashed(hx + 16 + 4, y, bellLeft, y, c.line, [1, 1]);
          ctx.fillStyle = c.line;
          this._roundRect(hx, y - 1.25, 16, 2.5, 1.25);
          ctx.fill();
        } else {
          this._dashed(0, y, lineEnd, y, c.line, [1, 1]);
        }
      } else {
        const note = this._alertNote(a, bellLeft);
        ctx.save();
        ctx.globalAlpha *= ALERT_DEFAULT;
        this._dashed(0, y, note ? note.left : bellLeft, y, c.line, [1, 2]);
        ctx.restore();
        // перекрестие или перетаскиваемый алерт зашли на линию: их проценты
        // у шкалы ложатся на колокольчик и комментарий — их приглушаем
        if (focus.some((fy) => Math.abs(fy - y) < AIM_NEAR)) ctx.globalAlpha *= ALERT_UNDER_AIM;
        if (note) this._drawAlertNote(note, y);
      }

      if (pct) this._drawAlertPct(pct, y);
      else this._bell(bellCx, y, c.line);

      if (state === 'pressed') {
        this._roundRect(badgeLeft, y - ALERT_H / 2, ALERT_BADGE_W, ALERT_H, 4);
        ctx.fillStyle = c.fill;
        ctx.fill();
        this._font(400, 9, 0.054);
        ctx.fillStyle = C.textOnDark;
        ctx.textBaseline = 'alphabetic';
        this._tnum(fmtPrice(a.price, 2), badgeLeft + ALERT_BADGE_W / 2, this._mid(y, 9), 'center');
      } else if (state === 'selected') {
        this._pill(badgeLeft, y, ALERT_BADGE_W, c.line, fmtPrice(a.price, 2));
      }

      ctx.restore();
    }
    ctx.restore();
  }

  /** Комментарий алерта на линии: где и какой ширины (null — комментария нет). */
  _alertNote(a, right) {
    const text = (a.comment ?? '').trim();
    if (!text) return null;
    this._font(400, 9, 0.144);
    const tw = this.ctx.measureText(text).width;
    const n = this.series?.length ?? 0;
    // правый край последней свечи; ушла за шкалу (график в прошлом) — места нет
    const edge = n ? this.xOf(n - 1) + (this.pitch * M.bodyRatio) / 2 + 1 : 0;
    const w = Math.min(tw, Math.max(NOTE_MIN, right - edge));
    return { text, left: right - w, right, clipped: w < tw - 0.5 };
  }

  _drawAlertNote(note, y) {
    const ctx = this.ctx;
    const w = note.right - note.left;
    ctx.save();
    ctx.beginPath();
    ctx.rect(note.left, y - 10, w, 20);
    ctx.clip();
    if (note.clipped) {
      // маска-фейд: текст гаснет к колокольчику
      const g = ctx.createLinearGradient(note.left, 0, note.right, 0);
      g.addColorStop(0, C.textTertiary);
      g.addColorStop(Math.max(0, 1 - NOTE_FADE / w), C.textTertiary);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
    } else ctx.fillStyle = C.textTertiary;
    this._font(400, 9, 0.144);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(note.text, note.left, this._mid(y, 9));
    ctx.restore();
  }

  /* .Line.Position.Results: px spacing/micro 2, число Caption 10/14 и знак
     «%» Caption 11/16 в слоте 8 через 2; text/positive|negative/hover — по
     знаку расстояния. Правый край — там, где кончается слот колокольчика. */
  _alertPct(price, last, right) {
    const v = ((price - last) / last) * 100;
    const text = fmtPct(v);
    this._font(400, 10, 0);
    const tw = this._tnumWidth(text);
    const width = 2 + tw + 2 + 8 + 2;
    return { text, tw, right, left: right - width, color: v >= 0 ? C.textPositiveHover : C.textNegativeHover };
  }

  _drawAlertPct(p, y) {
    const ctx = this.ctx;
    ctx.fillStyle = p.color;
    ctx.textBaseline = 'alphabetic';
    this._font(400, 10, 0);
    this._tnum(p.text, p.left + 2, this._mid(y, 10), 'left');
    this._font(400, 11, -0.055);
    ctx.textAlign = 'center';
    ctx.fillText('%', p.right - 2 - 4, this._mid(y, 11));
  }

  /** Бейдж-обводка шириной total: рамка 1 px, внутри — фон графика. */
  _pill(left, cy, total, color, text) {
    const ctx = this.ctx;
    const lw = 1;
    ctx.save();
    ctx.setLineDash([]);
    this._roundRect(left + lw / 2, cy - ALERT_H / 2 + lw / 2, total - lw, ALERT_H - lw, 4);
    // заливка обязательна: иначе сквозь бейдж просвечивают свечи и пунктир
    ctx.fillStyle = C.bgTertiary;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.stroke();
    ctx.restore();

    this._font(400, 9, 0.054);
    ctx.fillStyle = color;
    ctx.textBaseline = 'alphabetic';
    this._tnum(text, left + total / 2, this._mid(cy, 9), 'center');
  }

  /** bell.filled.24 в масштабе 12 (контур из Figma). */
  _bell(cx, cy, color) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx - 6, cy - 6);
    ctx.fillStyle = color;
    ctx.fill(BELL_PATH);
    ctx.restore();
  }

  /** Маркер пересечения: внешний крест 12 + внутренний 4 (Figma .Crosshair). */
  drawCross() {
    const ctx = this.ctx;
    const { x, y } = this.aim;
    const lw = M.hair;
    ctx.save();
    ctx.lineWidth = lw;
    ctx.setLineDash([]);
    const sx = this._snap(x, lw);
    const sy = this._snap(y, lw);

    ctx.strokeStyle = C.textBase;
    ctx.beginPath();
    ctx.moveTo(sx - 6, sy); ctx.lineTo(sx + 6, sy);
    ctx.moveTo(sx, sy - 6); ctx.lineTo(sx, sy + 6);
    ctx.stroke();

    ctx.strokeStyle = C.bgTertiary;
    ctx.beginPath();
    ctx.moveTo(sx - 2, sy); ctx.lineTo(sx + 2, sy);
    ctx.moveTo(sx, sy - 2); ctx.lineTo(sx, sy + 2);
    ctx.stroke();
    ctx.restore();
  }

  /** Legend.OHLC — колонка O H L C ↑ V, закреплена слева сверху (Tracking mode). */
  drawOHLC() {
    const ctx = this.ctx;
    const i = this.aimBar;
    const s = this.series;
    const up = s.c[i] >= s.o[i];
    // нулевое изменение (до 0,00 при округлении) — серым, как в варианте Б
    const flat = Math.round((s.c[i] - s.o[i]) * 100) === 0;
    const valueColor = flat ? C.textSecondary : up ? C.textPositive : C.textNegative;
    const pct = ((s.c[i] - s.o[i]) / s.o[i]) * 100;
    const d = priceDigits(s.c[i]);
    const rows = [
      ['O', fmtPrice(s.o[i], d), valueColor],
      ['H', fmtPrice(s.h[i], d), valueColor],
      ['L', fmtPrice(s.l[i], d), valueColor],
      ['C', fmtPrice(s.c[i], d), valueColor],
      [up ? '↑' : '↓', `${Math.abs(pct).toFixed(2).replace('.', ',')}%`, valueColor],
      ['V', fmtVolume(s.v[i]), C.textSecondary],
    ];

    // OHLC: px 8, py 4, строки 14 через 2, метка и значение через 4, 10 Medium
    this._font(500, 10, 0);
    let labelW = 0;
    let valueW = 0;
    for (const [label, value] of rows) {
      labelW = Math.max(labelW, ctx.measureText(label).width);
      valueW = Math.max(valueW, this._tnumWidth(value));
    }
    const rowH = 14;
    const bx = 16;
    const by = 3;
    const bw = 8 + labelW + 4 + valueW + 8;
    const bh = 4 + rows.length * rowH + (rows.length - 1) * 2 + 4;
    this._roundRect(bx, by, bw, bh, 6);
    ctx.fillStyle = C.ohlcBg;
    ctx.fill();

    ctx.textBaseline = 'alphabetic';
    rows.forEach(([label, value, color], k) => {
      const cy = this._baseline(by + 4 + k * (rowH + 2), rowH, 10);
      ctx.fillStyle = C.textSecondary;
      ctx.textAlign = 'left';
      ctx.fillText(label, bx + 8, cy);
      ctx.fillStyle = color;
      this._tnum(value, bx + 8 + labelW + 4, cy, 'left');
    });
  }

  /* ── Индикаторы ──────────────────────────────────────────── */

  drawIndicators() {
    const ctx = this.ctx;
    const { from, to } = this.visibleRange();
    ctx.save();
    ctx.lineWidth = IND_LINE_W;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash([]);
    for (const d of this.visibleIndicators) {
      const r = d.res;
      // прозрачность из палитры — только у линий; подписи и бейджи без неё
      const alpha = d.opacity ?? 1;
      ctx.strokeStyle = d.color;
      ctx.fillStyle = d.color;
      if (r.zones) this._indZones(r.zones, from, to, fillStyles(d), alpha);
      if (r.fill) {
        const fs = fillStyles(d);
        // a выше b — первая заливка (рост), ниже — вторая (падение)
        for (const [k, sign] of [[0, 1], [1, -1]]) {
          const st = fs[k] ?? { color: d.color, opacity: FILL_ALPHA };
          ctx.globalAlpha = alpha * st.opacity;
          ctx.fillStyle = st.color;
          this._indFill(r.fill[0], r.fill[1], from, to, sign);
        }
        ctx.fillStyle = d.color;
      }
      if (r.vbp) this._indVbp(r.vbp, from, to, fillStyles(d), alpha);
      if (r.volume) {
        // заливка под линией до низа зоны объёмов (Volume MA: «Заливка»)
        const fl = SETTINGS[d.cat]?.fills ? fillStyles(d)[0] : null;
        if (fl) {
          ctx.globalAlpha = alpha * fl.opacity;
          ctx.fillStyle = fl.color;
          this._indArea(r.main, from, to, (v) => this._volumeY(v), this._volumeY(0));
        }
        // линия в зоне объёмов — со стилем из настроек, как остальные
        const st = lineStyles(d)[0];
        ctx.globalAlpha = alpha * st.opacity;
        ctx.strokeStyle = st.color;
        ctx.lineWidth = IND_LINE_W * st.width;
        const dash = DASHES[st.type] ?? [];
        ctx.lineCap = dash.length ? 'butt' : 'round';
        ctx.setLineDash(dash.map((x) => x * st.width));
        this._indPath(r.main, 'line', from, to, (v) => this._volumeY(v));
        ctx.lineWidth = IND_LINE_W;
        ctx.setLineDash([]);
        continue;
      }
      const styles = lineStyles(d);
      // трендовые (трейлинги, SAR): одна линия по участкам — стилем
      // нисходящего и восходящего тренда
      let parts = this._indLines(d);
      if (SETTINGS[d.cat]?.trend && r.trend) {
        const tp = trendParts(r);
        const [dn, up] = trendIdx(d);
        const two = [];
        two[dn] = { v: tp.dn, style: r.mainStyle ?? 'line' };
        two[up] = { v: tp.up, style: r.mainStyle ?? 'line' };
        parts = [...two, ...r.lines];
      }
      parts.forEach((line, k) => {
        const st = styles[k];
        ctx.globalAlpha = alpha * st.opacity;
        ctx.strokeStyle = st.color;
        ctx.fillStyle = st.color;
        ctx.lineWidth = IND_LINE_W * st.width;
        const dash = DASHES[st.type] ?? [];
        ctx.lineCap = dash.length ? 'butt' : 'round';
        ctx.setLineDash(dash.map((x) => x * st.width));
        this._indPath(line.v, line.style, from, to);
      });
      ctx.lineWidth = IND_LINE_W;
      ctx.lineCap = 'round';
      ctx.setLineDash([]);
      ctx.strokeStyle = d.color;
      ctx.fillStyle = d.color;
      // коэффициенты на линиях коррекции (ZigZag Retrace) — цветом их стиля
      if (r.labels) this._indLabels(r.labels, from, to, styles[1] ?? styles[0], alpha);
      if (r.marks) {
        // значки со своими стилями: у фракталов верхние — первый, нижние —
        // второй; у DMA номер стиля задаёт сам значок (fs)
        const fs = SETTINGS[d.cat]?.fills ? fillStyles(d) : null;
        this._indMarks(r.marks, from, to, fs, alpha);
      }
    }

    ctx.globalAlpha = 1;

    // Выделенный индикатор: маркеры на линии, как в TradingView — через
    // равное число свечей, привязанное к абсолютному индексу, чтобы при
    // панораме точки ехали вместе с линией, а не скользили по ней.
    const sel = this.selectedIndicator();
    if (sel && this.visibleIndicators.includes(sel) && !sel.res.noValue && !sel.res.volume
      && (sel.res.mainStyle ?? 'line') !== 'dots') {
      const step = Math.max(1, Math.round(M.selDotStep / this.pitch));
      // точка на конце линии — от неё идёт пунктир к бейджу цены; маркеры
      // ближе полшага к ней не рисуем, чтобы точки не слипались
      const end = this._legendIndex();
      for (let i = from - (from % step); i <= to; i += step) {
        if (i < from || i > end - step / 2) continue;
        this._indDot(i, sel);
      }
      this._indDot(end, sel);
    }
    ctx.restore();
  }

  /** Линия ряда v в стиле style; yFn — своя шкала (объём). */
  _indPath(v, style, from, to, yFn = (p) => this.yOf(p)) {
    const ctx = this.ctx;
    if (style === 'dots') {
      // точки SAR: толщина линии из настроек (1–5) — размер точки
      const k = 0.75 + 0.25 * (ctx.lineWidth / IND_LINE_W);
      const r = Math.max(1, Math.min(2, this.pitch * 0.18)) * k;
      for (let i = from; i <= to; i++) {
        if (Number.isNaN(v[i])) continue;
        ctx.beginPath();
        ctx.arc(this.xOf(i), yFn(v[i]), r, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }
    ctx.beginPath();
    let pen = false;
    let prevY = 0;
    // poly (зигзаг): точки редкие — начинаем с последней перед окном
    let a = from;
    if (style === 'poly') while (a > 0 && Number.isNaN(v[a])) a--;
    let b = to;
    if (style === 'poly') while (b < v.length - 1 && Number.isNaN(v[b])) b++;
    for (let i = a; i <= b; i++) {
      const val = v[i];
      if (Number.isNaN(val)) { if (style !== 'poly') pen = false; continue; }
      const x = this.xOf(i);
      const y = yFn(val);
      if (!pen) { ctx.moveTo(style === 'step' ? x - this.pitch / 2 : x, y); pen = true; }
      else if (style === 'step') { ctx.lineTo(x - this.pitch / 2, prevY); ctx.lineTo(x - this.pitch / 2, y); }
      else ctx.lineTo(x, y);
      if (style === 'step') ctx.lineTo(x + this.pitch / 2, y);
      prevY = y;
    }
    ctx.stroke();
  }

  /** Подписи посередине линий (коэффициенты ZigZag Retrace, «0,857»): как у
      Финама — плашка с обводкой цвета линии, текст тем же цветом. Макета
      нет — размеры по скриншоту приложения Финама: кегль 10, поля 3. */
  _indLabels(labels, from, to, st, alpha = 1) {
    const ctx = this.ctx;
    this._font(500, 10, 0);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const h = 14;
    for (const l of labels) {
      if (l.i < from - 1 || l.i > to + 1) continue;
      const x = this.xOf(l.i);
      const y = this.yOf(l.price);
      const w = ctx.measureText(l.text).width + 6;
      this._roundRect(x - w / 2, y - h / 2, w, h, 3);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = C.bgTertiary;
      ctx.fill();
      ctx.globalAlpha = alpha * st.opacity;
      ctx.fillStyle = st.color;
      ctx.globalAlpha = alpha * st.opacity * 0.16;
      ctx.fill();
      ctx.globalAlpha = alpha * st.opacity;
      ctx.strokeStyle = st.color;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.stroke();
      ctx.fillText(l.text, x, y + 0.5);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /** Зоны тренда (MA Trend): фон на всю высоту цены под свечами со
      знаком 1 — первым стилем (рост), −1 — вторым (падение). */
  _indZones(zones, from, to, fs, alpha = 1) {
    const ctx = this.ctx;
    const half = this.pitch / 2;
    for (const [sign, st] of [[1, fs[0]], [-1, fs[1]]]) {
      ctx.globalAlpha = alpha * st.opacity;
      ctx.fillStyle = st.color;
      let i = from;
      while (i <= to) {
        while (i <= to && zones[i] !== sign) i++;
        const a = i;
        while (i <= to && zones[i] === sign) i++;
        if (i > a) ctx.fillRect(this.xOf(a) - half, 0, (i - a) * this.pitch, this.priceH);
      }
    }
  }

  /** Область под рядом до уровня base (y) — заливка Volume MA. */
  _indArea(v, from, to, yFn, base) {
    const ctx = this.ctx;
    let i = from;
    while (i <= to) {
      while (i <= to && Number.isNaN(v[i])) i++;
      const a = i;
      while (i <= to && !Number.isNaN(v[i])) i++;
      if (i - a < 2) continue;
      ctx.beginPath();
      ctx.moveTo(this.xOf(a), base);
      for (let k = a; k < i; k++) ctx.lineTo(this.xOf(k), yFn(v[k]));
      ctx.lineTo(this.xOf(i - 1), base);
      ctx.closePath();
      ctx.fill();
    }
  }

  /** Заливка между двумя рядами (облако Ишимоку): sign 1 — там, где a
      выше b, −1 — где ниже; sign 0 — вся. Вне своей стороны контур идёт по
      b, на пересечении — через точку пересечения, так что половины облака
      стыкуются без зазора. */
  _indFill(a, b, from, to, sign = 0, yFn = (p) => this.yOf(p)) {
    const ctx = this.ctx;
    const top = (k) => (sign && (a[k] - b[k]) * sign < 0 ? b[k] : a[k]);
    let i = from;
    while (i <= to) {
      while (i <= to && (Number.isNaN(a[i]) || Number.isNaN(b[i]))) i++;
      const s0 = i;
      while (i <= to && !Number.isNaN(a[i]) && !Number.isNaN(b[i])) i++;
      if (i - s0 < 2) continue;
      ctx.beginPath();
      for (let k = s0; k < i; k++) {
        if (sign && k > s0) {
          const d0 = a[k - 1] - b[k - 1];
          const d1 = a[k] - b[k];
          if (d0 * d1 < 0) {
            const f = d0 / (d0 - d1);
            ctx.lineTo(this.xOf(k - 1 + f), yFn(b[k - 1] + (b[k] - b[k - 1]) * f));
          }
        }
        ctx.lineTo(this.xOf(k), yFn(top(k)));
      }
      for (let k = i - 1; k >= s0; k--) ctx.lineTo(this.xOf(k), yFn(b[k]));
      ctx.closePath();
      ctx.fill();
    }
  }

  /** Значки на свечах: фракталы — треугольники, паттерны — буквы. */
  _indMarks(marks, from, to, fs = null, alpha = 1) {
    const ctx = this.ctx;
    const base = Math.max(3, Math.min(5, this.pitch * 0.4));
    this._font(600, 8, 0);
    ctx.textAlign = 'center';
    ctx.globalAlpha = alpha;
    for (const m of marks) {
      if (m.i < from || m.i > to) continue;
      let sz = base;
      if (fs) {
        const st = fs[m.fs ?? (m.up ? 0 : 1)] ?? fs[0];
        ctx.fillStyle = st.color;
        ctx.globalAlpha = alpha * st.opacity;
        // толщина 1–5 — размер значка: от прежнего до вдвое больше
        sz = base * (0.75 + 0.25 * (st.width ?? 1));
      }
      const x = this.xOf(m.i);
      const y = this.yOf(m.price) + (m.up ? -(sz + 4) : sz + 4);
      if (m.text) {
        ctx.textBaseline = m.up ? 'alphabetic' : 'top';
        ctx.fillText(m.text, x, m.up ? y + sz : y - sz);
        continue;
      }
      // остриём наружу, как принято (MetaTrader, TradingView, описание
      // Финама): над вершиной — вверх, под впадиной — вниз. inward —
      // остриём к свече (сигналы DMA у Финама: продажа ▼ сверху, покупка ▲ снизу)
      ctx.beginPath();
      if (m.up !== !!m.inward) { ctx.moveTo(x - sz, y + sz / 2); ctx.lineTo(x + sz, y + sz / 2); ctx.lineTo(x, y - sz / 2); }
      else { ctx.moveTo(x - sz, y - sz / 2); ctx.lineTo(x + sz, y - sz / 2); ctx.lineTo(x, y + sz / 2); }
      ctx.closePath();
      ctx.fill();
    }
  }

  /** Профиль объёма по ценам видимых свечей: rows полос справа налево. */
  /** Профиль объёма: полоса строки — объём растущих свечей (fs[0], справа)
      и падающих (fs[1], левее), как «Рост» и «Падение» у Финама. */
  _indVbp(rows, from, to, fs, alpha = 1) {
    const s = this.series;
    const ctx = this.ctx;
    const lo = this.priceAt(this.priceH);
    const hi = this.priceAt(0);
    const step = (hi - lo) / rows;
    const up = new Float64Array(rows);
    const dn = new Float64Array(rows);
    for (let i = from; i <= Math.min(to, s.length - 1); i++) {
      const k = Math.floor(((s.h[i] + s.l[i]) / 2 - lo) / step);
      if (k >= 0 && k < rows) (s.c[i] >= s.o[i] ? up : dn)[k] += s.v[i];
    }
    let max = 0;
    for (let k = 0; k < rows; k++) max = Math.max(max, up[k] + dn[k]);
    max ||= 1;
    const w = this.plotW * 0.35;
    for (let k = 0; k < rows; k++) {
      const y = this.yOf(lo + (k + 1) * step);
      const h = Math.max(1, this.yOf(lo + k * step) - y - 2);
      const a = (up[k] / max) * w;
      const b = (dn[k] / max) * w;
      ctx.globalAlpha = alpha * fs[0].opacity;
      ctx.fillStyle = fs[0].color;
      ctx.fillRect(this.plotW - a, y + 1, a, h);
      ctx.globalAlpha = alpha * fs[1].opacity;
      ctx.fillStyle = fs[1].color;
      ctx.fillRect(this.plotW - a - b, y + 1, b, h);
    }
  }

  /** y в зоне объёмов — для Volume MA, той же шкалой, что и столбики. */
  _volumeY(v) {
    const sr = this.scaleRange();
    let maxV = 0;
    for (let i = sr.from; i <= sr.to; i++) if (this.series.v[i] > maxV) maxV = this.series.v[i];
    return this.priceH - (maxV > 0 ? (v / maxV) * M.volumeH : 0);
  }

  /** Маркер выделенного индикатора (Figma Ellipse 8 × 8): обводка 2 цвета линии, внутри фон. */
  /** Сигналы индикаторов, у которых они включены (кнопка в тулбаре). */
  drawSignals() {
    const { from, to } = this.visibleRange();
    const all = [];
    // и у индикаторов отдельной панели: их сигналы — на свечах графика
    for (const d of this.indicators) {
      if (d.hidden || !d.values || !d.signals || !d.signalList) continue;
      for (const sg of d.signalList) if (sg.i >= from && sg.i <= to) all.push({ ...sg, color: d.color });
    }
    if (!all.length) return;
    const ctx = this.ctx;
    const s = this.series;
    const line = this.type === 'line';
    // у линии теней нет — значок у точки закрытия
    const edge = (i, bull) => (line ? s.c[i] : bull ? s.l[i] : s.h[i]);
    ctx.save();
    for (const bull of [true, false]) {
      // значки, которые легли бы друг на друга (ближе ширины значка), —
      // одна стопка с числом у самой крайней свечи группы
      const side = all.filter((x) => x.bull === bull).sort((a, b) => a.i - b.i);
      const groups = [];
      for (const sg of side) {
        const g = groups.at(-1);
        if (g && this.xOf(sg.i) - this.xOf(g[0].i) < SIG) g.push(sg);
        else groups.push([sg]);
      }
      const k = bull ? SIG_BULL : SIG_BEAR;
      const color = bull ? C.grow : C.fall;
      for (const g of groups) {
        let at = g[0].i;
        for (const x of g) if (bull ? edge(x.i, bull) < edge(at, bull) : edge(x.i, bull) > edge(at, bull)) at = x.i;
        const y = this.yOf(edge(at, bull)) + (bull ? SIG_GAP : -SIG_GAP);
        const x = Math.round(this.xOf(at)) - SIG / 2;
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        if (g.length > 1) {
          ctx.translate(x, y - k.stackTip);
          ctx.fillStyle = color;
          ctx.fill(k.stack);
          this._font(600, 9, 0.144);
          ctx.fillStyle = C.textOnSignal;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(g.length), SIG / 2, k.countY);
          continue;
        }
        const sg = g[0];
        ctx.translate(x, y - k.tip);
        ctx.fillStyle = color;
        ctx.fill(k.body);
        if (sg.kind === 'fading') {
          ctx.fillStyle = bull ? C.fall : C.grow;
          ctx.fill(k.fade);
        }
        ctx.beginPath();
        ctx.arc(SIG / 2, k.dotY, SIG_DOT_R, 0, Math.PI * 2);
        ctx.fillStyle = sg.color;
        ctx.fill();
      }
    }
    ctx.restore();
  }

  _indDot(i, d) {
    const v = d.values[i];
    if (v == null || Number.isNaN(v)) return;
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.arc(this.xOf(i), this.yOf(v), 3, 0, Math.PI * 2);
    ctx.fillStyle = C.bgTertiary;
    ctx.fill();
    ctx.strokeStyle = d.color;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  /**
   * Индекс свечи, по которой легенда и бейдж показывают значения: в режиме
   * перекрестия — свеча под ним (чтобы сравнивать цену с индикатором),
   * иначе последняя видимая.
   */
  _legendIndex() {
    if (this.aim && this.aimIndex >= 0) return this.aimBar;
    return Math.max(0, Math.min(this.series.length - 1, Math.floor(this.indexAt(this.plotW))));
  }

  /** Цена выделенного индикатора на шкале — бейдж-обводка цвета линии. */
  drawIndicatorBadge() {
    const d = this.selectedIndicator();
    if (!d || !this.visibleIndicators.includes(d) || d.res.noValue || d.res.volume) return;
    const i = this._legendIndex();
    // Бейдж и пунктир у каждой линии, как в боевом приложении (у полос,
    // Аллигатора, Ишимоку — у всех, не только у основной): цвет — линии,
    // у основной трендовой — тренда на этой свече. Линии без значения на
    // этой свече (Chikou сдвинута в прошлое) — без бейджа
    const styles = lineStyles(d);
    const items = [];
    if (!Number.isNaN(d.values[i])) {
      items.push({ v: d.values[i], color: SETTINGS[d.cat]?.trend ? mainStyleAt(d, i).color : (styles[0]?.color ?? d.color) });
    }
    (d.res.lines ?? []).forEach((l, k) => {
      const st = styles[extraStyle(d, k)];
      if (Number.isNaN(l.v[i])) return;
      items.push({ v: l.v[i], color: st?.color ?? d.color });
    });
    if (!items.length) return;

    // Бейджи не налезают ни друг на друга, ни на бейджи последней цены и
    // позиции (те стоят на месте): соседи ближе ALERT_H + 2 расталкиваются
    // — поровну, а от неподвижного отходит только бейдж индикатора; пара
    // проходов сходится, края области цен держат. Пунктир остаётся на своей
    // цене, к сдвинутому бейджу он подходит сбоку
    const lo = 11;
    const hi = this.priceH - 11;
    const gap = ALERT_H + 2;
    const clampY = (y) => Math.max(lo, Math.min(hi, y));
    for (const it of items) it.y0 = it.y = clampY(this.yOf(it.v));
    const pins = [{ y: clampY(this.yOf(this.lastPrice())), pin: true }];
    if (this.entryPrice != null) {
      const py = this.yOf(this.entryPrice);
      if (py >= -20 && py <= this.priceH + 20) pins.push({ y: py, pin: true });
    }
    const all = [...items, ...pins];
    for (let pass = 0; pass < 12; pass++) {
      all.sort((a, b) => a.y - b.y);
      let moved = false;
      for (let k = 1; k < all.length; k++) {
        const a = all[k - 1];
        const b = all[k];
        const lack = gap - (b.y - a.y);
        if (lack <= 0.5 || (a.pin && b.pin)) continue;
        moved = true;
        if (a.pin) b.y = clampY(b.y + lack);
        else if (b.pin) a.y = clampY(a.y - lack);
        else { a.y = clampY(a.y - lack / 2); b.y = clampY(b.y + lack / 2); }
      }
      if (!moved) break;
    }

    const left = this.w - 2 - ALERT_BADGE_W;
    const ctx = this.ctx;
    // Line.Price: пунктир 0.5 (1 / 2) цвета линии от точки на конце до бейджа
    for (const it of items) this._dashed(this.xOf(i) + 4, it.y0, left, it.y0, it.color, [1, 2]);
    // Price badge: рамка 1 цвета линии, скругление 6, внутри фон графика,
    // текст text/base/default
    for (const it of items) {
      const y = it.y;
      this._roundRect(left, y - ALERT_H / 2, ALERT_BADGE_W, ALERT_H, 6);
      ctx.fillStyle = it.color;
      ctx.fill();
      this._roundRect(left + 1, y - ALERT_H / 2 + 1, ALERT_BADGE_W - 2, ALERT_H - 2, 5);
      ctx.fillStyle = C.bgTertiary;
      ctx.fill();
      this._font(400, 9, 0.054);
      ctx.fillStyle = C.textBase;
      ctx.textBaseline = 'alphabetic';
      this._tnum(fmtPrice(it.v, 2), left + ALERT_BADGE_W / 2, this._mid(y, 9), 'center');
    }
  }

  /**
   * Main Indicator — бейджи индикаторов слева сверху, по строке на класс
   * (MA, EMA). px 16, py 8; строки через 2, бейджи через 4; 11 Medium.
   * Скрытый индикатор — имя и eye.slash, выделенный — рамка 1 px.
   */
  drawIndicatorLegend() {
    const ctx = this.ctx;
    this.legendHits = [];
    const idx = this._legendIndex();
    const rows = [];
    for (const d of this.indicators) {
      if (d.pane) continue;   // у отдельной панели легенда в своей секции
      let row = rows.find((r) => r.kind === d.kind);
      if (!row) rows.push(row = { kind: d.kind, items: [] });
      row.items.push(d);
    }

    // А: py 8, строки через 2. Б (Main Indicator, Proto 2): py 4 + группа
    // py 2 — строки по 20.
    const b = this.variant === 'b';
    const rowH = 16;
    // в fullscreen легенда — под шапкой (Main Indicator на y 60 / 80); вне
    // его — под строкой OHLC (legendOffset, src/app.js)
    let y = (b ? 6 : 8) + (this.full ? this.legendTop : (this.legendOffset || 0));
    this._font(500, 11, -0.055);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    for (const row of rows) {
      // горизонтальный: Main Indicator → Indicator group x 56
      let x = this.land ? this.safeL : 16;
      for (const d of row.items) {
        const name = this.indicatorName(d);
        const v = d.values ? d.values[idx] : NaN;
        const value = Number.isNaN(v) ? '—' : d.res?.volume ? fmtVolume(v) : fmtPrice(v, 2);
        // у значковых индикаторов (фракталы, паттерны, зигзаг) числа нет — только имя
        const bare = d.res?.noValue && !d.hidden;
        // имя тоже табличными цифрами, как значение (Caption 11/Medium・Tnum)
        const nameW = this._tnumWidth(d.hidden || bare ? name : `${name}:`);
        // у канальных (BB, LRC, Ишимоку…) после основного — значения остальных
        // линий в их порядке и с их прозрачностью: верх, низ… Линии без
        // значения на этой свече (Chikou у Ишимоку сдвинута в прошлое) молчат
        const styles = lineStyles(d);
        // Разноцветные линии (Figma Main Indicator, 3707:20666): имя цвета
        // текста, значения — цветом своих линий, всё через 4
        const multi = !d.hidden && !bare && this.indicatorTextColor(d) == null;
        const gap = multi ? 4 : LEGEND_GAP;
        // Прозрачность линии в значениях: у разноцветных — нет (линии и так
        // различаются цветом), у одноцветных — по ней видно, где какая
        // линия, но не тусклее LEGEND_MIN_ALPHA: у полос, Аллигатора,
        // Ишимоку она по умолчанию 0,3–0,7, и цифры переставали читаться
        const extras = d.hidden || bare || !d.res ? [] : d.res.lines
          .map((l, k) => ({ l, st: styles[extraStyle(d, k)] }))
          .filter(({ l }) => !Number.isNaN(l.v[idx]))
          .map(({ l, st }) => ({
            text: fmtPrice(l.v[idx], 2), color: st.color,
            alpha: multi ? 1 : Math.max(LEGEND_MIN_ALPHA, st.opacity),
          }));
        const valueW = this._tnumWidth(value) + extras.reduce((sum, e) => sum + gap + this._tnumWidth(e.text), 0);
        const nameGap = multi ? 4 : 2;
        const contentW = d.hidden ? nameW + 2 + 16 : bare ? nameW : nameW + nameGap + valueW;
        const w = contentW + 4;
        // не влезает в строку — переносим, чтобы бейджи не уходили под шкалу
        const x0 = this.land ? this.safeL : 16;
        if (x > x0 && x + w > this.plotW - 8) { x = x0; y += rowH + (b ? 4 : 2); }

        const selected = this.legendAllSelected || d.id === this.selectedIndicatorId;
        let textColor = d.color;
        if (b) {
          // Б: подложка bg/glass/tertiary радиусом 3; у выделенного — заливка
          // цветом линии, текст — text/onlight или text/ondark, какой из них
          // контрастнее с заливкой (WCAG; любой цвет даёт так не меньше
          // ≈ 4,5:1 — синий, красный, фиолетовый средней яркости тоже).
          // У разноцветного выделенного (Indicators: Select state,
          // 5114:138532) заливка не цветом линии — значений несколько:
          // фон bg/inverse/default, имя text/inverse/default, значения —
          // цветами линий, но не ниже READABLE к фону (readableOn).
          if (selected && multi) {
            ctx.fillStyle = C.legendSelBg;
            this._roundRect(x, y, w, rowH, 3);
            ctx.fill();
          } else {
            ctx.fillStyle = selected ? d.color : C.legendBg;
            this._roundRect(x, y, w, rowH, 3);
            ctx.fill();
          }
          if (selected && !multi) textColor = onColor(d.color);
        } else if (selected) {
          // А: у выделенного вместо подложки — рамка 0.5
          // (spacing/divider-height) радиусом 3
          ctx.save();
          ctx.strokeStyle = d.color;
          ctx.lineWidth = M.hair;
          this._roundRect(x + M.hair / 2, y + M.hair / 2, w - M.hair, rowH - M.hair, 3);
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.fillStyle = C.legendBg;
          ctx.fillRect(x, y, w, rowH);
        }

        ctx.fillStyle = textColor;
        const cy = this._baseline(y, rowH, 11);
        if (d.hidden) {
          this._tnum(name, x + 2, cy, 'left');
          ctx.save();
          ctx.translate(x + 2 + nameW + 2, y);
          ctx.scale(16 / 24, 16 / 24);
          ctx.fill(EYE_SLASH, 'evenodd');
          ctx.restore();
        } else if (bare) {
          this._tnum(name, x + 2, cy, 'left');
        } else {
          // разноцветный выделенный (Б) — на bg/inverse: цвета под контраст
          const inv = selected && b && multi;
          const tone = (c) => (inv ? readableOn(c, C.legendSelBg) : c);
          if (multi) ctx.fillStyle = inv ? C.legendSelText : C.textBase;
          this._tnum(`${name}:`, x + 2, cy, 'left');
          let vx = x + 2 + nameW + nameGap;
          // у трендовых — цветом тренда на этой свече
          if (multi) ctx.fillStyle = tone(mainStyleAt(d, idx).color);
          this._tnum(value, vx, cy, 'left');
          vx += this._tnumWidth(value);
          for (const e of extras) {
            vx += gap;
            ctx.globalAlpha = e.alpha;
            // у разноцветных линий значение — цветом своей линии
            ctx.fillStyle = selected && b && !multi ? textColor : tone(e.color);
            this._tnum(e.text, vx, cy, 'left');
            vx += this._tnumWidth(e.text);
          }
          ctx.globalAlpha = 1;
        }
        this.legendHits.push({ id: d.id, x, y, w, h: rowH });
        x += w + 4;
      }
      y += rowH + (b ? 4 : 2);
    }
    const bottom = rows.length ? y : 0;
    if (bottom !== this.legendBottom) { this.legendBottom = bottom; this.invalidate(); }
  }


  /**
   * Теги скрытых индикаторов отдельной панели — внизу графика цены
   * (макет «Hidden», 5992:67978 → Main Indicator 5992:69141): блок px 16
   * py 4, группа py 2 с переносом через 4, тег Legend.OHLC.Mobile — фон
   * bg/glass/tertiary радиусом 3, px 2, имя text/base/default 11 Medium и
   * eye.slash 16 через 4. Не влезают в строку — следующая встаёт выше.
   * Выделенный — как легенда секции: в Б фон bg/inverse, в А рамка 0.5.
   */
  drawHiddenPaneTags() {
    const list = this.indicators.filter((d) => d.pane && d.hidden);
    this.hiddenTagsH = 0;
    if (!list.length) return;
    const ctx = this.ctx;
    const b = this.variant === 'b';
    const rowH = 16;
    this._font(500, 11, -0.055);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const items = list.map((d) => {
      const name = this.indicatorName(d);
      const nameW = this._tnumWidth(name);
      return { d, name, nameW, w: 2 + nameW + 4 + 16 + 2 };
    });
    // раскладка снизу вверх: нижняя строка — у низа графика (−4 −2)
    const rows = [[]];
    // теги скрытых секций — тоже от safe zone в горизонтальном
    const x0 = this.land ? this.safeL : 16;
    let x = x0;
    for (const it of items) {
      if (x > x0 && x + it.w > this.plotW - 8) { rows.push([]); x = x0; }
      it.x = x;
      rows[rows.length - 1].push(it);
      x += it.w + 4;
    }
    let y = this.priceH - 6 - rowH;
    for (let r = rows.length - 1; r >= 0; r--) {
      for (const { d, name, nameW, w, x: tx } of rows[r]) {
        const selected = this.legendAllSelected || d.id === this.selectedIndicatorId;
        const inv = selected && b;
        ctx.fillStyle = inv ? C.legendSelBg : C.legendBg;
        this._roundRect(tx, y, w, rowH, 3);
        ctx.fill();
        if (selected && !b) {
          ctx.save();
          ctx.strokeStyle = d.color;
          ctx.lineWidth = M.hair;
          this._roundRect(tx + M.hair / 2, y + M.hair / 2, w - M.hair, rowH - M.hair, 3);
          ctx.stroke();
          ctx.restore();
        }
        ctx.fillStyle = inv ? C.legendSelText : C.textBase;
        this._tnum(name, tx + 2, this._baseline(y, rowH, 11), 'left');
        ctx.save();
        ctx.translate(tx + 2 + nameW + 4, y);
        ctx.scale(16 / 24, 16 / 24);
        ctx.fill(EYE_SLASH, 'evenodd');
        ctx.restore();
        this.paneLegendHits.push({ id: d.id, x: tx, y, w, h: rowH });
      }
      y -= rowH + 4;
    }
    // сколько занято над низом графика — водяной знак встаёт выше (src/app.js)
    this.hiddenTagsH = this.priceH - (y + rowH + 4) + 2;
  }

  /**
   * P&L позиции на шкале (Figma Line.Position → Price badge, 983:52465):
   * плашка 46 × 20 у правого края (p 2), рамка 1 px цвета bg/positive/secondary
   * с фоном графика внутри, текст Caption 9 цвета результата.
   */
  drawPositionPnl() {
    if (this.entryPrice == null) return;
    const y = this.yOf(this.entryPrice);
    if (y < -20 || y > this.priceH + 20) return;
    const pct = ((this.lastPrice() - this.entryPrice) / this.entryPrice) * 100;
    const up = pct >= 0;
    const text = `${up ? '+' : '−'}${Math.abs(pct).toFixed(2).replace('.', ',')}%`;

    const left = this.w - 2 - ALERT_BADGE_W;

    const ctx = this.ctx;
    const top = y - ALERT_H / 2;
    this._roundRect(left, top, ALERT_BADGE_W, ALERT_H, 6);
    ctx.fillStyle = up ? C.positiveSecondary : C.negativeSecondary;
    ctx.fill();
    this._roundRect(left + 1, top + 1, ALERT_BADGE_W - 2, ALERT_H - 2, 5);
    ctx.fillStyle = C.bgTertiary;
    ctx.fill();

    this._font(400, 9, 0.054);
    ctx.fillStyle = up ? C.textPositive : C.textNegative;
    ctx.textBaseline = 'alphabetic';
    this._tnum(text, left + ALERT_BADGE_W / 2, this._mid(y, 9), 'center');
  }
}

function round2(v) { return Math.round(v * 100) / 100; }
function priceDigits(v) { return v >= 1000 ? 1 : v >= 10 ? 2 : 3; }
