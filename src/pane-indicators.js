/**
 * Индикаторы отдельной панели (каталог: placement = pane) — расчёт и
 * настройки. Рисует их SubChart (src/sub-chart.js), формат результата
 * описан там же: main, lines (уровни — level), hist / up, bands.
 *
 * Параметры, умолчания и стили — из движка графика Финама
 * (docs/indicators/indicators-settings.json), формулы — из его бандла
 * (калькуляторы *Calculator). Оформление — по макету MACD Histogram
 * (5987:118607): основная линия цвета индикатора, уровни (ноль, границы,
 * середина) — серые border/base/strong, заливки и гистограммы — токены
 * роста и падения.
 *
 * Модуль дописывает OVERLAYS и SETTINGS из src/indicators.js при импорте.
 */

import {
  OVERLAYS, SETTINGS, MA_TYPES,
  NaNs, price, sma, smma, wma, highest, lowest, rollStd, linreg,
  PERIOD, NUM, SELECT, PRICE, MA_TYPE,
} from './indicators.js';

/* ── Средние, как в движке ───────────────────────────────── */

/** EMA движка (EMASequence): α = 2/(n+1), стартует с первого значения ряда
    (не с SMA), первое видимое — через n − 1 свечу. Пропуск в ряду рвёт
    расчёт: дальше — с нового старта. */
function emaF(x, p, alpha = 2 / (p + 1)) {
  const n = x.length;
  const out = NaNs(n);
  let prev = NaN;
  let run = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    if (Number.isNaN(v)) { prev = NaN; run = 0; continue; }
    prev = run ? prev + alpha * (v - prev) : v;
    run++;
    if (run >= p) out[i] = prev;
  }
  return out;
}
/** Тип MA по полю maType (SMA / WMA / EMA / SMMA); период 1 — ряд как есть. */
const maF = (type) => (x, p) => {
  if (p <= 1) return Float64Array.from(x);
  return (({ WMA: wma, EMA: emaF, SMMA: smma })[type] ?? sma)(x, p);
};

/* ── Ряды результата ─────────────────────────────────────── */

const line = (v) => ({ v, style: 'line', alpha: 1 });
/** Уровень: горизонталь на всю ширину (ноль, граница, середина); off —
    не рисуется (граница Aroon Osc и PMO в нуле, %R в −50), но по ней
    считается заливка. */
const level = (n, value, off = false) => ({ v: new Float64Array(n).fill(value), style: 'line', alpha: 1, level: true, off });

const map = (n, fn) => {
  const out = NaNs(n);
  for (let i = 0; i < n; i++) out[i] = fn(i);
  return out;
};
const nan0 = (x) => x.map((v) => (Number.isFinite(v) ? v : 0));
const diff = (x, p = 1) => map(x.length, (i) => (i >= p ? x[i] - x[i - p] : NaN));
const roc = (x, p) => map(x.length, (i) => (i >= p ? ((x[i] - x[i - p]) / x[i - p]) * 100 : NaN));
const rollSum = (x, p) => {
  const n = x.length;
  const out = NaNs(n);
  for (let i = p - 1; i < n; i++) {
    let s = 0;
    for (let j = i - p + 1; j <= i; j++) s += x[j];
    out[i] = s;
  }
  return out;
};
/** max / min по окну p; до заполнения окна — NaN. */
const rollMax = (x, p) => map(x.length, (i) => (i >= p - 1 ? highest(x, p, i) : NaN));
const rollMin = (x, p) => map(x.length, (i) => (i >= p - 1 ? lowest(x, p, i) : NaN));
/** TR: на первой свече — H − L. */
const trueRange = (s) => map(s.length, (i) => (i
  ? Math.max(s.h[i], s.c[i - 1]) - Math.min(s.l[i], s.c[i - 1])
  : s.h[i] - s.l[i]));
/** CLV · V — денежный поток свечи (A/D, CMF). */
const clvVol = (s) => map(s.length, (i) => {
  const hl = s.h[i] - s.l[i];
  return hl ? ((s.c[i] - s.l[i] - (s.h[i] - s.c[i])) / hl) * s.v[i] : 0;
});
const cumsum = (x, from = 0) => {
  const out = NaNs(x.length);
  let acc = 0;
  for (let i = from; i < x.length; i++) { acc += x[i]; out[i] = acc; }
  return out;
};
/** Свечей с максимума / минимума в окне p + 1 (при равенстве — ближайшая). */
function barsSince(x, p, high) {
  return map(x.length, (i) => {
    if (i < p) return NaN;
    let k = i;
    for (let j = i - p; j <= i; j++) if (high ? x[j] >= x[k] : x[j] <= x[k]) k = j;
    return i - k;
  });
}

/* ── Сигналы — три генератора движка (код на свече k по x[k−1] и x[k]) ── */

const up = (a0, a1, b0, b1) => a0 <= b0 && a1 > b1;
const dn = (a0, a1, b0, b1) => a0 >= b0 && a1 < b1;

/** А. Пересечение нуля: снизу — подтверждение роста, сверху — падения. */
function zeroSignals(x) {
  const out = [];
  for (let i = 1; i < x.length; i++) {
    const a = x[i - 1];
    const b = x[i];
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    if (up(a, b, 0, 0)) out.push({ i, bull: true, kind: 'confirm' });
    else if (dn(a, b, 0, 0)) out.push({ i, bull: false, kind: 'confirm' });
  }
  return out;
}

/** Б. Границы: пересечение середины — подтверждение; вход в зону и выход
    из неё — второстепенные (fading), цветом покупки у перепроданности и
    продажи у перекупленности. */
function boundSignals(x, hi, lo, mid) {
  const out = [];
  for (let i = 1; i < x.length; i++) {
    const a = x[i - 1];
    const b = x[i];
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    if (up(a, b, mid, mid)) out.push({ i, bull: true, kind: 'confirm' });
    else if (dn(a, b, mid, mid)) out.push({ i, bull: false, kind: 'confirm' });
    else if (dn(a, b, hi, hi)) out.push({ i, bull: false, kind: 'fading' });   // выход из перекупленности
    else if (up(a, b, lo, lo)) out.push({ i, bull: true, kind: 'fading' });    // выход из перепроданности
    else if (up(a, b, hi, hi)) out.push({ i, bull: false, kind: 'fading' });   // вход в перекупленность
    else if (dn(a, b, lo, lo)) out.push({ i, bull: true, kind: 'fading' });    // вход в перепроданность
  }
  return out;
}

/** В. Линия и сигнальная: подтверждение — сигнальная пересекла ноль,
    затем «первый» — линия пересекла ноль; пересечение линии с сигнальной —
    ослабление или восстановление тренда (fading). */
