/**
 * Расчёт индикаторов: поверх цены (placement = overlay в каталоге,
 * src/catalog.js) и в отдельной панели (pane: true — рисует SubChart,
 * src/sub-chart.js; здесь MACD Histogram, остальные — src/pane-indicators.js).
 *
 * compute(series, params) возвращает:
 *   main  — основная линия: по ней легенда, бейдж на шкале, маркеры выделения;
 *   lines — дополнительные линии [{ v, style, alpha }], style: 'line' | 'step'
 *           (ступеньки трейлингов) | 'dots' (SAR) | 'poly' (через пропуски —
 *           зигзаг) | 'hline' (горизонталь на всю ширину по последнему значению);
 *   fill  — заливка между двумя линиями [a, b] (облако Ишимоку);
 *   marks — значки на свечах [{ i, price, up, text }] (фракталы, паттерны);
 *   vbp   — профиль объёма по ценам, считается при отрисовке по видимым свечам;
 *   volume — main в единицах объёма (рисуется в зоне объёмов);
 *   hist  — столбцы гистограммы от нуля (индикаторы отдельной панели);
 *   signals — свои сигналы [{ i, bull, kind }] вместо пересечения цены с main.
 * Сдвинутые вперёд линии (DMA, Аллигатор, Ишимоку) за последней свечой не
 * продолжаются — как и всё остальное на графике.
 *
 * Расшифровка IMA и UMA в спецификации не найдена — считаются как простая
 * средняя по типичной и медианной цене; Day MA — средняя дневных закрытий.
 */

const NaNs = (n) => new Float64Array(n).fill(NaN);

/* ── Базовые ряды ─────────────────────────────────────────── */

function src(s, kind = 'close') {
  const n = s.length;
  if (kind === 'close') return s.c;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = kind === 'hl2' ? (s.h[i] + s.l[i]) / 2 : (s.h[i] + s.l[i] + s.c[i]) / 3;
  }
  return out;
}

/* Тип цены — как в вебе (SeriesType, свойство «Тип цены»): Close по
   умолчанию; Median = (H + L) / 2, Typical = (H + L + C) / 3,
   Weighted = (H + L + 2C) / 4. Volume из веба не берём: линия объёма на
   шкале цены уводит масштаб. */
export const PRICES = ['Close', 'Open', 'High', 'Low', 'Median', 'Typical', 'Weighted'];
function price(s, kind = 'Close') {
  if (kind === 'Open') return s.o;
  if (kind === 'High') return s.h;
  if (kind === 'Low') return s.l;
  if (kind === 'Median') return src(s, 'hl2');
  if (kind === 'Typical') return src(s, 'hlc3');
  if (kind === 'Weighted') {
    const out = new Float64Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = (s.h[i] + s.l[i] + 2 * s.c[i]) / 4;
    return out;
  }
  return s.c;
}
/** Ряд с другой ценой закрытия — для расчётов, которые берут s целиком (VWMA). */
const withPrice = (s, kind) => (kind && kind !== 'Close' ? { ...s, c: price(s, kind) } : s);

/* Тип MA — как в движке графика Финама (поле maType, порядок вариантов оттуда же) */
export const MA_TYPES = ['SMA', 'WMA', 'EMA', 'SMMA'];
const maOf = (type) => ({ WMA: wma, EMA: ema, SMMA: smma })[type] ?? sma;

export function sma(x, p) {
  const n = x.length;
  const out = NaNs(n);
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isNaN(x[i])) { sum += x[i]; cnt++; }
    if (i >= p && !Number.isNaN(x[i - p])) { sum -= x[i - p]; cnt--; }
    if (i >= p - 1 && cnt === p) out[i] = sum / p;
  }
  return out;
}

export function ema(x, p) {
  const n = x.length;
  const out = NaNs(n);
  const k = 2 / (p + 1);
  let seed = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    if (Number.isNaN(v)) continue;
    if (cnt < p) {
      seed += v;
      cnt++;
      if (cnt === p) out[i] = seed / p;
    } else {
      out[i] = v * k + out[i - 1] * (1 - k);
    }
  }
  return out;
}

/** Сглаженная средняя Уайлдера (SMMA, RMA): k = 1 / p. */
function smma(x, p) {
  const n = x.length;
  const out = NaNs(n);
  let seed = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    if (Number.isNaN(v)) continue;
    if (cnt < p) {
      seed += v;
      cnt++;
      if (cnt === p) out[i] = seed / p;
    } else {
      out[i] = (out[i - 1] * (p - 1) + v) / p;
    }
  }
  return out;
}

function wma(x, p) {
  const n = x.length;
  const out = NaNs(n);
  const den = (p * (p + 1)) / 2;
  for (let i = p - 1; i < n; i++) {
    let sum = 0;
    let ok = true;
    for (let j = 0; j < p; j++) {
      const v = x[i - j];
      if (Number.isNaN(v)) { ok = false; break; }
      sum += v * (p - j);
    }
    if (ok) out[i] = sum / den;
  }
  return out;
}

function rollStd(x, p) {
  const n = x.length;
  const out = NaNs(n);
  for (let i = p - 1; i < n; i++) {
    let s = 0;
    let s2 = 0;
    for (let j = i - p + 1; j <= i; j++) { s += x[j]; s2 += x[j] * x[j]; }
    const m = s / p;
    out[i] = Math.sqrt(Math.max(0, s2 / p - m * m));
  }
  return out;
}

function highest(x, p, i) {
  let m = -Infinity;
  for (let j = Math.max(0, i - p + 1); j <= i; j++) if (x[j] > m) m = x[j];
  return m;
}
function lowest(x, p, i) {
  let m = Infinity;
  for (let j = Math.max(0, i - p + 1); j <= i; j++) if (x[j] < m) m = x[j];
  return m;
}

function atr(s, p) {
  const n = s.length;
  const tr = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const pc = i ? s.c[i - 1] : s.c[i];
    tr[i] = Math.max(s.h[i] - s.l[i], Math.abs(s.h[i] - pc), Math.abs(s.l[i] - pc));
  }
  return smma(tr, p);
}

function shift(x, k) {
  const n = x.length;
  const out = NaNs(n);
  for (let i = 0; i < n; i++) {
    const j = i - k;
    if (j >= 0 && j < n) out[i] = x[j];
  }
  return out;
}

/** Линейная регрессия по окну [i0, i1]: { a, b, sd } для y = a + b·(j − i0). */
function linreg(y, i0, i1) {
  const m = i1 - i0 + 1;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let j = 0; j < m; j++) {
    const v = y[i0 + j];
    sx += j; sy += v; sxx += j * j; sxy += j * v;
  }
  const b = (m * sxy - sx * sy) / (m * sxx - sx * sx || 1);
  const a = (sy - b * sx) / m;
  let e = 0;
  for (let j = 0; j < m; j++) { const d = y[i0 + j] - (a + b * j); e += d * d; }
  return { a, b, sd: Math.sqrt(e / m) };
}

/** Квадратичная регрессия по окну: y = a + b·t + c·t² (нормальные уравнения 3 × 3). */
function quadreg(y, i0, i1) {
  const m = i1 - i0 + 1;
  const S = [0, 0, 0, 0, 0];
  const T = [0, 0, 0];
  for (let j = 0; j < m; j++) {
    const t = j / m;             // нормируем, чтобы степени не разъехались
    const v = y[i0 + j];
    let p = 1;
    for (let k = 0; k < 5; k++) { S[k] += p; if (k < 3) T[k] += p * v; p *= t; }
  }
  const A = [[S[0], S[1], S[2]], [S[1], S[2], S[3]], [S[2], S[3], S[4]]];
  const det = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1])
    - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0])
    + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  const D = det(A) || 1;
  const col = (k) => A.map((r, ri) => r.map((v, ci) => (ci === k ? T[ri] : v)));
  const a = det(col(0)) / D;
  const b = det(col(1)) / D;
  const c = det(col(2)) / D;
  const at = (j) => { const t = j / m; return a + b * t + c * t * t; };
  let e = 0;
  for (let j = 0; j < m; j++) { const d = y[i0 + j] - at(j); e += d * d; }
  return { at, sd: Math.sqrt(e / m) };
}

/** Канал по последнему окну: середина ± k·σ, вне окна — пусто. */
function lastWindowChannel(s, p, k, fit) {
  const n = s.length;
  const mid = NaNs(n), up = NaNs(n), dn = NaNs(n);
  const i0 = Math.max(0, n - p);
  const f = fit(s.c, i0, n - 1);
  for (let i = i0; i < n; i++) {
    const v = f.at ? f.at(i - i0) : f.a + f.b * (i - i0);
    mid[i] = v; up[i] = v + k * f.sd; dn[i] = v - k * f.sd;
  }
  return { mid, up, dn };
}

