/**
 * Ряды котировок.
 *
 * Источник — MOEX ISS (iss.moex.com), тикер GAZP, режим TQBR.
 * Данные упакованы в src/data.js: дельты времени в минутах + плоские
 * массивы OHLCV. Времена хранятся как epoch-секунды, соответствующие
 * биржевому (московскому) времени, поэтому форматируются UTC-методами —
 * так подписи не зависят от таймзоны устройства.
 *
 * С биржи приходят четыре базовых ряда: M1 (неделя), M10, H1 и D. Остальные
 * таймфреймы шторки «Таймфрейм графика» собираются из них: свечи склеиваются
 * по корзинам времени (M15 — по четверти часа, H4 — по 4 часа от полуночи,
 * W — с понедельника, MN — с 1-го числа, QR — с начала квартала).
 */
import { RAW } from './data.js';

function decode(set) {
  const n = set.o.length;
  const t = new Float64Array(n);
  let acc = set.t0;
  for (let i = 0; i < n; i++) {
    acc += set.dt[i] * 60;
    t[i] = i === 0 ? set.t0 : acc;
  }
  // первый элемент: dt[0] === 0, поэтому acc корректен и дальше
  return {
    t,
    o: Float64Array.from(set.o),
    h: Float64Array.from(set.h),
    l: Float64Array.from(set.l),
    c: Float64Array.from(set.c),
    v: Float64Array.from(set.v),
    length: n,
  };
}

const DAY = 86400;

/** Склейка свечей ряда src по корзинам bucket(t) → начало корзины. */
function aggregate(src, bucket) {
  const t = [], o = [], h = [], l = [], c = [], v = [];
  let cur = NaN;
  for (let i = 0; i < src.length; i++) {
    const b = bucket(src.t[i]);
    if (b !== cur) {
      cur = b;
      t.push(b); o.push(src.o[i]); h.push(src.h[i]); l.push(src.l[i]); c.push(src.c[i]); v.push(src.v[i]);
    } else {
      const k = t.length - 1;
      if (src.h[i] > h[k]) h[k] = src.h[i];
      if (src.l[i] < l[k]) l[k] = src.l[i];
      c[k] = src.c[i];
      v[k] += src.v[i];
    }
  }
  return {
    t: Float64Array.from(t), o: Float64Array.from(o), h: Float64Array.from(h),
    l: Float64Array.from(l), c: Float64Array.from(c), v: Float64Array.from(v), length: t.length,
  };
}