function lineSignals(v, sig) {
  const out = [];
  for (let i = 1; i < v.length; i++) {
    const l0 = v[i - 1], l1 = v[i], s0 = sig[i - 1], s1 = sig[i];
    if ([l0, l1, s0, s1].some(Number.isNaN)) continue;
    if (up(s0, s1, 0, 0)) out.push({ i, bull: true, kind: 'confirm' });
    else if (dn(s0, s1, 0, 0)) out.push({ i, bull: false, kind: 'confirm' });
    else if (up(l0, l1, 0, 0)) out.push({ i, bull: true, kind: 'confirm' });
    else if (dn(l0, l1, 0, 0)) out.push({ i, bull: false, kind: 'confirm' });
    else if (up(l0, l1, s0, s1)) out.push({ i, bull: true, kind: 'fading' });
    else if (dn(l0, l1, s0, s1)) out.push({ i, bull: false, kind: 'fading' });
  }
  return out;
}

/* ── Шаблоны результата ──────────────────────────────────── */

/** Линия и нулевая. */
const withZero = (v, extra = {}) => ({ main: v, lines: [level(v.length, 0)], ...extra });
/** Линия, нулевая и заливки над нулём (рост) и под ним (падение). */
const withChannels = (v, extra = {}) => ({
  ...withZero(v, extra),
  bands: [{ a: 0, b: 1, fill: 0, sign: 1 }, { a: 0, b: 1, fill: 1, sign: -1 }],
});
/**
 * Линия с границами (стили 1 и 2 — верхняя и нижняя), серединой (3, если
 * mid задан) и зонами: над верхней — перекупленность, под нижней —
 * перепроданность. sigMid — середина для сигналов (у RSI это (lo + hi) / 2,
 * хотя линия середины — на 50), range — шкала движка (RSI 0…100).
 */
function withBounds(v, lo, hi, { mid = null, sigMid = mid ?? (lo + hi) / 2, range = null, offAt = null } = {}) {
  const n = v.length;
  const lines = [level(n, hi, hi === offAt), level(n, lo, lo === offAt)];
  if (mid != null) lines.push(level(n, mid));
  return {
    main: v, lines, range,
    bands: [{ a: 0, b: 1, fill: 0, sign: 1 }, { a: 0, b: 2, fill: 1, sign: -1 }],
    signals: boundSignals(v, hi, lo, sigMid),
  };
}
/** Только гистограмма: рост — up[i]. */
const histOnly = (hist, upFlags, extra = {}) => ({ main: null, hist, up: upFlags, lines: [], ...extra });
/** Растёт ли столбец: выше предыдущего (GrowFallHistogramEntry движка). */
const risingUp = (x) => Uint8Array.from(x, (v, i) => (i && v > x[i - 1] ? 1 : 0));

/* ── Расчёты (формулы — калькуляторы движка Финама) ──────── */

/** Awesome: MA быстрая минус медленная (тип MA и цена — из полей). */
function awesome(s, fast, slow, maType, pt) {
  const x = price(s, pt);
  const f = maF(maType)(x, fast);
  const sl = maF(maType)(x, slow);
  return map(s.length, (i) => f[i] - sl[i]);
}

/** RSI: средние приростов и падений закрытий (по умолчанию SMMA — Уайлдер). */
function rsi(x, p, maType = 'SMMA') {
  const n = x.length;
  const g = map(n, (i) => (i ? Math.max(0, x[i] - x[i - 1]) : NaN));
  const l = map(n, (i) => (i ? Math.max(0, x[i - 1] - x[i]) : NaN));
  const ag = maF(maType)(g, p);
  const al = maF(maType)(l, p);
  return map(n, (i) => (100 * ag[i]) / (ag[i] + al[i]));
}

/** Stochastic: %K — SMA сырого по kSmooth (окно без размаха — 100), %D — SMA %K. */
function stochastic(s, kP, dP, smooth) {
  const hh = rollMax(s.h, kP);
  const ll = rollMin(s.l, kP);
  const raw = map(s.length, (i) => (hh[i] === ll[i] ? 100 : ((s.c[i] - ll[i]) / (hh[i] - ll[i])) * 100));
  const k = sma(raw, smooth);
  return { k, d: sma(k, dP) };
}

/** CCI по типичной цене; NaN → 0. */
function cci(s, p) {
  const tp = price(s, 'Typical');
  const m = sma(tp, p);
  return nan0(map(s.length, (i) => {
    if (Number.isNaN(m[i])) return NaN;
    let md = 0;
    for (let j = i - p + 1; j <= i; j++) md += Math.abs(tp[j] - m[i]);
    return (tp[i] - m[i]) / (0.015 * (md / p));
  }));
}

/** MFI по типичной цене; NaN — предыдущее значение (с 50). */
function mfi(s, p) {
  const n = s.length;
  const tp = price(s, 'Typical');
  const pos = map(n, (i) => (i && tp[i] > tp[i - 1] ? tp[i] * s.v[i] : i ? 0 : NaN));
  const neg = map(n, (i) => (i && tp[i] < tp[i - 1] ? tp[i] * s.v[i] : i ? 0 : NaN));
  const sp = rollSum(pos, p);
  const sn = rollSum(neg, p);
  const out = NaNs(n);
  let prev = 50;
  for (let i = p; i < n; i++) {
    const v = (100 * sp[i]) / (sp[i] + sn[i]);
    out[i] = prev = Number.isFinite(v) ? v : prev;
  }
  return out;
}

function cmo(x, p) {
  const n = x.length;
  const d = diff(x);
  const su = rollSum(d.map((v) => Math.max(v, 0)), p);
  const sd = rollSum(d.map((v) => Math.max(-v, 0)), p);
  return map(n, (i) => (100 * (su[i] - sd[i])) / (su[i] + sd[i]));
}

/** Williams %R: −100…0, NaN → 0. */
function williams(s, p) {
  const hh = rollMax(s.h, p);
  const ll = rollMin(s.l, p);
  return nan0(map(s.length, (i) => (-100 * (hh[i] - s.c[i])) / (hh[i] - ll[i])));
}

/** DeMarker: 0…100, средние — SMA. */
function deMarker(s, p) {
  const n = s.length;
  const mx = map(n, (i) => (i ? Math.max(0, s.h[i] - s.h[i - 1]) : NaN));
  const mn = map(n, (i) => (i ? Math.max(0, s.l[i - 1] - s.l[i]) : NaN));
  const a = sma(mx, p);
  const b = sma(mn, p);
  return map(n, (i) => (100 * a[i]) / (a[i] + b[i]));
}