/** Канал «история»: на каждой свече — конец регрессии по окну ± k·σ. */
function rollingChannel(s, p, k, fit) {
  const n = s.length;
  const mid = NaNs(n), up = NaNs(n), dn = NaNs(n);
  for (let i = p - 1; i < n; i++) {
    const f = fit(s.c, i - p + 1, i);
    const v = f.at ? f.at(p - 1) : f.a + f.b * (p - 1);
    mid[i] = v; up[i] = v + k * f.sd; dn[i] = v - k * f.sd;
  }
  return { mid, up, dn };
}

/**
 * Трейлинг-стоп по двум границам: в лонге стоп — dn и только подтягивается
 * вверх, в шорте — up и только опускается; закрытие за стопом переворачивает.
 * На перевороте разрыв, чтобы ступенька не соединялась вертикалью.
 * trend — направление на каждой свече: 1 — восходящий (стоп под ценой),
 * −1 — нисходящий, 0 — ещё не посчитан.
 */
function trailing(s, up, dn) {
  const n = s.length;
  const out = NaNs(n);
  const trend = new Int8Array(n);
  let long = true;
  let stop = NaN;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(up[i]) || Number.isNaN(dn[i])) continue;
    if (Number.isNaN(stop)) { stop = dn[i]; long = true; out[i] = stop; trend[i] = 1; continue; }
    if (long) {
      stop = Math.max(stop, dn[i]);
      if (s.c[i] < stop) { long = false; stop = up[i]; trend[i] = -1; continue; }
    } else {
      stop = Math.min(stop, up[i]);
      if (s.c[i] > stop) { long = true; stop = dn[i]; trend[i] = 1; continue; }
    }
    out[i] = stop;
    trend[i] = long ? 1 : -1;
  }
  return { v: out, trend };
}

/** Фракталы Вильямса: экстремум среди w свечей с каждой стороны. */
/* Вершина — как фрактал в движке Финама (окно 2w + 1 по центру, свеча —
   крайний максимум окна): строго выше w свечей справа и не ниже w слева,
   так что из равных вершин отмечается правая. Впадина — зеркально. */
function pivots(s, w = 2) {
  const hi = [];
  const lo = [];
  for (let i = w; i < s.length - w; i++) {
    let isH = true;
    let isL = true;
    for (let j = 1; j <= w; j++) {
      if (s.h[i] < s.h[i - j] || s.h[i] <= s.h[i + j]) isH = false;
      if (s.l[i] > s.l[i - j] || s.l[i] >= s.l[i + j]) isL = false;
    }
    if (isH) hi.push(i);
    if (isL) lo.push(i);
  }
  return { hi, lo };
}

/** Зигзаг: точки разворота после отката больше pct процентов от экстремума колена. */
/**
 * ZigZag — как в движке Финама (ZigZagSparseSequence; это классический
 * ZigZag MetaTrader): depth — окно поиска экстремума, dev — отклонение в
 * шагах цены (впадина ниже последней вершины хотя бы на dev шагов, и
 * наоборот), back — на сколько свечей назад гасятся более слабые
 * кандидаты. Последнее колено — до текущего экстремума, ещё не
 * подтверждённого. Возвращает вершины по порядку: [{ i, v }].
 */
function zigzagPivots(s, depth, dev, back) {
  const n = s.length;
  if (n <= depth) return [];
  const step = dev * 10 ** -priceDecimals(s);
  const hiMap = new Float64Array(n);
  const loMap = new Float64Array(n);
  let lastHi = 0;
  let lastLo = 0;
  for (let c = depth; c < n; c++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = c - depth + 1; j <= c; j++) { lo = Math.min(lo, s.l[j]); hi = Math.max(hi, s.h[j]); }
    // впадина
    let g = lo;
    if (g === lastLo) g = 0;
    else {
      lastLo = g;
      if (lastHi - g < step) g = 0;
      else for (let t = 1, k = c - 1; t <= back && k >= 0; t++, k--) if (c + t < n && loMap[k] && loMap[k] > g) loMap[k] = 0;
    }
    loMap[c] = s.l[c] === g ? g : 0;
    // вершина
    g = hi;
    if (g === lastHi) g = 0;
    else {
      lastHi = g;
      if (g - lastLo < step) g = 0;
      else for (let t = 1, k = c - 1; t <= back && k >= 0; t++, k--) if (c + t < n && hiMap[k] && hiMap[k] < g) hiMap[k] = 0;
    }
    hiMap[c] = s.h[c] === g ? g : 0;
  }
  // проход по кандидатам: вершины и впадины чередуются, из подряд идущих
  // одного вида остаётся крайняя
  const out = [];
  let w = 0;
  let hiV = 0;
  let loV = 0;
  for (let u = depth; u < n; u++) {
    if (w === 0) {
      if (!hiV && !loV) {
        if (hiMap[u]) { hiV = s.h[u]; w = -1; out.push({ i: u, v: hiV }); }
        if (loMap[u]) { loV = s.l[u]; w = 1; out.push({ i: u, v: loV }); }
      }
    } else if (w === 1) {
      if (loMap[u] && loMap[u] < loV && !hiMap[u]) { out.pop(); loV = loMap[u]; out.push({ i: u, v: loV }); }
      if (hiMap[u] && !loMap[u]) { hiV = hiMap[u]; out.push({ i: u, v: hiV }); w = -1; }
    } else {
      if (hiMap[u] && hiMap[u] > hiV && !loMap[u]) { out.pop(); hiV = hiMap[u]; out.push({ i: u, v: hiV }); }
      if (loMap[u] && !hiMap[u]) { loV = loMap[u]; out.push({ i: u, v: loV }); w = 1; }
    }
  }
  return out;
}

/** Знаков после запятой в ценах ряда (шаг цены для «Отклонения»), до 6. */
function priceDecimals(s) {
  let d = 0;
  for (let i = 0; i < Math.min(s.length, 300); i++) {
    while (d < 6 && Math.abs(s.c[i] * 10 ** d - Math.round(s.c[i] * 10 ** d)) > 1e-6) d++;
  }
  return d;
}

/** Ряд для отрисовки ломаной (style 'poly'): значения в точках, между — NaN. */
function pivotSeries(n, pts) {
  const v = NaNs(n);
  for (const p of pts) v[p.i] = p.v;
  return v;
}

/**
 * ZigZag Retrace: к зигзагу — линии коррекции через вершину (вершина с
 * вершиной, впадина со впадиной) и на каждой — отношение колена к
 * предыдущему: |p[k] − p[k−1]| / |p[k−1] − p[k−2]| (у Финама подписи вида
 * «0,857» посередине линии).
 */
function zigzagRetrace(s, depth, dev, back) {
  const pts = zigzagPivots(s, depth, dev, back);
  const n = s.length;
  const even = pivotSeries(n, pts.filter((_, k) => k % 2 === 0));
  const odd = pivotSeries(n, pts.filter((_, k) => k % 2 === 1));
  const labels = [];
  for (let k = 2; k < pts.length; k++) {
    const a = pts[k - 2];
    const b = pts[k - 1];
    const c = pts[k];
    const prev = Math.abs(b.v - a.v);
    if (!prev) continue;
    labels.push({ i: (a.i + c.i) / 2, price: (a.v + c.v) / 2, text: (Math.abs(c.v - b.v) / prev).toFixed(3).replace('.', ',') });
  }
  return {
    main: pivotSeries(n, pts), mainStyle: 'poly', noValue: true, labels,
    lines: [{ v: even, style: 'poly', alpha: 1 }, { v: odd, style: 'poly', alpha: 1 }],
  };
}

/* ── Скользящие ───────────────────────────────────────────── */

function hma(x, p) {
  const half = wma(x, Math.max(1, Math.round(p / 2)));
  const full = wma(x, p);
  const diff = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) diff[i] = 2 * half[i] - full[i];
  return wma(diff, Math.max(1, Math.round(Math.sqrt(p))));
}

function kama(x, p, fast = 2, slow = 30) {
  const n = x.length;
  const out = NaNs(n);
  const fs = 2 / (fast + 1);
  const ss = 2 / (slow + 1);
  for (let i = p; i < n; i++) {
    const change = Math.abs(x[i] - x[i - p]);
    let vol = 0;
    for (let j = i - p + 1; j <= i; j++) vol += Math.abs(x[j] - x[j - 1]);
    const er = vol ? change / vol : 0;
    const sc = (er * (fs - ss) + ss) ** 2;
    const prev = Number.isNaN(out[i - 1]) ? x[i - 1] : out[i - 1];
    out[i] = prev + sc * (x[i] - prev);
  }
  return out;
}

/** FRAMA (Эйлерс): альфа из фрактальной размерности окна. */
/* Размерность — по High/Low, сглаживается выбранная цена x (в движке
   Финама «Тип цены», по умолчанию Close) */