const every = (sec) => (t) => Math.floor(t / sec) * sec;
const weekStart = (t) => {
  const day = Math.floor(t / DAY);
  return (day - ((new Date(day * DAY * 1000).getUTCDay() + 6) % 7)) * DAY;   // понедельник
};
const monthStart = (t) => {
  const d = new Date(t * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
};
const quarterStart = (t) => {
  const d = new Date(t * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (d.getUTCMonth() % 3), 1) / 1000;
};

/**
 * Таймфреймы в порядке шторки (Figma Menu.TimeFrame.Mobile; часы — как на
 * вебе: H1, H2, H3, H4, H6, H8, H12). base — базовый ряд, bucket — склейка.
 * M20 и M30 собираются из M10 (в нём два месяца), M12 и M15 — только из M1.
 */
const M = 60;
const H = 3600;
export const TIMEFRAMES = {
  M1: { group: 'min', base: 'm1', stepSec: M },
  M2: { group: 'min', base: 'm1', stepSec: 2 * M, bucket: every(2 * M) },
  M3: { group: 'min', base: 'm1', stepSec: 3 * M, bucket: every(3 * M) },
  M4: { group: 'min', base: 'm1', stepSec: 4 * M, bucket: every(4 * M) },
  M5: { group: 'min', base: 'm1', stepSec: 5 * M, bucket: every(5 * M) },
  M6: { group: 'min', base: 'm1', stepSec: 6 * M, bucket: every(6 * M) },
  M10: { group: 'min', base: 'm10', stepSec: 10 * M },
  M12: { group: 'min', base: 'm1', stepSec: 12 * M, bucket: every(12 * M) },
  M15: { group: 'min', base: 'm1', stepSec: 15 * M, bucket: every(15 * M) },
  M20: { group: 'min', base: 'm10', stepSec: 20 * M, bucket: every(20 * M) },
  M30: { group: 'min', base: 'm10', stepSec: 30 * M, bucket: every(30 * M) },
  H1: { group: 'hour', base: 'h1', stepSec: H },
  H2: { group: 'hour', base: 'h1', stepSec: 2 * H, bucket: every(2 * H) },
  H3: { group: 'hour', base: 'h1', stepSec: 3 * H, bucket: every(3 * H) },
  H4: { group: 'hour', base: 'h1', stepSec: 4 * H, bucket: every(4 * H) },
  H6: { group: 'hour', base: 'h1', stepSec: 6 * H, bucket: every(6 * H) },
  H8: { group: 'hour', base: 'h1', stepSec: 8 * H, bucket: every(8 * H) },
  H12: { group: 'hour', base: 'h1', stepSec: 12 * H, bucket: every(12 * H) },
  D: { group: 'day', base: 'd1', stepSec: DAY },
  W: { group: 'day', base: 'd1', stepSec: 7 * DAY, bucket: weekStart },
  MN: { group: 'day', base: 'd1', stepSec: 30 * DAY, bucket: monthStart, next: (t) => monthStart(t + 32 * DAY) },
  QR: { group: 'day', base: 'd1', stepSec: 91 * DAY, bucket: quarterStart, next: (t) => quarterStart(t + 93 * DAY) },
};
/** Порядок по возрастанию — так они стоят в шторке. */
export const TF_ORDER = Object.keys(TIMEFRAMES);

const CACHE = new Map();
function frame(tfName) {
  if (!CACHE.has(tfName)) {
    const tf = TIMEFRAMES[tfName];
    const base = CACHE.get(tf.base) ?? decode(RAW[tf.base]);
    CACHE.set(tf.base, base);
    const f = tf.bucket ? aggregate(base, tf.bucket) : base;
    f.session = sessionTemplate(f);
    CACHE.set(tfName, f);
  }
  return CACHE.get(tfName);
}

/**
 * Расписание торгов, снятое с самой истории: для каждого дня недели —
 * времена свечей самого полного такого дня за последние 30 (по выходным
 * сессия короче). Нужно, чтобы достроить ось времени за последней свечой:
 * ночные перерывы и дни без торгов пропускаются так же, как в истории.
 */
function sessionTemplate(f) {
  const days = new Map();
  const since = f.t[f.length - 1] - 30 * DAY;
  for (let i = f.length - 1; i >= 0 && f.t[i] >= since; i--) {
    const day = Math.floor(f.t[i] / DAY);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(f.t[i] - day * DAY);
  }
  const byWeekday = new Map();
  for (const [day, tods] of days) {
    const wd = new Date(day * DAY * 1000).getUTCDay();
    if (tods.length > (byWeekday.get(wd)?.length ?? 0)) byWeekday.set(wd, tods.sort((a, b) => a - b));
  }
  return byWeekday;
}

function nextSessionTime(byWeekday, t) {
  let day = Math.floor(t / DAY);
  const today = byWeekday.get(new Date(day * DAY * 1000).getUTCDay()) ?? [];
  const next = today.find((s) => s > t - day * DAY);
  if (next != null) return day * DAY + next;
  let slots;
  do slots = byWeekday.get(new Date(++day * DAY * 1000).getUTCDay()); while (!slots);
  return day * DAY + slots[0];
}

/** Время свечи i; за последней — продолжение по расписанию торгов. */
export function timeAt(series, i) {
  const n = series.length;
  if (i < n) return series.t[i];
  const future = series.future;
  const next = TIMEFRAMES[series.tf].next;
  while (future.length <= i - n) {
    const prev = future.length ? future[future.length - 1] : series.t[n - 1];
    future.push(next ? next(prev) : nextSessionTime(series.session, prev));
  }
  return future[i - n];
}

/** Кнопки Chart.RangeSpan: глубина периода от последней свечи и его
 *  таймфрейм — как на вебе (trading.finam.ru), независимо от выбранного
 *  в шторке: период подставляет свои свечи, а не подстраивается под
 *  прошлый выбор. */
export const RANGES = {
  '1D': { days: 0, tf: 'M10' },   // текущая торговая сессия — с начала её суток
  '5D': { days: 7, tf: 'M30' },
  '1M': { days: 31, tf: 'H4' },
  '3M': { days: 92, tf: 'D' },
  '6M': { days: 183, tf: 'W' },
  YTD: { ytd: true, tf: 'W' },
  '1Y': { days: 365, tf: 'W' },
  '5Y': { days: 5 * 365, tf: 'MN' },
  ALL: { all: true, tf: 'MN' },
};

/** Начало периода (epoch-секунды) для ряда, оканчивающегося в lastT. */
export function rangeStart(rangeName, lastT) {
  const r = RANGES[rangeName];
  if (r.all) return -Infinity;
  const d = new Date(lastT * 1000);
  if (r.ytd) return Date.UTC(d.getUTCFullYear(), 0, 1) / 1000;
  const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
  return dayStart - r.days * DAY;
}

/** Индекс первой свечи с t >= from (бинарный поиск). */
export function indexFrom(series, from) {
  let lo = 0;
  let hi = series.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (series.t[mid] < from) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Вся история таймфрейма. Объект ряда новый на каждый вызов — в нём живёт
 * кэш «будущих» времён оси (timeAt), сами массивы общие.
 * @returns {{t:Float64Array,o:Float64Array,h:Float64Array,l:Float64Array,c:Float64Array,v:Float64Array,length:number,stepSec:number,tf:string}}
 */
export function getSeries(tfName) {
  const f = frame(tfName);
  return {
    t: f.t, o: f.o, h: f.h, l: f.l, c: f.c, v: f.v,
    length: f.length,
    stepSec: TIMEFRAMES[tfName].stepSec,
    tf: tfName,
    session: f.session,
    future: [],   // времена за последней свечой, наполняет timeAt()
  };
}

/* ── Форматирование ───────────────────────────────────────── */

const pad = (n) => (n < 10 ? '0' + n : String(n));
const NBSP = ' ';

/**
 * 3407,5 → «3407,50». Разряды не разделяются — так набраны все
 * числовые строки в макете (Price string, ось цены, OHL).
 */
export function fmtPrice(value, digits = 2, group = false) {
  if (!Number.isFinite(value)) return '—';
  const s = Math.abs(value).toFixed(digits);
  const [int, frac] = s.split('.');
  const head = group ? int.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP) : int;
  const sign = value < 0 ? '−' : '';
  return sign + head + (frac ? ',' + frac : '');
}

/** Компактный объём: 6672K, 1,2M. */
export function fmtVolume(v) {
  if (!Number.isFinite(v)) return '—';
  if (v >= 1e9) return (v / 1e9).toFixed(1).replace('.', ',') + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(1).replace('.', ',') + 'M';
  if (v >= 1e3) return Math.round(v / 1e3) + 'K';
  return String(Math.round(v));
}

export function fmtPct(v, digits = 2) {
  return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(digits).replace('.', ',');
}

/**
 * Подпись оси времени по расстоянию между подписями spanSec: меньше суток —
 * часы, до квартала — день.месяц, дальше — месяц.год. Так вписанный период
 * (H6 на месяц, W на год) подписан датами, а не повторяющимися часами.
 */
export function fmtAxisTime(sec, spanSec) {
  const d = new Date(sec * 1000);
  if (spanSec >= 90 * DAY) return pad(d.getUTCMonth() + 1) + '.' + String(d.getUTCFullYear()).slice(2);
  if (spanSec >= DAY) return pad(d.getUTCDate()) + '.' + pad(d.getUTCMonth() + 1);
  return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
}

export function fmtClock(sec) {
  const d = new Date(sec * 1000);
  return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
}

export function fmtDate(sec) {
  const d = new Date(sec * 1000);
  return pad(d.getUTCDate()) + '.' + pad(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear();
}

/** Начало «крупной» вертикальной линии: смена суток (внутри дня), месяца (D, W) или года (MN, QR). */
export function isMajorBoundary(series, i) {
  if (i === 0) return false;
  const a = new Date(timeAt(series, i - 1) * 1000);
  const b = new Date(timeAt(series, i) * 1000);
  if (series.tf === 'MN' || series.tf === 'QR') return a.getUTCFullYear() !== b.getUTCFullYear();
  if (TIMEFRAMES[series.tf].group === 'day') return a.getUTCMonth() !== b.getUTCMonth();
  return a.getUTCDate() !== b.getUTCDate();
}