function ultimate(s, p1, p2, p3) {
  const n = s.length;
  const bp = map(n, (i) => s.c[i] - Math.min(s.l[i], i ? s.c[i - 1] : s.l[i]));
  const tr = trueRange(s);
  const a = [p1, p2, p3].map((p) => {
    const b = rollSum(bp, p);
    const t = rollSum(tr, p);
    return map(n, (i) => b[i] / t[i]);
  });
  return map(n, (i) => (100 * (4 * a[0][i] + 2 * a[1][i] + a[2][i])) / 7);
}

/** Laguerre RSI Элерса: фильтры с нуля, при CU + CD = 0 — прежнее значение. */
function laguerreRsi(x, g) {
  const n = x.length;
  const out = NaNs(n);
  let l0 = 0, l1 = 0, l2 = 0, l3 = 0, f = 0;
  for (let i = 0; i < n; i++) {
    const p0 = l0, p1 = l1, p2 = l2;
    l0 = (1 - g) * x[i] + g * p0;
    l1 = -g * l0 + p0 + g * p1;
    l2 = -g * l1 + p1 + g * p2;
    l3 = -g * l2 + p2 + g * l3;
    let cu = 0, cd = 0;
    for (const [a, b] of [[l0, l1], [l1, l2], [l2, l3]]) {
      if (a >= b) cu += a - b; else cd += b - a;
    }
    if (cu + cd) f = cu / (cu + cd);
    out[i] = f;
  }
  return out;
}

/** Stochastic RSI: тот же период у RSI и у окна, NaN → 0, 0…1. */
function stochRsi(x, p, maType) {
  const r = rsi(x, p, maType);
  const lo = rollMin(r, p);
  const hi = rollMax(r, p);
  return nan0(map(x.length, (i) => (r[i] - lo[i]) / (hi[i] - lo[i])));
}

/** ADX: DI — по SMMA, сам ADX — простая средняя DX. */
function adx(s, p) {
  const n = s.length;
  const pdm = map(n, (i) => {
    if (!i) return NaN;
    const u = s.h[i] - s.h[i - 1];
    const d = s.l[i - 1] - s.l[i];
    return u > Math.max(d, 0) ? u : 0;
  });
  const mdm = map(n, (i) => {
    if (!i) return NaN;
    const u = s.h[i] - s.h[i - 1];
    const d = s.l[i - 1] - s.l[i];
    return d > Math.max(u, 0) ? d : 0;
  });
  const tr = smma(trueRange(s), p);
  const sp = smma(pdm, p);
  const sm = smma(mdm, p);
  const pdi = map(n, (i) => (100 * sp[i]) / tr[i]);
  const mdi = map(n, (i) => (100 * sm[i]) / tr[i]);
  const dx = map(n, (i) => (100 * Math.abs(pdi[i] - mdi[i])) / (pdi[i] + mdi[i]));
  return { adx: sma(dx, p), pdi, mdi };
}

function aroon(s, p) {
  const bh = barsSince(s.h, p, true);
  const bl = barsSince(s.l, p, false);
  return {
    up: map(s.length, (i) => ((p - bh[i]) * 100) / p),
    dn: map(s.length, (i) => ((p - bl[i]) * 100) / p),
  };
}

/** Vortex: без модуля у H − L[1] и H[1] − L — как в движке. */
function vortex(s, p) {
  const n = s.length;
  const a = rollSum(map(n, (i) => (i ? s.h[i] - s.l[i - 1] : NaN)), p);
  const b = rollSum(map(n, (i) => (i ? s.h[i - 1] - s.l[i] : NaN)), p);
  const t = rollSum(trueRange(s), p);
  return { plus: map(n, (i) => a[i] / t[i]), minus: map(n, (i) => b[i] / t[i]) };
}

/** OBV; period — сколько последних свечей показывать (значения не сдвигаются). */
function obv(s, period) {
  const n = s.length;
  const out = NaNs(n);
  let acc = 0;
  for (let i = 1; i < n; i++) {
    acc += s.c[i] > s.c[i - 1] ? s.v[i] : s.c[i] < s.c[i - 1] ? -s.v[i] : 0;
    if (i >= Math.max(1, n - period)) out[i] = acc;
  }
  return out;
}

/** NVI движка: 1000 + сумма ROC% свечей с объёмом меньше предыдущего. */
function nvi(s, x) {
  const n = s.length;
  const out = NaNs(n);
  let acc = 1000;
  for (let i = 1; i < n; i++) {
    if (s.v[i] < s.v[i - 1]) acc += ((x[i] - x[i - 1]) / x[i - 1]) * 100;
    out[i] = acc;
  }
  return out;
}

function emv(s, p, div) {
  const raw = map(s.length, (i) => {
    if (!i) return NaN;
    const mid = (s.h[i] + s.l[i]) / 2 - (s.h[i - 1] + s.l[i - 1]) / 2;
    return (mid * (s.h[i] - s.l[i]) * div) / s.v[i];
  });
  return sma(raw, p);
}

function massIndex(s, p) {
  const e1 = emaF(map(s.length, (i) => s.h[i] - s.l[i]), 9);
  const e2 = emaF(e1, 9);
  return rollSum(map(s.length, (i) => e1[i] / e2[i]), p);
}

/** Историческая волатильность: σ логарифмов (или отношений) цен, без
    годового пересчёта и без × 100 — как в движке. */
function hv(x, p, kind) {
  const r = map(x.length, (i) => (i ? (kind === 'LN' ? Math.log(x[i] / x[i - 1]) : x[i] / x[i - 1]) : NaN));
  const sd = rollStd(nan0(r), p);
  return map(x.length, (i) => (i >= p ? sd[i] : NaN));
}

/** Ulcer: просадка от максимума самого ряда цены за окно. */
function ulcer(x, p) {
  const hh = rollMax(x, p);
  const sq = map(x.length, (i) => ((100 * (x[i] - hh[i])) / hh[i]) ** 2);
  return sma(sq, p).map(Math.sqrt);
}

/** Sharpe движка: Σ доходностей / (σ · √n), доходность первой свечи — 0. */
function sharpe(x, p) {
  const r = map(x.length, (i) => (i ? x[i] / x[i - 1] - 1 : 0));
  const sum = rollSum(r, p);
  const sd = rollStd(r, p);
  return map(x.length, (i) => sum[i] / (sd[i] * Math.sqrt(p)));
}

/** Sortino: средняя доходность / √(Σ отрицательных² / n); знаменатель 0 — 0. */
function sortino(x, p) {
  const r = map(x.length, (i) => (i ? x[i] / x[i - 1] - 1 : NaN));
  return map(x.length, (i) => {
    if (i < p) return NaN;
    let s = 0;
    let s2 = 0;
    for (let j = i - p + 1; j <= i; j++) { s += r[j]; if (r[j] < 0) s2 += r[j] * r[j]; }
    const dd = Math.sqrt(s2 / p);
    return dd ? s / p / dd : 0;
  });
}