function frama(s, p, x = s.c) {
  const n = s.length;
  const out = NaNs(n);
  const half = Math.max(1, Math.floor(p / 2));
  for (let i = 2 * half - 1; i < n; i++) {
    const n1 = (highest(s.h, half, i - half) - lowest(s.l, half, i - half)) / half;
    const n2 = (highest(s.h, half, i) - lowest(s.l, half, i)) / half;
    const n3 = (highest(s.h, 2 * half, i) - lowest(s.l, 2 * half, i)) / (2 * half);
    const dim = n1 > 0 && n2 > 0 && n3 > 0 ? (Math.log(n1 + n2) - Math.log(n3)) / Math.log(2) : 1;
    const a = Math.max(0.01, Math.min(1, Math.exp(-4.6 * (dim - 1))));
    const prev = Number.isNaN(out[i - 1]) ? x[i] : out[i - 1];
    out[i] = a * x[i] + (1 - a) * prev;
  }
  return out;
}

/** Гауссово сглаживание, как у Финама (GAUSS_MA: Коэффициент, Степень):
 *  вес свечи j назад — exp(Коэффициент · j^Степень); по умолчанию
 *  −0,001 и 2 — классический гауссов колокол exp(−j² / 2σ²) c σ ≈ 22. */
function gaussMa(x, p, coef = -0.001, pow = 2) {
  const n = x.length;
  const out = NaNs(n);
  const w = [];
  let ws = 0;
  for (let j = 0; j < p; j++) { const v = Math.exp(coef * j ** pow); w.push(v); ws += v; }
  for (let i = p - 1; i < n; i++) {
    let s = 0;
    for (let j = 0; j < p; j++) s += x[i - j] * w[j];
    out[i] = s / ws;
  }
  return out;
}

/* fast — первый элемент Лагерра L0: быстрая линия (фильтрация цены), out —
   основная медленная (сглаживание L0…L3), как в описании Финама */
function laguerre(x, gamma, fast = null) {
  const n = x.length;
  const out = NaNs(n);
  let l0 = x[0], l1 = x[0], l2 = x[0], l3 = x[0];
  for (let i = 0; i < n; i++) {
    const p0 = l0, p1 = l1, p2 = l2;
    l0 = (1 - gamma) * x[i] + gamma * p0;
    l1 = -gamma * l0 + p0 + gamma * p1;
    l2 = -gamma * l1 + p1 + gamma * p2;
    l3 = -gamma * l2 + p2 + gamma * l3;
    if (i >= 4) out[i] = (l0 + 2 * l1 + 2 * l2 + l3) / 6;
    if (fast && i >= 4) fast[i] = l0;
  }
  return out;
}

function vidya(x, p, cmoP) {
  const n = x.length;
  const out = NaNs(n);
  const k = 2 / (p + 1);
  for (let i = cmoP; i < n; i++) {
    let up = 0, dn = 0;
    for (let j = i - cmoP + 1; j <= i; j++) {
      const d = x[j] - x[j - 1];
      if (d > 0) up += d; else dn -= d;
    }
    const cmo = up + dn ? Math.abs((up - dn) / (up + dn)) : 0;
    const prev = Number.isNaN(out[i - 1]) ? x[i] : out[i - 1];
    out[i] = prev + k * cmo * (x[i] - prev);
  }
  return out;
}

function median(x, p) {
  const n = x.length;
  const out = NaNs(n);
  for (let i = p - 1; i < n; i++) {
    const w = Array.from(x.subarray(i - p + 1, i + 1)).sort((a, b) => a - b);
    out[i] = p % 2 ? w[(p - 1) / 2] : (w[p / 2 - 1] + w[p / 2]) / 2;
  }
  return out;
}

function vwma(s, p) {
  const n = s.length;
  const out = NaNs(n);
  let pv = 0, v = 0;
  for (let i = 0; i < n; i++) {
    pv += s.c[i] * s.v[i]; v += s.v[i];
    if (i >= p) { pv -= s.c[i - p] * s.v[i - p]; v -= s.v[i - p]; }
    if (i >= p - 1) out[i] = v ? pv / v : s.c[i];
  }
  return out;
}

/**
 * EVWMA (Fries): EVWMA = ((N − V)·EVWMA₋₁ + V·P) / N — каждая свеча
 * сдвигает среднюю на долю своего объёма V в «объёме» N. N, как у Финама
 * (поля EVWMA и их показ в заголовке — из движка графика): с «Использовать
 * константу» — Константа; без — Множитель × средний объём за Период
 * (по умолчанию 9 × за 9 — объём за период целиком). Множитель 0 — так же,
 * как равный периоду: иначе N = 0 и средняя просто повторяла бы цену.
 * Объём свечи больше N — средняя встаёт на цену.
 */
function evwma(s, p, mult = 0, cst = 0, useC = false) {
  const n = s.length;
  const out = NaNs(n);
  let vs = 0;
  for (let i = 0; i < n; i++) {
    vs += s.v[i];
    if (i >= p) vs -= s.v[i - p];
    if (i < p - 1) continue;
    const N = useC ? cst : mult > 0 ? (mult * vs) / p : vs;
    const v = s.v[i];
    const prev = Number.isNaN(out[i - 1]) ? s.c[i] : out[i - 1];
    out[i] = N > v ? ((N - v) * prev + v * s.c[i]) / N : s.c[i];
  }
  return out;
}

/** VWAP с обнулением на смене суток (на D и крупнее — накопительный). */
function vwap(s, pt = 'Typical') {
  const n = s.length;
  const out = NaNs(n);
  const tp = price(s, pt);
  let pv = 0, v = 0, day = -1;
  const intraday = s.stepSec < 86400;
  for (let i = 0; i < n; i++) {
    const d = Math.floor(s.t[i] / 86400);
    if (intraday && d !== day) { pv = 0; v = 0; day = d; }
    pv += tp[i] * s.v[i]; v += s.v[i];
    out[i] = v ? pv / v : tp[i];
  }
  return out;
}

/** Day MA: средняя последних p дневных закрытий, ступенькой внутри дня. */
/**
 * Day MA (Финам DAY_MA): скользящая средняя по ценам внутри дня — период
 * растёт с каждой новой свечой сессии (n-я свеча — средняя по n) и
 * сбрасывается в начале дня. Тип средней: SMA — среднее с начала дня,
 * WMA — веса 1…n к новым, EMA — α = 2 / (n + 1), SMMA при растущем периоде
 * (α = 1 / n) совпадает с SMA. На дневных и старше свечах не строится
 * (как у Финама): внутри одной свечи дня считать нечего.
 */
function dayMa(s, maType, x) {
  const n = s.length;
  const out = NaNs(n);
  if (n < 2 || s.t[1] - s.t[0] >= 86400) return out;
  let day = null;
  let k = 0;
  let sum = 0;
  let wsum = 0;
  let e = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.floor(s.t[i] / 86400);
    if (d !== day) { day = d; k = 0; sum = 0; wsum = 0; }
    k++;
    const v = x[i];
    sum += v;
    wsum += k * v;
    if (maType === 'WMA') out[i] = wsum / (k * (k + 1) / 2);
    else if (maType === 'EMA') { e = k === 1 ? v : e + (2 / (k + 1)) * (v - e); out[i] = e; }
    else out[i] = sum / k;
  }
  return out;
}

/** Parabolic SAR (Уайлдер): шаг af, максимум maxAf. */
function sar(s, af0, maxAf) {
  const n = s.length;
  const out = NaNs(n);
  const trend = new Int8Array(n);   // 1 — восходящий (точки под ценой), −1 — нисходящий
  if (n < 2) return { v: out, trend };
  let long = s.c[1] >= s.c[0];
  let ep = long ? s.h[0] : s.l[0];
  let sarV = long ? s.l[0] : s.h[0];
  let af = af0;
  for (let i = 1; i < n; i++) {
    sarV += af * (ep - sarV);
    if (long) {
      sarV = Math.min(sarV, s.l[i - 1], i > 1 ? s.l[i - 2] : s.l[i - 1]);
      if (s.l[i] < sarV) { long = false; sarV = ep; ep = s.l[i]; af = af0; }
      else if (s.h[i] > ep) { ep = s.h[i]; af = Math.min(maxAf, af + af0); }
    } else {
      sarV = Math.max(sarV, s.h[i - 1], i > 1 ? s.h[i - 2] : s.h[i - 1]);
      if (s.h[i] > sarV) { long = true; sarV = ep; ep = s.h[i]; af = af0; }
      else if (s.l[i] < ep) { ep = s.l[i]; af = Math.min(maxAf, af + af0); }
    }
    out[i] = sarV;
    trend[i] = long ? 1 : -1;
  }
  return { v: out, trend };
}