/** Calmar движка: доходность за n / |минимум Low / максимум High − 1|. */
function calmar(s, p) {
  const ll = rollMin(s.l, p);
  const hh = rollMax(s.h, p);
  return map(s.length, (i) => (i >= p ? (s.c[i] / s.c[i - p] - 1) / Math.abs(ll[i] / hh[i] - 1) : NaN));
}

/** Cycle Period Элерса по медианной цене; сигнальная — та же линия на свечу позже. */
function cyclePeriod(s, alpha) {
  const n = s.length;
  const p = price(s, 'Median');
  const S = new Float64Array(n);
  const C = new Float64Array(n);
  const Q1 = new Float64Array(n);
  const I1 = new Float64Array(n);
  const dPh = new Float64Array(n);
  const per = new Float64Array(n);
  const out = NaNs(n);
  let prevOut = 0;
  for (let r = 7; r < n; r++) {
    S[r] = (p[r] + 2 * p[r - 1] + 2 * p[r - 2] + p[r - 3]) / 6;
    C[r] = r === 7 ? (p[r] - 2 * p[r - 1] + p[r - 2]) / 4
      : (1 - alpha / 2) ** 2 * (S[r] - 2 * S[r - 1] + S[r - 2]) + 2 * (1 - alpha) * C[r - 1] - (1 - alpha) ** 2 * C[r - 2];
    Q1[r] = (0.0962 * C[r] + 0.5769 * C[r - 2] - 0.5769 * C[r - 4] - 0.0962 * C[r - 6]) * (0.5 + 0.08 * per[r - 1]);
    I1[r] = C[r - 3];
    if (Q1[r] && Q1[r - 1]) {
      const a = I1[r] / Q1[r];
      const b = I1[r - 1] / Q1[r - 1];
      dPh[r] = Math.max(0.1, Math.min(0.9, (a - b) / (1 + a * b)));
    }
    const med = [dPh[r], dPh[r - 1], dPh[r - 2], dPh[r - 3], dPh[r - 4]].sort((x, y) => x - y)[2];
    const dc = med === 0 ? 15 : 6.28318 / med + 0.5;
    per[r] = 0.33 * dc + 0.67 * per[r - 1];
    out[r] = prevOut = 0.15 * per[r] + 0.85 * prevOut;
  }
  const sig = map(n, (i) => (i ? out[i - 1] : NaN));
  return { out, sig };
}

/** MAAF: filter · σ приращений адаптивной средней Кауфмана (2, 30). */
function maaf(x, p, filter) {
  const n = x.length;
  const k = NaNs(n);
  for (let i = p; i < n; i++) {
    let vol = 0;
    for (let j = i - p + 1; j <= i; j++) vol += Math.abs(x[j] - x[j - 1]);
    const er = vol ? Math.abs(x[i] - x[i - p]) / vol : 0;
    const sc = Math.min(1, Math.max(0, (er * (2 / 3 - 2 / 31) + 2 / 31) ** 2));
    k[i] = i === p ? x[i] : k[i - 1] + sc * (x[i] - k[i - 1]);
  }
  const d = diff(k);
  const sd = rollStd(d, p);
  return map(n, (i) => filter * sd[i]);
}

function kst(x, rp, mp, sigP) {
  const parts = rp.map((p, k) => sma(roc(x, p), mp[k]).map((v) => v * (k + 1)));
  const v = map(x.length, (i) => parts[0][i] + parts[1][i] + parts[2][i] + parts[3][i]);
  return { v, sig: sma(v, sigP) };
}

function trix(x, p) {
  const e3 = emaF(emaF(emaF(x, p), p), p);
  return map(x.length, (i) => (i ? ((e3[i] - e3[i - 1]) / e3[i - 1]) * 100 : NaN));
}

function tsi(x, p1, p2) {
  const m = diff(x);
  const a = emaF(emaF(m, p1), p2);
  const b = emaF(emaF(m.map(Math.abs), p1), p2);
  return map(x.length, (i) => (100 * a[i]) / b[i]);
}

/** PMO (DecisionPoint): EMA(n − 1) — это α = 2 / n. */
function pmo(x, p1, p2, ep) {
  const a = emaF(roc(x, 1), p1 - 1, 2 / p1);
  const v = emaF(a.map((t) => t * 10), p2 - 1, 2 / p2);
  return { v, sig: emaF(v, ep) };
}

/**
 * MACD-семейство (MACDCalculator, PPOCalculator): линия (support) =
 * MA быстрая − медленная, сигнальная — MA линии, гистограмма — их разность
 * с цветом по сравнению с предыдущим столбцом. Стили: 0 — сигнальная,
 * 1 — линия, 2 — нулевая.
 */
function macdLike(x, fast, slow, sigP, ma, sigMa = ma, pct = false) {
  const f = ma(x, fast);
  const sl = ma(x, slow);
  const v = map(x.length, (i) => (pct ? ((f[i] - sl[i]) / sl[i]) * 100 : f[i] - sl[i]));
  const sig = sigMa(v, sigP);
  const hist = map(x.length, (i) => v[i] - sig[i]);
  return { main: sig, hist, up: risingUp(hist), lines: [line(v), level(x.length, 0)], signals: lineSignals(v, sig) };
}

/** Наклон регрессии за n свечей. */
const lrSlope = (x, p) => map(x.length, (i) => (i < p - 1 ? NaN : linreg(x, i - p + 1, i).b));

/* ── Регистрация ─────────────────────────────────────────── */

const P = 'Close';
const PANE = { pane: true };
const R100 = [0, 100];

Object.assign(OVERLAYS, {
  // Figma «MACD Histogram» (5927:30190): столбцы — MACD, линия — сигнальная;
  // цвет столбцов по знаку — так в макете (в движке одноцветные)
  MACD_HISTOGRAM: {
    ...PANE, params: [12, 26, 9, 'Close', 'EMA', 'EMA'],
    compute: (s, [f, sl, sg, pt, mt, st]) => {
      const x = price(s, pt);
      const a = maF(mt)(x, f);
      const b = maF(mt)(x, sl);
      const macd = map(s.length, (i) => a[i] - b[i]);
      const sig = maF(st)(macd, sg);
      return { main: sig, hist: macd, lines: [level(s.length, 0)], signals: lineSignals(macd, sig) };
    },
  },
  AC: {
    ...PANE, params: [5, 34, 'SMA', 'Median'],
    compute: (s, [f, sl, mt, pt]) => {
      const ao = awesome(s, f, sl, mt, pt);
      const m = maF(mt)(ao, f);
      const ac = map(s.length, (i) => ao[i] - m[i]);
      return histOnly(ac, risingUp(ac), { signals: zeroSignals(ac) });
    },
  },
  AWESOME: {
    ...PANE, params: [5, 34, 'SMA', 'Median'],
    compute: (s, [f, sl, mt, pt]) => { const ao = awesome(s, f, sl, mt, pt); return histOnly(ao, risingUp(ao), { signals: zeroSignals(ao) }); },
  },
  VOLUME_EXTERNAL: {
    ...PANE, params: [],
    compute: (s) => histOnly(Float64Array.from(s.v), Uint8Array.from(s.c, (c, i) => (c >= s.o[i] ? 1 : 0)), { compact: true }),
  },
  AD: { ...PANE, params: [], compute: (s) => ({ main: cumsum(clvVol(s)), lines: [], compact: true }) },
  OBV: { ...PANE, params: [400], compute: (s, [p]) => ({ main: obv(s, p), lines: [], compact: true }) },
  ATR: { ...PANE, params: [14], compute: (s, [p]) => ({ main: sma(trueRange(s), p), lines: [] }) },
  STD_DEV: { ...PANE, params: [20], compute: (s, [p]) => ({ main: rollStd(price(s, 'Median'), p), lines: [] }) },
  BB_WIDTH: {
    ...PANE, params: [20, 2, P],
    compute: (s, [p, dev, pt]) => {
      const x = price(s, pt);
      const m = sma(x, p);
      const sd = rollStd(x, p);
      return { main: map(s.length, (i) => (200 * dev * sd[i]) / m[i]), lines: [] };
    },
  },
  BB_PERCENT: {
    ...PANE, params: [20, 2, P],
    compute: (s, [p, dev, pt]) => {
      const x = price(s, pt);
      const m = sma(x, p);
      const sd = rollStd(x, p);
      const v = map(s.length, (i) => (x[i] - (m[i] - dev * sd[i])) / (2 * dev * sd[i]));
      return { main: v, lines: [level(s.length, 0.5)] };
    },
  },
  HV: { ...PANE, params: [20, P, 'LN'], compute: (s, [p, pt, k]) => ({ main: hv(price(s, pt), p, k), lines: [] }) },
  MASS: { ...PANE, params: [25], compute: (s, [p]) => ({ main: massIndex(s, p), lines: [] }) },
  UI: { ...PANE, params: [14, P], compute: (s, [p, pt]) => ({ main: ulcer(price(s, pt), p), lines: [] }) },
  RVOL: {
    ...PANE, params: [50, 'EMA'],
    compute: (s, [p, mt]) => { const m = maF(mt)(s.v, p); return { main: map(s.length, (i) => s.v[i] / m[i]), lines: [] }; },
  },
  NVI: {
    ...PANE, params: [255, P],
    compute: (s, [p, pt]) => { const v = nvi(s, price(s, pt)); return { main: v, lines: [line(emaF(v, p))] }; },
  },
  CYCLE_PERIOD: {
    ...PANE, params: [0.07],
    compute: (s, [a]) => { const { out, sig } = cyclePeriod(s, a); return { main: out, lines: [line(sig)] }; },
  },
  MAAF: { ...PANE, params: [10, 0.15, P], compute: (s, [p, f, pt]) => histOnly(maaf(price(s, pt), p, f), null) },

  // линия и нулевая
  CALMAR: { ...PANE, params: [20], compute: (s, [p]) => { const v = calmar(s, p); return withZero(v, { signals: zeroSignals(v) }); } },
  CHAIKIN: {
    ...PANE, params: [10, 3],
    compute: (s, [sl, f]) => {
      const ad = cumsum(clvVol(s));
      const a = emaF(ad, f);
      const b = emaF(ad, sl);
      const v = map(s.length, (i) => a[i] - b[i]);
      return withZero(v, { signals: zeroSignals(v), compact: true });
    },
  },
  COPP: {
    ...PANE, params: [14, 11, 10, P],
    compute: (s, [lp, sp, wp, pt]) => {
      const x = price(s, pt);
      const a = roc(x, lp);
      const b = roc(x, sp);
      const v = wma(map(s.length, (i) => a[i] + b[i]), wp);
      return withZero(v, { signals: zeroSignals(v) });
    },
  },
  EMV: { ...PANE, params: [14, 1000], compute: (s, [p, d]) => { const v = emv(s, p, d); return withZero(v, { signals: zeroSignals(v) }); } },
  MOMENTUM: { ...PANE, params: [14, P], compute: (s, [p, pt]) => { const v = diff(price(s, pt), p); return withZero(v, { signals: zeroSignals(v) }); } },
  ROC: { ...PANE, params: [14, P], compute: (s, [p, pt]) => { const v = roc(price(s, pt), p); return withZero(v, { signals: zeroSignals(v) }); } },
  SHARPE_RATIO: { ...PANE, params: [P, 50], compute: (s, [pt, p]) => withZero(sharpe(price(s, pt), p)) },
  SORTINO: { ...PANE, params: [50], compute: (s, [p]) => { const v = sortino(s.c, p); return withZero(v, { signals: zeroSignals(v) }); } },

  // линия, нулевая и каналы над / под нулём
  BEARS: {
    ...PANE, params: [10, 'EMA', 'Median'],
    compute: (s, [p, mt, pt]) => { const m = maF(mt)(price(s, pt), p); const v = map(s.length, (i) => s.l[i] - m[i]); return withChannels(v, { signals: zeroSignals(v) }); },
  },
  BULLS: {
    ...PANE, params: [10, 'EMA', 'Median'],
    compute: (s, [p, mt, pt]) => { const m = maF(mt)(price(s, pt), p); const v = map(s.length, (i) => s.h[i] - m[i]); return withChannels(v, { signals: zeroSignals(v) }); },
  },
  CMF: {
    ...PANE, params: [9],
    compute: (s, [p]) => { const a = rollSum(clvVol(s), p); const b = rollSum(s.v, p); const v = map(s.length, (i) => a[i] / b[i]); return withChannels(v, { signals: zeroSignals(v) }); },
  },
  // в каталоге «Cumulative Volume Index», а по формуле — Chaikin Volatility
  CVI: {
    ...PANE, params: [10, 12, 'EMA'],
    compute: (s, [mp, rp, mt]) => {
      const v = roc(maF(mt)(map(s.length, (i) => s.h[i] - s.l[i]), mp), rp);
      return withChannels(v, { signals: zeroSignals(v) });
    },
  },
  DPO: {
    ...PANE, params: [20, 0, P],
    compute: (s, [p, k, pt]) => {
      const x = price(s, pt);
      const m = sma(x, p);
      const back = Math.floor(p / 2) + 1;
      const v = map(s.length, (i) => (i - k - back >= 0 ? x[i - k] - m[i - k - back] : NaN));
      return withChannels(v, { signals: zeroSignals(v) });
    },
  },
  FORCE_INDEX: {
    ...PANE, params: [14, P, 'EMA'],
    compute: (s, [p, pt, mt]) => {
      const x = price(s, pt);
      const v = maF(mt)(map(s.length, (i) => (i ? (x[i] - x[i - 1]) * s.v[i] : NaN)), p);
      return withChannels(v, { signals: zeroSignals(v), compact: true });
    },
  },
  QSTICK: {
    ...PANE, params: [20, 'SMA'],
    compute: (s, [p, mt]) => { const v = maF(mt)(map(s.length, (i) => s.c[i] - s.o[i]), p); return withChannels(v, { signals: zeroSignals(v) }); },
  },

  // с границами: линия середины — константа движка, середина сигналов — своя
  RSI: { ...PANE, params: [14, 'SMMA', 30, 70], compute: (s, [p, mt, lo, hi]) => withBounds(rsi(s.c, p, mt), lo, hi, { mid: 50, sigMid: (lo + hi) / 2, range: R100 }) },
  STO_RSI: { ...PANE, params: [14, 'SMMA', 0.2, 0.8], compute: (s, [p, mt, lo, hi]) => withBounds(stochRsi(s.c, p, mt), lo, hi, { mid: 0.5, sigMid: (lo + hi) / 2, range: [0, 1] }) },
  LAGUERRE_RSI: { ...PANE, params: [0.4, 0.2, 0.8], compute: (s, [g, lo, hi]) => withBounds(laguerreRsi(s.c, g), lo, hi, { mid: 0.5, sigMid: (lo + hi) / 2, range: [0, 1] }) },
  MFI: { ...PANE, params: [14, 20, 80], compute: (s, [p, lo, hi]) => withBounds(mfi(s, p), lo, hi, { range: R100 }) },
  CMO: { ...PANE, params: [22, -50, 50, P], compute: (s, [p, lo, hi, pt]) => withBounds(cmo(price(s, pt), p), lo, hi, { range: [-100, 100] }) },
  DM: { ...PANE, params: [20, 30, 70], compute: (s, [p, lo, hi]) => withBounds(deMarker(s, p), lo, hi, { mid: 50, range: R100 }) },
  ULT_OSC: { ...PANE, params: [7, 14, 28, 30, 70], compute: (s, [a, b, c, lo, hi]) => withBounds(ultimate(s, a, b, c), lo, hi, { mid: 50, range: R100 }) },
  WILLIAMSR: { ...PANE, params: [14, -80, -20], compute: (s, [p, lo, hi]) => withBounds(williams(s, p), lo, hi, { mid: -50, range: [-100, 0], offAt: -50 }) },
  // у CCI вместо середины — нулевая
  CCI: { ...PANE, params: [9, -100, 100], compute: (s, [p, lo, hi]) => withBounds(cci(s, p), lo, hi, { mid: 0 }) },
  STOCHASTIC: {
    ...PANE, params: [14, 3, 20, 80, 3],
    compute: (s, [kp, dp, lo, hi, sm]) => {
      const { k, d } = stochastic(s, kp, dp, sm);
      const n = s.length;
      return { main: k, lines: [line(d), level(n, hi), level(n, lo), level(n, 50)], range: R100, signals: boundSignals(k, hi, lo, 50) };
    },
  },
  // границы в нуле не рисуются (по умолчанию 0 / 0): тогда каналы — над и под нулём
  AROON_OSC: {
    ...PANE, params: [7, 0, 0],
    compute: (s, [p, lo, hi]) => {
      const a = aroon(s, p);
      const v = map(s.length, (i) => a.up[i] - a.dn[i]);
      const n = s.length;
      return {
        main: v, lines: [level(n, hi, hi === 0), level(n, lo, lo === 0), level(n, 0)],
        bands: [{ a: 0, b: 1, fill: 0, sign: 1 }, { a: 0, b: 2, fill: 1, sign: -1 }],
        signals: zeroSignals(v),
      };
    },
  },
  PMO: {
    ...PANE, params: [35, 20, 10, P, 0, 0],
    compute: (s, [p1, p2, ep, pt, lo, hi]) => {
      const { v, sig } = pmo(price(s, pt), p1, p2, ep);
      const n = s.length;
      return { main: v, lines: [line(sig), level(n, hi, hi === 0), level(n, lo, lo === 0), level(n, 0)], signals: lineSignals(v, sig) };
    },
  },

  // линия, сигнальная и нулевая
  KST: {
    ...PANE, params: [9, 10, 15, 20, 30, 10, 10, 10, 15, P],
    compute: (s, [sg, r1, r2, r3, r4, m1, m2, m3, m4, pt]) => {
      const { v, sig } = kst(price(s, pt), [r1, r2, r3, r4], [m1, m2, m3, m4], sg);
      return { main: v, lines: [line(sig), level(s.length, 0)], signals: lineSignals(v, sig) };
    },
  },
  TRIX: {
    ...PANE, params: [15, 9],
    compute: (s, [p, sg]) => { const v = trix(s.c, p); const sig = emaF(v, sg); return { main: v, lines: [line(sig), level(s.length, 0)], signals: lineSignals(v, sig) }; },
  },
  TSI: {
    ...PANE, params: [25, 13, 7, P],
    compute: (s, [p1, p2, sg, pt]) => { const v = tsi(price(s, pt), p1, p2); const sig = emaF(v, sg); return { main: v, lines: [line(sig), level(s.length, 0)], signals: lineSignals(v, sig) }; },
  },
  // RVI движка: SMA от (C − O) / (H − L), сигнальная — WMA
  RVI: {
    ...PANE, params: [10, 4],
    compute: (s, [p1, p2]) => {
      const v = sma(nan0(map(s.length, (i) => (s.c[i] - s.o[i]) / (s.h[i] - s.l[i]))), p1);
      const sig = wma(v, p2);
      return { main: v, lines: [line(sig), level(s.length, 0)], signals: lineSignals(v, sig) };
    },
  },

  // MACD: EMA, Simple: SMA, Smoothed: SMMA, Weighted: WMA — и у сигнальной
  MACD: { ...PANE, params: [12, 26, 9, P], compute: (s, [f, sl, sg, pt]) => macdLike(price(s, pt), f, sl, sg, emaF) },
  MACD_SIMPLE: { ...PANE, params: [12, 26, 9, P], compute: (s, [f, sl, sg, pt]) => macdLike(price(s, pt), f, sl, sg, sma) },
  MACD_SMOOTHED: { ...PANE, params: [12, 26, 9, P], compute: (s, [f, sl, sg, pt]) => macdLike(price(s, pt), f, sl, sg, smma) },
  MACD_WEIGHTED: { ...PANE, params: [12, 26, 9, P], compute: (s, [f, sl, sg, pt]) => macdLike(price(s, pt), f, sl, sg, wma) },
  // PPO / PVO: EMA в процентах, сигнальная — SMA; PVO — по объёму
  PPO: { ...PANE, params: [12, 26, 9, P], compute: (s, [f, sl, sg, pt]) => macdLike(price(s, pt), f, sl, sg, emaF, sma, true) },
  PVO: { ...PANE, params: [12, 26, 9], compute: (s, [f, sl, sg]) => macdLike(Float64Array.from(s.v), f, sl, sg, emaF, sma, true) },
  // как MACD Histogram: столбцы — наклон регрессии, линия — его сигнальная
  LR_SLOPE: {
    ...PANE, params: [20, 9, P, 'EMA'],
    compute: (s, [p, sg, pt, st]) => {
      const v = lrSlope(price(s, pt), p);
      const sig = maF(st)(v, sg);
      return { main: sig, hist: v, lines: [level(s.length, 0)], signals: lineSignals(v, sig) };
    },
  },

  // две-три линии своих цветов
  AROON: { ...PANE, params: [7], compute: (s, [p]) => { const a = aroon(s, p); return { main: a.up, lines: [line(a.dn)] }; } },
  ADX: { ...PANE, params: [7], compute: (s, [p]) => { const a = adx(s, p); return { main: a.adx, lines: [line(a.pdi), line(a.mdi)] }; } },
  // «нулевая» у Vortex — на 1
  VORTEX: { ...PANE, params: [14], compute: (s, [p]) => { const v = vortex(s, p); return { main: v.plus, lines: [line(v.minus), level(s.length, 1)] }; } },
});