/* ── Реестр ───────────────────────────────────────────────── */

const one = (main) => ({ main, lines: [] });
const band = (mid, up, dn, style = 'line') => ({
  main: mid,
  lines: [{ v: up, style, alpha: 0.7 }, { v: dn, style, alpha: 0.7 }],
});
// trend — направление по свечам: линия красится цветом восходящего или
// нисходящего тренда (SETTINGS.trend)
const stop = (s, up, dn) => { const t = trailing(s, up, dn); return { main: t.v, trend: t.trend, lines: [] }; };
const stopLine = (r) => ({ ...r, mainStyle: 'step' });

/** Направление по наклону линии: 1 — растёт, −1 — падает, на ровном
    участке — как было (HMA, Laguerre: «Линия роста» / «Линия падения»). */
function slope(v) {
  const t = new Int8Array(v.length);
  for (let i = 1; i < v.length; i++) {
    if (Number.isNaN(v[i]) || Number.isNaN(v[i - 1])) continue;
    t[i] = v[i] > v[i - 1] ? 1 : v[i] < v[i - 1] ? -1 : t[i - 1] || 1;
  }
  return t;
}
const sloped = (main) => ({ main, trend: slope(main), lines: [] });

/**
 * MACD Histogram — как в движке Финама (MACDHistogramIndicator,
 * MACDHistogramCalculator): MACD = MA(быстрый) − MA(медленный) по типу MA
 * и типу цены — столбцы; сигнальная линия — MA от MACD по типу сигнала;
 * сигналы — где MACD пересекает сигнальную линию (третий ряд движка,
 * MACD − сигнал, через ноль). Нулевая линия — дополнительная линия со своим
 * стилем (пунктир по умолчанию).
 */
/**
 * id из каталога → { params, compute }. Первый параметр — период, если он
 * есть. params показываются в менеджере: «(20, 2, CLOSE)». Имена — из
 * каталога (src/catalog.js): shortName для легенды, tag для тегов.
 */