/* ── Настройки ───────────────────────────────────────────── */

const LINE = 'Линия';
const ZERO = 'Нулевая линия';
const BOUND = (label, min, max, step = 1) => ({ ...NUM(label, min, max, step), signed: min < 0 });
const LO = (min = -500, max = 500, step = 1) => BOUND('Нижняя граница', min, max, step);
const HI = (min = -500, max = 500, step = 1) => BOUND('Верхняя граница', min, max, step);
const SIGNAL_TYPE = SELECT('Тип сигнала', MA_TYPES);

/** Одна линия цвета индикатора. */
const ONE = { lineLabels: [LINE], colors: ['indicator'] };
/** Линия и нулевая (пунктир, серая). */
const ZERO_SET = { lineLabels: [LINE, ZERO], colors: ['indicator', 'zero'], lineTypes: ['solid', 'dash-long'] };
/** + каналы над и под нулём. */
const CHANNELS = {
  ...ZERO_SET,
  fills: [{ label: 'Положительный канал', color: 'grow' }, { label: 'Отрицательный канал', color: 'fall' }],
};
/** Линия, границы (одной строкой), середина и зоны перекупленности. */
const BOUNDS = (mid = 'Середина') => ({
  colors: ['indicator', 'zero'],
  lineTypes: ['solid', 'solid', 'solid', 'dash-long'],
  styleGroups: [{ label: LINE, lines: [0] }, { label: 'Границы', lines: [1, 2] }, ...(mid ? [{ label: mid, lines: [3] }] : [])],
  fills: [{ label: 'Перекуплено', color: 'grow' }, { label: 'Перепродано', color: 'fall' }],
});
/** Линия, сигнальная (цвета пресета) и нулевая. */
const SIGNAL_SET = {
  colors: [0, 1, 'zero'], lineTypes: ['solid', 'solid', 'dash-long'],
  lineLabels: [LINE, 'Сигнальная линия', ZERO],
};
/** Только гистограмма рост / падение. */
const GROW_FALL = { noLines: true, fills: [{ label: 'Рост', opacity: 1, color: 'grow' }, { label: 'Падение', opacity: 1, color: 'fall' }], styleTitle: 'Гистограмма' };
/** MACD-семейство: сигнальная, MACD, нулевая; гистограмма — пара. */
const MACD_SET = {
  colors: [0, 1, 'zero'], lineTypes: ['solid', 'solid', 'dash-long'],
  lineLabels: ['Сигнальная линия', 'Линия MACD', ZERO],
  fills: [{ label: 'Гистограмма', opacity: 1, pair: true }],
  fillAt: 2,
  titleN: 3,
};