export const OVERLAYS = {
  // Параметры и умолчания — из движка графика Финама
  // (docs/indicators/indicators-settings.json), порядок — как в его форме
  SMA: { params: [9, 0, 'Close'], compute: (s, [p, k, pt]) => one(shift(sma(price(s, pt), p), k)) },
  EMA: { params: [9, 0, 'Close'], compute: (s, [p, k, pt]) => one(shift(ema(price(s, pt), p), k)) },
  WMA: { params: [9, 0, 'Close'], compute: (s, [p, k, pt]) => one(shift(wma(price(s, pt), p), k)) },
  SMMA: { params: [9, 0, 'Close'], compute: (s, [p, k, pt]) => one(shift(smma(price(s, pt), p), k)) },
  // у Финама три линии: сама DEMA, EMA и EMA от EMA
  DEMA: {
    params: [14, 0, 'Close'],
    compute: (s, [p, k, pt]) => {
      const e = ema(price(s, pt), p);
      const ee = ema(e, p);
      return {
        main: shift(e.map((v, i) => 2 * v - ee[i]), k),
        lines: [{ v: shift(e, k), style: 'line', alpha: 0.6 }, { v: shift(ee, k), style: 'line', alpha: 0.6 }],
      };
    },
  },
  HMA: { params: [20, 0, 'Close'], compute: (s, [p, k, pt]) => sloped(shift(hma(price(s, pt), p), k)) },
  // Период 1 — окно снятия запаздывания, Период 2 — сглаживающая средняя
  ZERO_LAG_MA: {
    params: [21, 21, 0, 'EMA', 'Close'],
    compute: (s, [p1, p2, k, mt, pt]) => {
      const x = price(s, pt);
      const lag = Math.floor((p1 - 1) / 2);
      return one(shift(maOf(mt)(x.map((v, i) => (i >= lag ? 2 * v - x[i - lag] : v)), p2), k));
    },
  },
  VWMA: { params: [9, 0, 'Close'], compute: (s, [p, k, pt]) => one(shift(vwma(withPrice(s, pt), p), k)) },
  // Период, Множитель, Константа, Использовать константу, Сдвиг, Тип цены — как у Финама
  EVWMA: {
    params: [9, 9, 1000, false, 0, 'Close'],
    compute: (s, [p, mu, cst, useC, k, pt]) => one(shift(evwma(withPrice(s, pt), p, mu, cst, useC), k)),
  },
  KAMA: { params: [10, 2, 30, 0, 'Close'], compute: (s, [p, f, sl, k, pt]) => one(shift(kama(price(s, pt), p, f, sl), k)) },
  FRAMA: { params: [14, 0, 'Close'], compute: (s, [p, k, pt]) => one(shift(frama(s, p, price(s, pt)), k)) },
  // Период, Коэффициент, Степень, Сдвиг, Тип цены — как у Финама
  GAUSS_MA: { params: [9, -0.001, 2, 0, 'Close'], compute: (s, [p, c, pw, k, pt]) => one(shift(gaussMa(price(s, pt), p, c, pw), k)) },
  // две линии, как в описании Финама: основная медленная — по наклону
  // («Участок роста» / «Участок снижения»), Base Line — быстрая (L0)
  LAGUERRE_FILTER: {
    params: [0.8],
    compute: (s, [g]) => {
      const fast = NaNs(s.length);
      const main = laguerre(s.c, g, fast);
      return { ...sloped(main), lines: [{ v: fast, style: 'line', alpha: 0.6 }] };
    },
  },
  VIDYA: { params: [12, 9, 0, 'Close'], compute: (s, [p, c, k, pt]) => one(shift(vidya(price(s, pt), p, c), k)) },
  MOVING_MEDIAN: { params: [9, 0, 'Close'], compute: (s, [p, k, pt]) => one(shift(median(price(s, pt), p), k)) },
  // исходная средняя и она же со сдвигом (Displace у Финама — в обе
  // стороны, −2000…2000). Пересечения — значки, как у Финама: средняя
  // снизу вверх через смещённую — «Сигнал покупки» (▲ под свечой), сверху
  // вниз — «Сигнал продажи» (▼ над ней). Это не кнопка «Сигналы» —
  // значки часть индикатора, их цвет и размер в стилях (fills)
  DMA: {
    params: [13, 8, 'SMA', 'Close'],
    compute: (s, [p, k, mt, pt]) => {
      const m = maOf(mt)(price(s, pt), p);
      const dm = shift(m, k);
      const marks = [];
      for (let i = 1; i < s.length; i++) {
        const a = m[i - 1] - dm[i - 1];
        const b = m[i] - dm[i];
        if (Number.isNaN(a) || Number.isNaN(b)) continue;
        if (a <= 0 && b > 0) marks.push({ i, price: s.l[i], up: false, inward: true, fs: 0 });
        else if (a >= 0 && b < 0) marks.push({ i, price: s.h[i], up: true, inward: true, fs: 1 });
      }
      return { main: m, lines: [{ v: dm, style: 'line', alpha: 0.6 }], marks };
    },
  },
  // IMA — средняя по цене с весами Open / High / Low / Close (у Финама
  // по умолчанию только Close с весом 1)
  IMA: {
    params: [9, 0, 'EMA', 0, 0, 0, 1],
    compute: (s, [p, k, mt, wo, wh, wl, wc]) => {
      const w = wo + wh + wl + wc || 1;
      const x = s.c.map((c, i) => (wo * s.o[i] + wh * s.h[i] + wl * s.l[i] + wc * c) / w);
      return one(shift(maOf(mt)(x, p), k));
    },
  },
  UMA: { params: [20, 'Median'], compute: (s, [p, pt]) => one(sma(price(s, pt), p)) },
  // сдвиг, тип MA и тип цены — как у Финама (по умолчанию 0, EMA, Close)
  DAY_MA: { params: [0, 'EMA', 'Close'], compute: (s, [k, mt, pt]) => one(shift(dayMa(s, mt, price(s, pt)), k)) },
  // средняя и сигнальная линия — средняя от неё, у каждой свой сдвиг
  MA_BY_MA: {
    params: [10, 15, 0, 0, 'Close', 'SMA'],
    compute: (s, [p, q, k, ks, pt, mt]) => {
      const ma = maOf(mt);
      const m = ma(price(s, pt), p);
      return { main: shift(m, k), lines: [{ v: shift(ma(m, q), ks), style: 'line', alpha: 0.6 }] };
    },
  },
  LINE_MA: {
    params: [13, 26, 'SMA', 'Close'],
    compute: (s, [f, sl, mt, pt]) => {
      const x = price(s, pt);
      return { main: maOf(mt)(x, f), lines: [{ v: maOf(mt)(x, sl), style: 'line', alpha: 0.6 }] };
    },
  },
  // как у Финама: три средние; выстроены по росту (1 > 2 > 3) — зона
  // роста, по падению — зона падения. Линий нет — только фон зон
  MA_TREND: {
    params: [12, 26, 100, 'EMA', 'Close'],
    compute: (s, [p1, p2, p3, mt, pt]) => {
      const x = price(s, pt);
      const [a, b, c] = [p1, p2, p3].map((p) => maOf(mt)(x, p));
      const zones = new Int8Array(s.length);
      for (let i = 0; i < s.length; i++) zones[i] = a[i] > b[i] && b[i] > c[i] ? 1 : a[i] < b[i] && b[i] < c[i] ? -1 : 0;
      return { main: NaNs(s.length), lines: [], zones, noValue: true };
    },
  },
  VWAP: { params: ['Typical'], compute: (s, [pt]) => one(vwap(s, pt)) },
  VOLUME_MA: { params: [7], compute: (s, [p]) => ({ ...one(sma(s.v, p)), volume: true }) },

  BB: {
    params: [20, 0, 2, 'Close'],
    compute: (s, [p, k, dev, pt]) => {
      const x = price(s, pt);
      const m = sma(x, p);
      const sd = rollStd(x, p);
      return band(shift(m, k), shift(m.map((v, i) => v + dev * sd[i]), k), shift(m.map((v, i) => v - dev * sd[i]), k));
    },
  },
  // отклонение — в процентах от средней
  ENVELOPES: {
    params: [14, 1, 0, 'Close', 'SMA'],
    compute: (s, [p, pct, k, pt, mt]) => {
      const m = shift(maOf(mt)(price(s, pt), p), k);
      return band(m, m.map((v) => v * (1 + pct / 100)), m.map((v) => v * (1 - pct / 100)));
    },
  },
  DONCHIAN: {
    params: [25, 0],
    compute: (s, [p, k]) => {
      const up = shift(s.h.map((_, i) => (i >= p - 1 ? highest(s.h, p, i) : NaN)), k);
      const dn = shift(s.l.map((_, i) => (i >= p - 1 ? lowest(s.l, p, i) : NaN)), k);
      return band(up.map((v, i) => (v + dn[i]) / 2), up, dn);
    },
  },
  // у Финама середина и границы, как у Дончиана, но без текущей свечи
  PRICE_CHANNEL: {
    params: [10, 0],
    compute: (s, [p, k]) => {
      const up = shift(s.h.map((_, i) => (i >= p ? highest(s.h, p, i - 1) : NaN)), k);
      const dn = shift(s.l.map((_, i) => (i >= p ? lowest(s.l, p, i - 1) : NaN)), k);
      return band(up.map((v, i) => (v + dn[i]) / 2), up, dn);
    },
  },
  // середина — EMA (описание индикатора в справочнике Финама)
  ATR_CHANNEL: {
    params: [50, 20, 3, 0],
    compute: (s, [p, ap, mult, k]) => {
      const m = ema(s.c, p);
      const a = atr(s, ap);
      return band(shift(m, k), shift(m.map((v, i) => v + mult * a[i]), k), shift(m.map((v, i) => v - mult * a[i]), k));
    },
  },
  FRACTAL_CHAN: {
    params: [2],
    compute: (s, [w]) => {
      const { hi, lo } = pivots(s, w);
      const up = NaNs(s.length);
      const dn = NaNs(s.length);
      let h = NaN, l = NaN, a = 0, b = 0;
      for (let i = 0; i < s.length; i++) {
        // фрактал подтверждается через w свечей после вершины
        while (a < hi.length && hi[a] + w <= i) h = s.h[hi[a++]];
        while (b < lo.length && lo[b] + w <= i) l = s.l[lo[b++]];
        up[i] = h; dn[i] = l;
      }
      return { main: up, mainStyle: 'step', lines: [{ v: dn, style: 'step', alpha: 1 }] };
    },
  },
  LINEAR_REG: {
    params: [50, 2],
    compute: (s, [p, k]) => { const c = lastWindowChannel(s, Math.min(p, s.length), k, linreg); return band(c.mid, c.up, c.dn); },
  },
  LRC_HISTORY: {
    params: [20, 2, 'Close'],
    compute: (s, [p, k, pt]) => { const c = rollingChannel(withPrice(s, pt), p, k, linreg); return band(c.mid, c.up, c.dn); },
  },
  QUADRATIC_REG: {
    params: [50, 2],
    compute: (s, [p, k]) => { const c = lastWindowChannel(s, Math.min(p, s.length), k, quadreg); return band(c.mid, c.up, c.dn); },
  },
  QRC_HISTORY: {
    params: [20, 2, 'Close'],
    compute: (s, [p, k, pt]) => { const c = rollingChannel(withPrice(s, pt), p, k, quadreg); return band(c.mid, c.up, c.dn); },
  },

  // периоды челюстей, зубов и губ, затем их сдвиги (в заголовке — только периоды)
  ALLIGATOR: {
    params: [13, 8, 5, 8, 5, 3],
    compute: (s, [j, t, l, sj = 8, st = 5, sl = 3]) => {
      const m = src(s, 'hl2');
      return {
        main: shift(smma(m, j), sj),
        lines: [{ v: shift(smma(m, t), st), style: 'line', alpha: 0.75 }, { v: shift(smma(m, l), sl), style: 'line', alpha: 0.5 }],
      };
    },
  },
  ICHIMOKU: {
    params: [9, 26, 52],
    compute: (s, [a, b, c]) => {
      const mid = (p) => s.h.map((_, i) => (i >= p - 1 ? (highest(s.h, p, i) + lowest(s.l, p, i)) / 2 : NaN));
      const tenkan = mid(a);
      const kijun = mid(b);
      const spanA = shift(tenkan.map((v, i) => (v + kijun[i]) / 2), b);
      const spanB = shift(mid(c), b);
      return {
        main: kijun,
        lines: [
          { v: tenkan, style: 'line', alpha: 0.6 },
          { v: spanA, style: 'line', alpha: 0.45 },
          { v: spanB, style: 'line', alpha: 0.45 },
          { v: shift(s.c, -b), style: 'line', alpha: 0.3 },
        ],
        fill: [spanA, spanB],
      };
    },
  },
  SAR: { params: [0.02, 0.2], compute: (s, [a, m]) => { const r = sar(s, a, m); return { main: r.v, trend: r.trend, mainStyle: 'dots', lines: [] }; } },

  // у трейлингов «Тип цены» — первым полем, как в форме Финама
  ATR_TRAIL: {
    params: ['Close', 14, 3],
    compute: (s, [pt, p, k]) => {
      const x = price(s, pt);
      const a = atr(s, p);
      return stopLine(stop(s, x.map((v, i) => v + k * a[i]), x.map((v, i) => v - k * a[i])));
    },
  },
  BOLLINGER_TS: {
    params: ['Close', 12, 5],
    compute: (s, [pt, p, k]) => {
      const x = price(s, pt);
      const m = sma(x, p);
      const sd = rollStd(x, p);
      return stopLine(stop(s, m.map((v, i) => v + k * sd[i]), m.map((v, i) => v - k * sd[i])));
    },
  },
  HIGH_LOW_TS: {
    params: [12],
    // экстремумы прошлых p свечей, без текущей: иначе закрытие никогда не
    // выйдет за стоп и он не перевернётся
    compute: (s, [p]) => stopLine(stop(s,
      s.h.map((_, i) => (i ? highest(s.h, p, i - 1) : NaN)),
      s.l.map((_, i) => (i ? lowest(s.l, p, i - 1) : NaN)))),
  },
  // экстремумы — по выбранной цене (у Финама по умолчанию Median)
  CHANDELIER: {
    params: ['Median', 14, 3],
    compute: (s, [pt, p, k]) => {
      const x = price(s, pt);
      const a = atr(s, p);
      return stopLine(stop(s, x.map((_, i) => lowest(x, p, i) + k * a[i]), x.map((_, i) => highest(x, p, i) - k * a[i])));
    },
  },
  // дистанция — в пунктах цены
  CONST_TS: {
    params: ['Close', 3],
    compute: (s, [pt, d]) => { const x = price(s, pt); return stopLine(stop(s, x.map((v) => v + d), x.map((v) => v - d))); },
  },
  PERCENT_TS: {
    params: ['Close', 3],
    compute: (s, [pt, p]) => { const x = price(s, pt); return stopLine(stop(s, x.map((v) => v * (1 + p / 100)), x.map((v) => v * (1 - p / 100)))); },
  },
  STD_DEV_TRAIL: {
    params: [20, 2],
    compute: (s, [p, k]) => { const sd = rollStd(s.c, p); return stopLine(stop(s, s.c.map((v, i) => v + k * sd[i]), s.c.map((v, i) => v - k * sd[i]))); },
  },
  LRC_TS: {
    params: ['Close', 20, 2],
    compute: (s, [pt, p, k]) => { const c = rollingChannel(withPrice(s, pt), p, k, linreg); return stopLine(stop(s, c.up, c.dn)); },
  },
  QRC_TS: {
    params: ['Close', 20, 2],
    compute: (s, [pt, p, k]) => { const c = rollingChannel(withPrice(s, pt), p, k, quadreg); return stopLine(stop(s, c.up, c.dn)); },
  },

  FRACTALS: {
    params: [2],
    compute: (s, [w]) => {
      const { hi, lo } = pivots(s, w);
      const marks = [...hi.map((i) => ({ i, price: s.h[i], up: true })), ...lo.map((i) => ({ i, price: s.l[i], up: false }))];
      return { main: NaNs(s.length), lines: [], marks, noValue: true };
    },
  },
  // Глубина, Отклонение (в шагах цены), Шаг — как у Финама
  ZIGZAG: {
    params: [12, 5, 3],
    compute: (s, [dp, dv, bk]) => ({ main: pivotSeries(s.length, zigzagPivots(s, dp, dv, bk)), mainStyle: 'poly', lines: [], noValue: true }),
  },
  ZIGZAG_RETRACE: { params: [12, 5, 3], compute: (s, [dp, dv, bk]) => zigzagRetrace(s, dp, dv, bk) },
  SUPPORT_LEVELS: { params: [3], compute: (s, [k]) => levels(s, k, false) },
  RESISTANCE_LEVELS: { params: [3], compute: (s, [k]) => levels(s, k, true) },
  SUPPORT_LINE: { params: [5], compute: (s, [w]) => trendLine(s, w, false) },
  RESISTANCE_LINE: { params: [5], compute: (s, [w]) => trendLine(s, w, true) },
  CANDLE_PATTERNS: { params: ['Engulfing', 'Hammer', 'Doji'], compute: (s) => patterns(s) },
  VOLUME_BY_PRICE: { params: [10], compute: (s, [rows]) => ({ main: NaNs(s.length), lines: [], vbp: rows, noValue: true }) },
  // отдельная панель (SubChart) — в src/pane-indicators.js
};

/* ── Расширенные настройки ────────────────────────────────── */

/* Поле на параметр (по индексу в params) — один из контролов формы:
   int / num — Slider-Input (периоды, сдвиги, множители); select — селектор
   со списком (Тип цены, Тип MA); bool — свич. null — параметр не
   настраивается (у Финама такого поля нет или алгоритм другой).
   Набор полей, подписи, умолчания и диапазоны — из движка графика Финама
   (docs/indicators/indicators-settings.json): период 2–2000, сдвиг 0–2000.
   Где у Финама граница не задана — по смыслу. br — отступ перед полем,
   как между группами периодов и сдвигов у Alligator. smax — верх полосы:
   ходовые периоды 7–200 (SMA 200 — классика), сдвиг обычно однозначный.
   Больше — с клавиатуры или в точном режиме, до max. */
const PERIOD = (label = 'Период', max = 2000, min = 2) => ({ label, kind: 'int', min, max, smax: Math.min(max, 200), step: 1 });
// shift — сдвиг, а не период: в имя индикатора («SMA20») не идёт (chart.js)
const SHIFT = (label = 'Сдвиг', br = false, min = 0) => ({ label, kind: 'int', min, max: 2000, smax: 50, step: 1, br, shift: true });
const NUM = (label, min, max, step) => ({ label, kind: 'num', min, max, step });
const SELECT = (label, options) => ({ label, kind: 'select', options });
const BOOL = (label) => ({ label, kind: 'bool' });
const PRICE = SELECT('Тип цены', PRICES);
// у ATR Trail и Chandelier в списке Финама нет High и Low
const PRICE_TS = SELECT('Тип цены', PRICES.filter((p) => p !== 'High' && p !== 'Low'));
const MA_TYPE = SELECT('Тип MA', MA_TYPES);
const MA = { fields: [PERIOD(), SHIFT(), PRICE] };
function MA_FIELDS_LEGACY() { return { fields: [PERIOD(), PRICE] }; }
const BAND = ['средняя', 'верхняя', 'нижняя'];
/* Роли цветов линий (colors): номер цвета в пресете индикатора (наборы
   палитры, src/style-sheet.js) или 'grow' / 'fall' — токены роста и
   падения. Раскладка — как стили в движке Финама: у каналов «Середина» и
   «Границы» (обе границы одним цветом), у Ишимоку Span A и B одним. */
const MID_BOUNDS = [0, 1, 1];
/* Группы стилей (styleGroups): строки шторки стилей — как поля стиля в
   движке Финама (indicators-settings.json, styles); строка правит все свои
   линии. lines — номера линий, 'rest' — все оставшиеся, 'all' — все. */
const MID_BOUNDS_STYLES = [{ label: 'Середина', lines: [0] }, { label: 'Границы', lines: 'rest' }];
const ALL_LINES_STYLE = [{ label: 'Линии', lines: 'all' }];
/* ZigZag у Финама: Глубина 1–10000, Отклонение 1–1000, Шаг 1–10000 */
const ZIGZAG_FIELDS = [
  { label: 'Глубина', kind: 'int', min: 1, max: 10000, smax: 100, step: 1 },
  { label: 'Отклонение', kind: 'int', min: 1, max: 1000, smax: 100, step: 1 },
  { label: 'Шаг', kind: 'int', min: 1, max: 10000, smax: 50, step: 1 },
];
/* Трейлинги и SAR: линия одна, но красится по направлению — два стиля,
   как у Финама: «Нисходящий тренд» (падение) и «Восходящий тренд» (рост).
   У каждого свои цвет, прозрачность, толщина (и тип у ступенек). */
const TREND = { trend: true, lineLabels: ['Нисходящий тренд', 'Восходящий тренд'], colors: ['fall', 'grow'] };
/* То же по наклону линии (HMA, Laguerre) — у Финама «Линия роста» первой:
   trendUp — номер стиля растущего участка */
const SLOPE = { trend: true, trendUp: 0, lineLabels: ['Линия роста', 'Линия падения'], colors: ['grow', 'fall'] };

/**
 * id → { fields, lines, fills, noLines, titleN }: поля параметров, имена
 * линий (основная первой — «Линия «челюсти»»; у одной линии — просто
 * «Линия»), заливки и значки { label, opacity } (у них в стиле только цвет
 * и прозрачность, у значков с width — ещё размер; opacity и width — по
 * умолчанию; color: 'indicator' — цвет индикатора, иначе рост / падение),
 * colors — роли цветов линий по умолчанию (см. MID_BOUNDS; 'indicator' —
 * цвет индикатора), preset —
 * номер пресета, если у индикатора свой канон (Аллигатор),
 * styleGroups — строки стилей как у Финама (одна строка — несколько линий),
 * trend — два стиля по направлению тренда (lineLabels — подписи строк),
 * noLines — стилей линий нет, noType — у линии нет типа (точки SAR),
 * styleTitle — заголовок быстрой шторки стилей
 * (фракталы рисуются только значками), и сколько параметров показывать в
 * заголовке карусели (Alligator(13,8,5)).
 */