const AO_FIELDS = [PERIOD('Быстрый период'), PERIOD('Медленный период'), MA_TYPE, PRICE];
const MACD_FIELDS = [PERIOD('Быстрый период'), PERIOD('Медленный период'), PERIOD('Период сигнала'), PRICE];

Object.assign(SETTINGS, {
  AC: { fields: AO_FIELDS, ...GROW_FALL, titleN: 2 },
  AWESOME: { fields: AO_FIELDS, ...GROW_FALL, titleN: 2 },
  VOLUME_EXTERNAL: { fields: [], ...GROW_FALL },
  AD: { fields: [], ...ONE },
  OBV: { fields: [PERIOD('Период', 700)], ...ONE },
  ATR: { fields: [PERIOD('Период', 2000, 1)], ...ONE },
  STD_DEV: { fields: [PERIOD()], ...ONE },
  BB_WIDTH: { fields: [PERIOD(), NUM('Отклонение', 0.1, 10, 0.1), PRICE], ...ONE },
  BB_PERCENT: { fields: [PERIOD(), NUM('Отклонение', 0.1, 10, 0.1), PRICE], lineLabels: [LINE, 'Середина'], colors: ['indicator', 'zero'], lineTypes: ['solid', 'dash-long'] },
  HV: { fields: [PERIOD(), PRICE, SELECT('Тип расчёта', ['LN', 'ARITHMETIC'])], ...ONE },
  MASS: { fields: [PERIOD()], ...ONE },
  UI: { fields: [PERIOD(), PRICE], ...ONE },
  RVOL: { fields: [PERIOD(), MA_TYPE], ...ONE },
  NVI: { fields: [PERIOD(), PRICE], lineLabels: [LINE, 'Линия EMA'], colors: [0, 1] },
  CYCLE_PERIOD: { fields: [NUM('Alpha', 0.001, 2, 0.001)], lineLabels: [LINE, 'Сигнальная линия'], colors: [0, 1] },
  MAAF: { fields: [PERIOD(), NUM('Фильтр', 0, 5, 0.01), PRICE], noLines: true, fills: [{ label: 'Гистограмма', opacity: 1, color: 'indicator' }], styleTitle: 'Гистограмма' },

  CALMAR: { fields: [PERIOD()], ...ZERO_SET },
  CHAIKIN: { fields: [PERIOD('Медленный период'), PERIOD('Быстрый период')], ...ZERO_SET },
  COPP: { fields: [PERIOD('Долгий период', 2000, 1), PERIOD('Короткий период', 2000, 1), PERIOD('Период WMA'), PRICE], ...ZERO_SET },
  EMV: { fields: [PERIOD(), NUM('Делитель', 1, 1e9, 1)], ...ZERO_SET, titleN: 1 },
  MOMENTUM: { fields: [PERIOD('Период', 2000, 1), PRICE], ...ZERO_SET },
  ROC: { fields: [PERIOD('Период', 2000, 1), PRICE], ...ZERO_SET },
  SHARPE_RATIO: { fields: [PRICE, PERIOD('Период', 1000, 8)], ...ZERO_SET },
  SORTINO: { fields: [PERIOD()], ...ZERO_SET },

  BEARS: { fields: [PERIOD(), MA_TYPE, PRICE], ...CHANNELS },
  BULLS: { fields: [PERIOD(), MA_TYPE, PRICE], ...CHANNELS },
  CMF: { fields: [PERIOD()], ...CHANNELS },
  CVI: { fields: [PERIOD('Период MA'), PERIOD('Период ROC', 2000, 1), MA_TYPE], ...CHANNELS },
  DPO: { fields: [PERIOD(), { label: 'Сдвиг', kind: 'int', min: 0, max: 2000, smax: 50, step: 1 }, PRICE], ...CHANNELS, titleN: 1 },
  FORCE_INDEX: { fields: [PERIOD(), PRICE, MA_TYPE], ...CHANNELS },
  QSTICK: { fields: [PERIOD(), MA_TYPE], ...CHANNELS },

  RSI: { fields: [PERIOD(), MA_TYPE, LO(0, 100), HI(0, 100)], ...BOUNDS() },
  STO_RSI: { fields: [PERIOD(), MA_TYPE, LO(0, 1, 0.01), HI(0, 1, 0.01)], ...BOUNDS() },
  LAGUERRE_RSI: { fields: [NUM('Гамма', 0, 1, 0.01), LO(0, 1, 0.01), HI(0, 1, 0.01)], ...BOUNDS() },
  MFI: { fields: [PERIOD(), LO(0, 100), HI(0, 100)], ...BOUNDS(null) },
  CMO: { fields: [PERIOD(), LO(-100, 100), HI(-100, 100), PRICE], ...BOUNDS(null) },
  DM: { fields: [PERIOD(), LO(0, 100), HI(0, 100)], ...BOUNDS() },
  ULT_OSC: { fields: [PERIOD('Период 1'), PERIOD('Период 2'), PERIOD('Период 3'), LO(0, 100), HI(0, 100)], ...BOUNDS() },
  WILLIAMSR: { fields: [PERIOD(), LO(-100, 0), HI(-100, 0)], ...BOUNDS() },
  CCI: { fields: [PERIOD(), LO(-500, 500), HI(-500, 500)], ...BOUNDS(ZERO) },
  STOCHASTIC: {
    fields: [PERIOD('Период K'), PERIOD('Период D'), LO(0, 100), HI(0, 100), PERIOD('Сглаживание K')],
    colors: [0, 1, 'zero'], lineTypes: ['solid', 'solid', 'solid', 'solid', 'dash-long'],
    styleGroups: [{ label: LINE, lines: [0] }, { label: 'Сигнальная линия', lines: [1] }, { label: 'Границы', lines: [2, 3] }, { label: 'Середина', lines: [4] }],
  },
  AROON_OSC: {
    fields: [PERIOD(), LO(-100, 100), HI(-100, 100)],
    colors: ['indicator', 'zero'], lineTypes: ['solid', 'solid', 'solid', 'dash-long'],
    styleGroups: [{ label: LINE, lines: [0] }, { label: 'Границы', lines: [1, 2] }, { label: ZERO, lines: [3] }],
    fills: [{ label: 'Верхний канал', color: 'grow' }, { label: 'Нижний канал', color: 'fall' }],
  },
  PMO: {
    fields: [PERIOD('Период 1'), PERIOD('Период 2'), PERIOD('Период EMA'), PRICE, LO(-100, 100, 0.1), HI(-100, 100, 0.1)],
    colors: [0, 1, 'zero'], lineTypes: ['solid', 'solid', 'solid', 'solid', 'dash-long'],
    styleGroups: [{ label: LINE, lines: [0] }, { label: 'Линия EMA', lines: [1] }, { label: 'Границы', lines: [2, 3] }, { label: ZERO, lines: [4] }],
    titleN: 3,
  },

  KST: {
    fields: [PERIOD('Период сигнала'), PERIOD('Период ROC 1', 2000, 1), PERIOD('Период ROC 2', 2000, 1), PERIOD('Период ROC 3', 2000, 1), PERIOD('Период ROC 4', 2000, 1),
      PERIOD('Период MA 1'), PERIOD('Период MA 2'), PERIOD('Период MA 3'), PERIOD('Период MA 4'), PRICE],
    ...SIGNAL_SET,
  },
  TRIX: { fields: [PERIOD(), PERIOD('Период сигнала')], ...SIGNAL_SET },
  TSI: { fields: [PERIOD('Период 1'), PERIOD('Период 2'), PERIOD('Период сигнала'), PRICE], ...SIGNAL_SET },
  RVI: { fields: [PERIOD('Период 1'), PERIOD('Период 2')], ...SIGNAL_SET },

  MACD: { fields: MACD_FIELDS, ...MACD_SET },
  MACD_SIMPLE: { fields: MACD_FIELDS, ...MACD_SET },
  MACD_SMOOTHED: { fields: MACD_FIELDS, ...MACD_SET },
  MACD_WEIGHTED: { fields: MACD_FIELDS, ...MACD_SET },
  PPO: { fields: MACD_FIELDS, ...MACD_SET, lineLabels: ['Сигнальная линия', 'Линия PPO', ZERO] },
  PVO: { fields: MACD_FIELDS.slice(0, 3), ...MACD_SET, lineLabels: ['Сигнальная линия', 'Линия PVO', ZERO] },
  LR_SLOPE: {
    fields: [PERIOD(), PERIOD('Период сигнала'), PRICE, SIGNAL_TYPE],
    lineLabels: ['Сигнальная линия', ZERO], colors: ['indicator', 'zero'], lineTypes: ['solid', 'dash-long'],
    fills: [{ label: 'Гистограмма', opacity: 1, pair: true }], fillAt: 1, titleN: 2,
  },

  AROON: { fields: [PERIOD()], lineLabels: ['Верхняя линия', 'Нижняя линия'], colors: ['grow', 'fall'] },
  ADX: { fields: [PERIOD()], lineLabels: ['Линия ADX', '+DI', '−DI'], colors: ['indicator', 'grow', 'fall'] },
  VORTEX: { fields: [PERIOD()], lineLabels: ['Линия Плюс', 'Линия Минус', ZERO], colors: ['grow', 'fall', 'zero'], lineTypes: ['solid', 'solid', 'dash-long'] },
});