export const SETTINGS = {
  SMA: MA, EMA: MA, WMA: MA, SMMA: MA, VWMA: MA,
  // в заголовке, как у Финама: с константой — она вместо периода и множителя
  EVWMA: {
    // свич own — своим списком, «Константа» (showIf) — под ним, когда включён
    fields: [PERIOD('Период', 2000, 2), NUM('Множитель', 0, 50, 0.1), { ...NUM('Константа', 1, 1e9, 0.1), smax: 10000, showIf: 3 },
      { ...BOOL('Использовать константу'), own: true }, SHIFT(), PRICE],
    titleParams: ([p, mu, cst, useC, k, pt]) => (useC ? [cst, k, pt] : [p, mu, k, pt]),
  },
  // строки — в порядке Финама: EMA, EMA от EMA, DEMA (основная — последней)
  DEMA: {
    ...MA,
    colors: [0, 1, 2],
    styleGroups: [{ label: 'Линия EMA', lines: [1] }, { label: 'EMA от EMA', lines: [2] }, { label: 'Линия DEMA', lines: [0] }],
  },
  HMA: { ...MA, ...SLOPE },
  MOVING_MEDIAN: MA, FRAMA: MA,
  // коэффициент обычно отрицательный — знак тапом по полю (signed), как у
  // смещения цены алерта; шаг 0,001 и 1 — как в приложении («−0,001», «2»)
  GAUSS_MA: {
    fields: [PERIOD('Период', 2000, 2), { ...NUM('Коэффициент', -1, 1, 0.001), signed: true }, NUM('Степень', 0, 10, 1), SHIFT(), PRICE],
  },
  ZERO_LAG_MA: { fields: [PERIOD('Период 1'), PERIOD('Период 2'), SHIFT(), MA_TYPE, PRICE] },
  KAMA: { fields: [PERIOD(), PERIOD('Быстрый'), PERIOD('Медленный'), SHIFT(), PRICE] },
  LAGUERRE_FILTER: {
    fields: [NUM('Гамма', 0, 1, 0.01)],
    ...SLOPE,
    lineLabels: ['Участок роста', 'Участок снижения', 'Base Line'],
    colors: ['grow', 'fall', 'indicator'],
  },
  VIDYA: { fields: [PERIOD('Период EMA'), PERIOD('Период CMO'), SHIFT(), PRICE] },
  // подписи и сигналы — как в стилях Финама; границы у треугольников
  // («Показывать границу») на бою не видно — не делаем
  DMA: {
    fields: [PERIOD(), SHIFT('Сдвиг', false, -2000), MA_TYPE, PRICE],
    lines: ['основная', 'смещённая'], lineLabels: ['Линия', 'Линия смещения'], colors: [0, 1],
    // width — размер треугольника 1–5, как у фракталов; цвета — рост и падение
    fills: [{ label: 'Сигнал покупки', opacity: 1, width: 1 }, { label: 'Сигнал продажи', opacity: 1, width: 1 }],
  },
  IMA: {
    fields: [PERIOD(), SHIFT(), MA_TYPE,
      NUM('Вес Open', 0, 10, 0.1), NUM('Вес High', 0, 10, 0.1), NUM('Вес Low', 0, 10, 0.1), NUM('Вес Close', 0, 10, 0.1)],
    titleN: 1,
  },
  // UMA и Day MA у Финама считаются иначе (по старшим таймфреймам) — пока свои
  UMA: MA_FIELDS_LEGACY(),
  DAY_MA: { fields: [SHIFT(), MA_TYPE, PRICE] },
  MA_BY_MA: {
    fields: [PERIOD(), PERIOD('Период сигнала'), SHIFT('Сдвиг', true), SHIFT('Сдвиг сигнала'), PRICE, MA_TYPE],
    lines: ['основная', 'сигнал'],
    colors: [0, 1],
    titleN: 2,
  },
  LINE_MA: { fields: [PERIOD('Период 1'), PERIOD('Период 2'), MA_TYPE, PRICE], lines: ['1', '2'], colors: [0, 1] },
  MA_TREND: {
    fields: [PERIOD('Период 1'), PERIOD('Период 2'), PERIOD('Период 3'), MA_TYPE, PRICE],
    noLines: true,
    fills: [{ label: 'Рост', opacity: 0.12 }, { label: 'Падение', opacity: 0.12 }],
    styleTitle: 'Зоны тренда',
  },
  VWAP: { fields: [PRICE] },
  // линия и заливка под ней в зоне объёмов (у Финама «Граница» и «Заливка»)
  VOLUME_MA: {
    fields: [PERIOD()],
    styleGroups: [{ label: 'Граница', lines: [0] }],
    fills: [{ label: 'Заливка', opacity: 0.12, color: 'indicator' }],
  },

  BB: { fields: [PERIOD(), SHIFT(), NUM('Отклонение', 0, 5, 0.1), PRICE], lines: BAND, colors: MID_BOUNDS, styleGroups: MID_BOUNDS_STYLES },
  // у Финама один стиль на все линии конверта — общий цвет
  ENVELOPES: { fields: [PERIOD(), NUM('Отклонение, %', 0, 50, 0.1), SHIFT(), PRICE, MA_TYPE], lines: BAND, styleGroups: ALL_LINES_STYLE },
  DONCHIAN: { fields: [PERIOD(), SHIFT()], lines: BAND, colors: MID_BOUNDS, styleGroups: MID_BOUNDS_STYLES },
  PRICE_CHANNEL: { fields: [PERIOD(), SHIFT()], lines: BAND, colors: MID_BOUNDS, styleGroups: MID_BOUNDS_STYLES },
  ATR_CHANNEL: { fields: [PERIOD('Период MA'), PERIOD('Период ATR'), NUM('Множитель', 0.1, 10, 0.1), SHIFT()], lines: BAND, colors: MID_BOUNDS, styleGroups: MID_BOUNDS_STYLES },
  // фракталы Билла Вильямса — всегда по 2 свечи с каждой стороны
  FRACTAL_CHAN: { fields: [null], lines: ['верхняя', 'нижняя'], colors: [0, 1] },
  LINEAR_REG: { fields: [PERIOD('Количество'), NUM('Отклонение', 0, 5, 0.1)], lines: BAND, colors: MID_BOUNDS, styleGroups: MID_BOUNDS_STYLES },
  LRC_HISTORY: { fields: [PERIOD('Период', 400), NUM('Отклонение', 0, 5, 0.1), PRICE], lines: BAND, colors: MID_BOUNDS, styleGroups: MID_BOUNDS_STYLES },
  QUADRATIC_REG: { fields: [PERIOD('Количество'), NUM('Множитель сигма', 0, 5, 0.1)], lines: BAND, colors: MID_BOUNDS, styleGroups: MID_BOUNDS_STYLES },
  QRC_HISTORY: { fields: [PERIOD('Период', 400, 3), NUM('Множитель сигма', 0, 5, 0.1), PRICE], lines: BAND, colors: MID_BOUNDS, styleGroups: MID_BOUNDS_STYLES },

  ALLIGATOR: {
    fields: [
      PERIOD('Период «челюсти»'), PERIOD('Период «зубы»'), PERIOD('Период «губы»'),
      SHIFT('Сдвиг «челюсти»', true), SHIFT('Сдвиг «зубы»'), SHIFT('Сдвиг «губы»'),
    ],
    lines: ['челюсти', 'зубы', 'губы'],
    // канон Билла Вильямса (и у Финама): челюсти синие, зубы красные, губы
    // зелёные — первый пресет палитры [красный, синий, зелёный]
    preset: 0,
    colors: [1, 0, 2],
    titleN: 3,
  },
  ICHIMOKU: {
    fields: [PERIOD('Период Tenkan-sen'), PERIOD('Период Kijun-sen'), PERIOD('Период Senkou Span B')],
    lines: ['Kijun-sen', 'Tenkan-sen', 'Senkou Span A', 'Senkou Span B', 'Chikou Span'],
    // Kijun и Tenkan — разными цветами, Span A и B — одним (как у Финама),
    // Chikou — цветом Kijun, приглушённая
    colors: [0, 1, 2, 2, 0],
    // облако: Span A выше Span B — растущее, ниже — падающее
    fills: [{ label: 'Канал роста', opacity: 0.12 }, { label: 'Канал падения', opacity: 0.12 }],
  },
  // точки, а не линия: толщина — размер точки, типа линии нет
  SAR: { fields: [NUM('Шаг', 0.001, 0.2, 0.001), NUM('Максимум', 0.001, 1, 0.001)], noType: true, ...TREND },

  ATR_TRAIL: { fields: [PRICE_TS, PERIOD(), NUM('Множитель', 1, 10, 0.1)], titleN: 3, ...TREND },
  BOLLINGER_TS: { fields: [PRICE, PERIOD(), NUM('Отклонение', 0, 10, 0.1)], ...TREND },
  HIGH_LOW_TS: { fields: [PERIOD()], ...TREND },
  CHANDELIER: { fields: [PRICE_TS, PERIOD(), NUM('Множитель', 1, 10, 0.1)], ...TREND },
  CONST_TS: { fields: [PRICE, NUM('Дистанция', 0.1, 100, 0.1)], ...TREND },
  PERCENT_TS: { fields: [PRICE, NUM('Отступ, %', 0.1, 50, 0.1)], ...TREND },
  // у Финама ещё период трейлинга — алгоритм другой, пока свой
  STD_DEV_TRAIL: { fields: [PERIOD(), NUM('Отклонение', 0, 5, 0.1)], ...TREND },
  LRC_TS: { fields: [PRICE, PERIOD('Период', 400), NUM('Отклонение', 1, 5, 0.1)], ...TREND },
  QRC_TS: { fields: [PRICE, PERIOD('Период', 400, 3), NUM('Множитель сигма', 1, 5, 0.1)], ...TREND },

  // у Финама без параметров; линий нет — только значки, у верхних и
  // нижних свой цвет (по умолчанию рост и падение, как у Финама)
  FRACTALS: {
    fields: [null],
    colors: ['grow'],
    noLines: true,
    // width — размер значка 1–5 («Толщина» у фракталов в приложении Финама)
    fills: [{ label: 'Верхний фрактал', opacity: 1, width: 1 }, { label: 'Нижний фрактал', opacity: 1, width: 1 }],
    styleTitle: 'Фракталы',
  },
  // поддержка — цветом роста, сопротивление — падения (у Финама так же)
  SUPPORT_LEVELS: { fields: [null], colors: ['grow'], styleGroups: ALL_LINES_STYLE },
  RESISTANCE_LEVELS: { fields: [null], colors: ['fall'], styleGroups: ALL_LINES_STYLE },
  ZIGZAG: { fields: ZIGZAG_FIELDS },
  // линии коррекции (вершина с вершиной, впадина со впадиной) — одним стилем
  ZIGZAG_RETRACE: {
    fields: ZIGZAG_FIELDS,
    colors: ['indicator', 'fall'],
    styleGroups: [{ label: 'Линия', lines: [0] }, { label: 'Линия коррекции', lines: 'rest' }],
  },
  // линии поддержки / сопротивления и паттерны у Финама считаются
  // по-другому (период 63…) — пока свои
  SUPPORT_LINE: { fields: [PERIOD('Свечей по сторонам', 20, 1)] },
  RESISTANCE_LINE: { fields: [PERIOD('Свечей по сторонам', 20, 1)] },
  // буквы на свечах — без линий, цвет и прозрачность значков (цвет индикатора)
  CANDLE_PATTERNS: {
    fields: [null, null, null],
    noLines: true,
    fills: [{ label: 'Значки', opacity: 1, color: 'indicator' }],
    styleTitle: 'Значки',
  },
  // гистограмма объёма по цене — у Финама два цвета: объём растущих и
  // падающих свечей
  VOLUME_BY_PRICE: {
    fields: [PERIOD('Количество', 100)],
    noLines: true,
    fills: [{ label: 'Рост', opacity: 0.18 }, { label: 'Падение', opacity: 0.18 }],
    styleTitle: 'Профиль',
  },

  // ── отдельная панель ──
  // Figma «MACD Histogram» (5987:118607): три периода, стили «Сигнальная
  // линия», «Заливка» (столбцы: пара рост / падение, только палитра и
  // прозрачность — 5987:120393), «Нулевая линия» (толщина и тип, пунктир —
  // 5987:120585); ниже тип цены, тип MA, тип сигнала и сигналы. Имя — как в
  // легенде макета: «MACD Histo», в карусели «MACD Histo (12,26,9)»
  MACD_HISTOGRAM: {
    name: 'MACD Histo',
    titleN: 3,          // в карусели только периоды: «MACD Histo (12,26,9)»
    fields: [PERIOD('Быстрый период'), PERIOD('Медленный период'), PERIOD('Период сигнала'), PRICE, MA_TYPE, SELECT('Тип сигнала', MA_TYPES)],
    lines: ['сигнальная', 'нулевая'],
    lineLabels: ['Сигнальная линия', 'Нулевая линия'],
    colors: ['indicator', 'zero'],
    lineTypes: ['solid', 'dash-long'],
    color: '#9C27B0',   // Palette / Color, ряд 4 — сигнальная линия в макете
    fills: [{ label: 'Заливка', opacity: 1, pair: true }],
    fillAt: 1,          // «Заливка» — между сигнальной и нулевой линией
  },
};

/** Уровни: k последних фрактальных вершин (или впадин) — горизонтали. */
function levels(s, k, high) {
  const { hi, lo } = pivots(s, 3);
  const idx = (high ? hi : lo).slice(-k);
  const lines = idx.map((i) => {
    const v = NaNs(s.length);
    v.fill(high ? s.h[i] : s.l[i], i);
    return { v, style: 'line', alpha: 0.8 };
  });
  const main = lines.pop()?.v ?? NaNs(s.length);
  return { main, lines, mainStyle: 'line' };
}

/** Линия через две последние вершины (или впадины), продлённая до конца. */
function trendLine(s, w, high) {
  const { hi, lo } = pivots(s, w);
  const idx = (high ? hi : lo).slice(-2);
  const main = NaNs(s.length);
  if (idx.length === 2) {
    const [a, b] = idx;
    const ya = high ? s.h[a] : s.l[a];
    const yb = high ? s.h[b] : s.l[b];
    for (let i = a; i < s.length; i++) main[i] = ya + ((yb - ya) * (i - a)) / (b - a);
  }
  return one(main);
}

/** Свечные паттерны: поглощение, молот / повешенный, доджи. */
function patterns(s) {
  const marks = [];
  for (let i = 1; i < s.length; i++) {
    const body = Math.abs(s.c[i] - s.o[i]);
    const range = s.h[i] - s.l[i] || 1e-9;
    const pb = Math.abs(s.c[i - 1] - s.o[i - 1]);
    const bull = s.c[i] > s.o[i];
    const prevBull = s.c[i - 1] > s.o[i - 1];
    if (bull !== prevBull && body > pb * 1.2
      && Math.max(s.o[i], s.c[i]) >= Math.max(s.o[i - 1], s.c[i - 1])
      && Math.min(s.o[i], s.c[i]) <= Math.min(s.o[i - 1], s.c[i - 1])) {
      marks.push({ i, price: bull ? s.l[i] : s.h[i], up: !bull, text: 'E' });
    } else if (body / range < 0.08) {
      marks.push({ i, price: s.h[i], up: true, text: 'D' });
    } else {
      const lowerWick = Math.min(s.o[i], s.c[i]) - s.l[i];
      if (lowerWick > body * 2.2 && s.h[i] - Math.max(s.o[i], s.c[i]) < body * 0.5) {
        marks.push({ i, price: s.l[i], up: false, text: 'H' });
      }
    }
  }
  return { main: NaNs(s.length), lines: [], marks, noValue: true };
}

/** Посчитать индикатор: { main, lines, marks, … } или null, если он не поверх цены. */
export function computeOverlay(series, id, params) {
  const def = OVERLAYS[id];
  if (!def || !series || series.length < 2) return null;
  return def.compute(series, params ?? def.params);
}

/**
 * Сигналы скользящих средних и трейлингов — как в вебе (ma_and_trailings_*,
 * подсказки «indicators_signals» в i18n):
 * - confirm: закрытие пересекло основную линию — снизу вверх начинается
 *   растущий тренд (бычий), сверху вниз — падающий (медвежий);
 * - fading: свеча достала линию, но закрылась по ту же сторону — над линией
 *   это ослабление растущего тренда (медвежий), под ней — падающего (бычий).
 * Разрыв на свече разворота у трейлинга — тоже пересечение.
 * @returns {{i:number, bull:boolean, kind:'confirm'|'fading'}[]}
 */
export function maSignals(s, main) {
  const out = [];
  for (let i = 1; i < s.length; i++) {
    const m0 = main[i - 1];
    if (Number.isNaN(m0)) continue;
    // у трейлинга на свече разворота линии нет (разрыв ступеньки) —
    // закрытие сравниваем с пробитым стопом прошлой свечи
    const m = Number.isNaN(main[i]) ? m0 : main[i];
    const above0 = s.c[i - 1] > m0;
    const above = s.c[i] > m;
    if (!above0 && above) out.push({ i, bull: true, kind: 'confirm' });
    else if (above0 && !above) out.push({ i, bull: false, kind: 'confirm' });
    else if (above && s.l[i] <= m) out.push({ i, bull: false, kind: 'fading' });
    else if (!above && s.h[i] >= m) out.push({ i, bull: true, kind: 'fading' });
  }
  return out;
}

/**
 * Строки стилей линий в шторке настроек для n линий: [{ label, idx }] —
 * подпись и номера линий, которые строка правит. По группам Финама
 * (styleGroups), иначе по строке на линию: «Линия», «Линия «верхняя»»…, у
 * трендовых — «Нисходящий тренд» / «Восходящий тренд».
 */
export function styleRows(cat, n) {
  const set = SETTINGS[cat] ?? {};
  if (set.noLines) return [];
  if (set.styleGroups) {
    const taken = new Set();
    return set.styleGroups.map(({ label, lines }) => {
      const idx = lines === 'all' ? [...Array(n).keys()]
        : lines === 'rest' ? [...Array(n).keys()].filter((k) => !taken.has(k))
          : lines.filter((k) => k < n);
      idx.forEach((k) => taken.add(k));
      return { label, idx };
    }).filter((r) => r.idx.length);
  }
  const names = set.lines ?? [];
  return Array.from({ length: n }, (_, k) => ({
    label: set.lineLabels?.[k] ?? (n > 1 ? `Линия «${names[k] ?? k + 1}»` : 'Линия'),
    idx: [k],
  }));
}

// для расчётов отдельной панели (src/pane-indicators.js)
export {
  NaNs, price, maOf, smma, wma, atr, highest, lowest, rollStd, shift, linreg,
  PERIOD, NUM, SELECT, BOOL, PRICE, MA_TYPE,
};
