/**
 * SubChart — секция индикатора отдельной панели под графиком цены (Figma
 * «External Indicator», 5927:30190; Indicator.External.MACD, 5942:112190).
 *
 * Рисуется на той же канве, что и график (src/chart.js): Chart раскладывает
 * секции между областью цен и таймлайном и отдаёт им свою ось времени —
 * пан, щипок и вертикаль перекрестия общие сами собой. У секции своё:
 * шкала значений (авто по видимым свечам или ручная — потянули её шкалу,
 * как у основного графика), сетка по значениям, легенда, бейдж выделенного.
 *
 * Метрики (Chart.Mobile 416 = Chart 264 + SubChart 120 + Timeline 32):
 *   высота 120 по умолчанию: сверху 24 под легенду, график 96;
 *   рамка сверху 1 — border/base/tertiary (это и есть разделитель);
 *   сетка — data/gridline/primary-low, шаг по значению ~40 (33 / 73 / 113);
 *   шкала справа — та же .Chart.PriceBar 50, Caption 9 text/base/secondary;
 *   легенда — Legend.OHLC.Mobile в 16 / 8, Caption 11/Medium.
 * Разделитель тянется: зона касания 13 = 6 + линия + 6 (divider chart,
 * 5987:118598), под пальцем полосы 6 над и под линией — opacity/base/12,
 * линия — border/base/select (состояние «Touch line», 5987:117246).
 */

import { fmtPrice, fmtVolume } from './series.js';
import { lineStyles, fillStyles, C, DASHES, IND_LINE_W, IND_HIT, readableOn, M } from './chart.js';
import { SETTINGS } from './indicators.js';

export const SUB = {
  h: 120,          // Indicator.External.MACD
  padTop: 24,      // над графиком — легенда
  padBottom: 0,
  min: 64,         // ниже легенда и пара делений сетки уже не помещаются
  mainMin: 120,    // график цены не сжимается сильнее
  hit: 6.5,        // divider chart 13: 6 + линия 1 + 6
  band: 6,         // полосы подсветки под пальцем
  gridTarget: 40,  // шаг сетки по значению, px (33 → 73 → 113)
  legendX: 16,
  legendY: 8,
  rowH: 16,
};

const NICE = [1, 2, 2.5, 5, 10];
function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (NICE.find((x) => m <= x) ?? 10) * p;
}
/** Знаков после запятой для шага сетки: не меньше двух, мелкий шаг — больше. */
const digitsFor = (step) => Math.max(2, Math.min(6, Math.ceil(-Math.log10(step) - 1e-9)));
/** Крупное (объём, OBV, A/D): «1,2M», «−640K» — в шкалу 50 иначе не влезает. */
const compact = (v) => (v < 0 ? '−' : '') + fmtVolume(Math.abs(v));

/*
 * Результат расчёта у индикатора отдельной панели (OVERLAYS с pane: true):
 *   main  — основная линия (стиль 0) или null — только гистограмма;
 *   lines — остальные [{ v, style: 'line', level, off }] — стили 1, 2…;
 *           level — уровень (ноль, границы, середина): горизонталь на всю
 *           ширину; off — не рисуется, но по нему считается заливка;
 *   hist  — столбцы от нуля, up — их «рост» (1 / 0; нет — по знаку);
 *   bands — заливки [{ a, b, fill, sign }]: между линиями стилей a и b,
 *           fill — номер заливки, sign 1 — где a выше b, −1 — ниже, 0 — вся
 *           полоса (перекупленность — линия над верхней границей);
 *   range — шкала движка [lo, hi] вместо авто (RSI 0…100);
 *   compact — значения крупные: подписи «1,2M».
 * Гистограмма красится заливкой SETTINGS.histFill (по умолчанию 0): пара
 * (color / color2) или две подряд — «Рост» и «Падение».
 */

export class SubChart {
  constructor(d) {
    this.d = d;
    this.h = SUB.h;        // заданная высота (тянут разделитель)
    this.hh = SUB.h;       // фактическая — если места мало, Chart ужимает
    this.top = 0;
    this.lo = -1;
    this.hi = 1;
    this.scaleReady = false;
    this.manualScale = false;
  }

  get plotTop() { return this.top + SUB.padTop; }
  get plotBottom() { return this.top + this.hh - SUB.padBottom; }
  get bottom() { return this.top + this.hh; }
  contains(y) { return y >= this.top && y < this.bottom; }

  yOf(v) {
    const span = this.hi - this.lo || 1;
    return this.plotTop + ((this.hi - v) / span) * (this.plotBottom - this.plotTop);
  }
  valueAt(y) {
    const span = this.hi - this.lo || 1;
    return this.hi - ((y - this.plotTop) / (this.plotBottom - this.plotTop)) * span;
  }

  /* ── Шкала ───────────────────────────────────────────────── */

  /** Ряды по номерам стилей: 0 — основная (может не быть), дальше lines. */
  series() {
    const r = this.d.res;
    return r ? [r.main, ...r.lines.map((l) => l.v)] : [];
  }

  /** Экстремумы рядов на полностью видимых свечах вместе с уровнями;
      у гистограммы в кадре всегда ноль — столбцы растут от него. */
  _extent(c) {
    const r = this.d.res;
    if (!r) return null;
    const { from, to } = c.scaleRange();
    let lo = Infinity;
    let hi = -Infinity;
    const take = (v, a, b) => {
      for (let i = a; i <= b; i++) {
        const x = v[i];
        if (Number.isNaN(x)) continue;
        if (x < lo) lo = x;
        if (x > hi) hi = x;
      }
    };
    if (r.range) [lo, hi] = r.range;   // шкала движка: RSI 0…100, %R −100…0
    else {
      if (r.hist) { take(r.hist, from, to); lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
      if (r.main) take(r.main, from, to);
      for (const l of r.lines) {
        const n = l.v.length;
        if (l.off) continue;
        if (l.level) take(l.v, n - 1, n - 1);
        else take(l.v, from, to);
      }
    }
    if (!Number.isFinite(lo)) return null;
    if (hi - lo < 1e-9) { const pad = Math.abs(hi) * 0.01 || 1; lo -= pad; hi += pad; }
    // линиям — поле 6 % сверху и снизу: граница RSI (30) на самом краю
    // секции сливалась с рамкой. Столбцы, как в макете MACD, — до края
    if (!r.hist) { const pad = (hi - lo) * 0.06; lo -= pad; hi += pad; }
    return { lo, hi };
  }

  /** Автомасштаб со сглаживанием, как у графика цены; true — ещё едет. */
  updateScale(c, dt) {
    if (this.manualScale && this.scaleReady) return false;
    const e = this._extent(c);
    if (!e) return false;
    if (!this.scaleReady) {
      this.lo = e.lo;
      this.hi = e.hi;
      this.scaleReady = true;
      return false;
    }
    const k = 1 - Math.exp(-dt / 70);
    const nlo = this.lo + (e.lo - this.lo) * k;
    const nhi = this.hi + (e.hi - this.hi) * k;
    const eps = (e.hi - e.lo) * 1e-4;
    const done = Math.abs(nlo - e.lo) < eps && Math.abs(nhi - e.hi) < eps;
    this.lo = done ? e.lo : nlo;
    this.hi = done ? e.hi : nhi;
    return !done;
  }

  /** Ручной масштаб от снимка base {lo, hi}: середина на месте. */
  scaleBy(factor, base) {
    const mid = (base.lo + base.hi) / 2;
    const half = ((base.hi - base.lo) / 2) * factor;
    this.lo = mid - half;
    this.hi = mid + half;
    this.manualScale = true;
  }

  /** Сдвиг диапазона вслед за пальцем (в ручном масштабе). */
  panBy(dy) {
    const shift = (dy / (this.plotBottom - this.plotTop)) * (this.hi - this.lo);
    this.lo += shift;
    this.hi += shift;
  }

  ticks() {
    // у осцилляторов со шкалой движка (RSI 0…100) деления — их уровни:
    // 70 / 50 / 30 говорят больше, чем 0 / 50 / 100
    const r = this.d.res;
    if (r?.range) {
      const vals = [...new Set(r.lines.filter((l) => l.level && !l.off).map((l) => l.v[l.v.length - 1]))];
      if (vals.length) {
        const step = Math.min(...vals.map((v, i) => Math.abs(v - (vals[i + 1] ?? r.range[0]))).filter((d) => d > 0), r.range[1] - r.range[0]);
        const digits = digitsFor(step);
        return vals.sort((a, b) => b - a).map((v) => ({ v, y: this.yOf(v), digits }));
      }
    }
    const usable = this.plotBottom - this.plotTop;
    const span = this.hi - this.lo || 1;
    const step = niceStep((SUB.gridTarget / usable) * span);
    const digits = digitsFor(step);
    const out = [];
    for (let v = Math.ceil(this.lo / step) * step; v <= this.hi + step * 1e-6; v += step) {
      out.push({ v: Math.abs(v) < step * 1e-6 ? 0 : v, y: this.yOf(v), digits });
    }
    return out;
  }

  /** Знаков в значениях легенды и бейджей — по шагу сетки. */
  get digits() {
    return this.ticks()[0]?.digits ?? 2;
  }

  /** Значение для шкалы, легенды и бейджей. */
  fmt(v, digits = this.digits) {
    return this.d.res?.compact ? compact(v) : fmtPrice(v, digits);
  }

  /** Номер стиля линии, к которой привязаны бейдж и маркеры выделения:
      основная, а без неё — первая не уровень. null — только гистограмма. */
  get keyLine() {
    const r = this.d.res;
    if (!r) return null;
    if (r.main) return 0;
    const k = r.lines.findIndex((l) => !l.level);
    return k < 0 ? null : k + 1;
  }

  /* ── Попадание ───────────────────────────────────────────── */

  /** Индикатор под точкой: любая его линия (кроме уровней) или столбец. */
  hitAt(c, x, y) {
    const d = this.d;
    const r = d.res;
    if (d.hidden || !r || x > c.plotW || !this.contains(y)) return false;
    const fi = c.indexAt(x);
    const lines = this.series();
    for (let k = 0; k < lines.length; k++) {
      if (!lines[k] || r.lines[k - 1]?.level) continue;
      const v = c._seriesValueAt(lines[k], fi, 'line');
      if (!Number.isNaN(v) && Math.abs(this.yOf(v) - y) <= IND_HIT) return true;
    }
    const i = Math.round(fi);
    const hv = r.hist?.[i];
    if (hv == null || Number.isNaN(hv)) return false;
    const y0 = this.yOf(0);
    const y1 = this.yOf(hv);
    return y >= Math.min(y0, y1) - 2 && y <= Math.max(y0, y1) + 2;
  }

  /* ── Отрисовка ───────────────────────────────────────────── */

  draw(c) {
    const ctx = c.ctx;
    const d = this.d;
    const top = this.top;
    const H = this.hh;
    const W = c.plotW;
    const ticks = this.ticks();

    ctx.fillStyle = C.bgTertiary;
    ctx.fillRect(0, top, c.w, H);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, W, H);
    ctx.clip();

    // сетка: горизонтали по делениям шкалы, вертикали — общие с графиком
    ctx.lineWidth = M.hair;
    ctx.setLineDash([]);
    ctx.strokeStyle = C.gridLo;
    ctx.beginPath();
    for (const t of ticks) {
      const y = c._snap(t.y, M.hair);
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.stroke();
    if (c.look.grid) c._vGrid(top, top + H);

    if (d.res) this._drawSeries(c);

    if (c.aim && c.aimPane === this) c._dashed(4, c.aim.y, W, c.aim.y, C.aimLine, [3, 3]);
    ctx.restore();

    // шкала значений
    ctx.fillStyle = C.bgTertiary;
    ctx.fillRect(W, top, M.priceBarW, H);
    c._font(400, 9, 0.054);
    ctx.fillStyle = C.textSecondary;
    ctx.textBaseline = 'alphabetic';
    for (const t of ticks) {
      if (t.y < top + 8 || t.y > top + H - 7) continue;
      c._tnum(this.fmt(t.v, t.digits), W + M.priceBarW / 2, c._mid(t.y, 9), 'center');
    }

    // рамка сверху — разделитель с секцией выше
    ctx.fillStyle = C.paneBorder;
    ctx.fillRect(0, top, c.w, 1);

    this._drawLegend(c);
    if (d.res && c.selectedIndicatorId === d.id) this._drawBadge(c);
  }

  /** Цвета столбцов [рост, падение] — из заливки SETTINGS.histFill. */
  _histFills() {
    const fs = fillStyles(this.d);
    const k = SETTINGS[this.d.cat]?.histFill ?? 0;
    const f = fs[k];
    if (!f) return null;
    if (f.color2 != null) return [f, { ...f, color: f.color2 }];
    return [f, fs[k + 1] ?? f];
  }

  /** Столбец i растущий: по признаку up расчёта, иначе по знаку. */
  _histUp(i) {
    const r = this.d.res;
    return r.up ? !!r.up[i] : r.hist[i] >= 0;
  }

  _drawSeries(c) {
    const ctx = c.ctx;
    const d = this.d;
    const r = d.res;
    const { from, to } = c.visibleRange();
    const alpha = d.opacity ?? 1;
    const styles = lineStyles(d);
    const lines = this.series();
    const yFn = (v) => this.yOf(v);

    // заливки зон: перекупленность / перепроданность, каналы над и под нулём
    if (r.bands) {
      const fs = fillStyles(d);
      for (const b of r.bands) {
        const st = fs[b.fill];
        const va = lines[b.a];
        const vb = lines[b.b];
        if (!st || !va || !vb) continue;
        ctx.globalAlpha = alpha * st.opacity;
        ctx.fillStyle = st.color;
        c._indFill(va, vb, from, to, b.sign, yFn);
      }
    }

    // столбцы: от нуля, шириной тела свечи; цвет — рост / падение
    const hf = r.hist && this._histFills();
    if (hf) {
      const bodyW = Math.max(1, c.pitch * M.bodyRatio);
      const y0 = this.yOf(0);
      for (const [st, up] of [[hf[0], true], [hf[1], false]]) {
        ctx.globalAlpha = alpha * st.opacity;
        ctx.fillStyle = st.color;
        for (let i = from; i <= to; i++) {
          const v = r.hist[i];
          if (Number.isNaN(v) || this._histUp(i) !== up) continue;
          const y = this.yOf(v);
          const x = c.xOf(i) - bodyW / 2;
          ctx.fillRect(x, Math.min(y0, y), bodyW, Math.max(Math.abs(y - y0), 1 / c.dpr));
        }
      }
    }

    // линии со стилями из настроек; уровни — на всю ширину, а не под свечами
    ctx.lineJoin = 'round';
    const noLines = SETTINGS[d.cat]?.noLines;
    lines.forEach((v, k) => {
      const st = styles[k];
      if (!st || !v || noLines || r.lines[k - 1]?.off) return;
      ctx.globalAlpha = alpha * st.opacity;
      ctx.strokeStyle = st.color;
      ctx.lineWidth = IND_LINE_W * st.width;
      const dash = DASHES[st.type] ?? [];
      ctx.lineCap = dash.length ? 'butt' : 'round';
      ctx.setLineDash(dash.map((x) => x * st.width));
      if (r.lines[k - 1]?.level) {
        const y = c._snap(this.yOf(v[v.length - 1]), ctx.lineWidth);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(c.plotW, y);
        ctx.stroke();
      } else c._indPath(v, 'line', from, to, yFn);
    });
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    ctx.lineCap = 'round';

    // выделенный: маркеры на основной линии — тот же шаг, что на графике
    if (c.selectedIndicatorId === d.id && this.keyLine != null) {
      const step = Math.max(1, Math.round(M.selDotStep / c.pitch));
      const end = c._legendIndex();
      for (let i = from - (from % step); i <= to; i += step) {
        if (i < from || i > end - step / 2) continue;
        this._dot(c, i);
      }
      this._dot(c, end);
    }
  }

  _dot(c, i) {
    const k = this.keyLine;
    const v = this.series()[k]?.[i];
    if (v == null || Number.isNaN(v)) return;
    const ctx = c.ctx;
    ctx.beginPath();
    ctx.arc(c.xOf(i), this.yOf(v), 3, 0, Math.PI * 2);
    ctx.fillStyle = C.bgTertiary;
    ctx.fill();
    ctx.strokeStyle = lineStyles(this.d)[k].color;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  /** Значения легенды на свече idx: столбец (цветом роста / падения),
      основная и остальные линии, кроме уровней, — цветами своих линий. */
  _legendValues(idx) {
    const r = this.d.res;
    if (!r) return [];
    const styles = lineStyles(this.d);
    const out = [];
    const hf = r.hist && this._histFills();
    if (hf) out.push({ v: r.hist[idx], color: hf[this._histUp(idx) ? 0 : 1].color });
    if (!SETTINGS[this.d.cat]?.noLines) {
      this.series().forEach((v, k) => {
        if (v && !r.lines[k - 1]?.level) out.push({ v: v[idx], color: styles[k]?.color ?? this.d.color });
      });
    }
    // со знаком — у осцилляторов вокруг нуля («+0,97», «−0,42»), у RSI и
    // прочих неотрицательных знак лишний
    const signed = this.lo < 0 || !!r.hist || r.lines.some((l) => l.level && l.v[l.v.length - 1] === 0);
    return out.filter((e) => e.v != null && !Number.isNaN(e.v)).map((e) => ({
      ...e, text: (signed && e.v > 0 ? '+' : '') + this.fmt(e.v),
    }));
  }

  /**
   * Легенда (Legend.OHLC.Mobile в секции): «MACD Histo: +0,97 +1,04» —
   * имя цвета текста, значения цветами столбца и линии, всё через 4.
   * Выделенный: в Б фон bg/inverse, имя text/inverse, значения — под
   * контраст (как разноцветный тег на графике), в А — рамка 0.5.
   */
  _drawLegend(c) {
    const ctx = c.ctx;
    const d = this.d;
    const idx = c._legendIndex();
    const b = c.variant === 'b';
    const x = SUB.legendX;
    const y = this.top + SUB.legendY;
    const rowH = SUB.rowH;
    const name = c.indicatorName(d);
    const values = this._legendValues(idx);

    c._font(500, 11, -0.055);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const nameW = c._tnumWidth(`${name}:`);
    const valuesW = values.reduce((s, e) => s + 4 + c._tnumWidth(e.text), 0);
    const w = nameW + valuesW + 4;
    const selected = c.legendAllSelected || c.selectedIndicatorId === d.id;
    const inv = selected && b;

    if (inv) {
      ctx.fillStyle = C.legendSelBg;
      c._roundRect(x, y, w, rowH, 3);
      ctx.fill();
    } else if (selected) {
      ctx.fillStyle = C.legendBg;
      ctx.fillRect(x, y, w, rowH);
      ctx.save();
      ctx.strokeStyle = d.color;
      ctx.lineWidth = M.hair;
      c._roundRect(x + M.hair / 2, y + M.hair / 2, w - M.hair, rowH - M.hair, 3);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.fillStyle = C.legendBg;
      c._roundRect(x, y, w, rowH, 3);
      ctx.fill();
    }

    const cy = c._baseline(y, rowH, 11);
    ctx.fillStyle = inv ? C.legendSelText : C.textBase;
    c._tnum(`${name}:`, x + 2, cy, 'left');
    let vx = x + 2 + nameW;
    for (const e of values) {
      vx += 4;
      ctx.fillStyle = inv ? readableOn(e.color, C.legendSelBg) : e.color;
      c._tnum(e.text, vx, cy, 'left');
      vx += c._tnumWidth(e.text);
    }
    c.paneLegendHits.push({ id: d.id, x, y, w, h: rowH });
  }

  /** Бейдж сигнальной линии на шкале у выделенного — как Line.Price
      выделенного индикатора на графике (макет «Select», 5966:114550). */
  _drawBadge(c) {
    const k = this.keyLine;
    if (k == null) return;
    const i = c._legendIndex();
    const v = this.series()[k][i];
    if (v == null || Number.isNaN(v)) return;
    const ctx = c.ctx;
    const color = lineStyles(this.d)[k].color;
    const y0 = this.yOf(v);
    const y = Math.max(this.top + 11, Math.min(this.bottom - 11, y0));
    const left = c.w - 2 - c.badgeW;
    if (y0 >= this.top && y0 <= this.bottom) c._dashed(c.xOf(i) + 4, y0, left, y0, color, [1, 2]);
    c._roundRect(left, y - c.badgeH / 2, c.badgeW, c.badgeH, 6);
    ctx.fillStyle = color;
    ctx.fill();
    c._roundRect(left + 1, y - c.badgeH / 2 + 1, c.badgeW - 2, c.badgeH - 2, 5);
    ctx.fillStyle = C.bgTertiary;
    ctx.fill();
    c._font(400, 9, 0.054);
    ctx.fillStyle = C.textBase;
    ctx.textBaseline = 'alphabetic';
    c._tnum(this.fmt(v), left + c.badgeW / 2, c._mid(y, 9), 'center');
  }

  /** Метка значения под горизонталью перекрестия: белый бейдж у шкалы, как
      цена на графике, — без процентов и без баббла. */
  drawAimLabel(c) {
    const ctx = c.ctx;
    const { y } = c.aim;
    c._font(400, 9, 0.054);
    const text = this.fmt(this.valueAt(y));
    const bw = c._tnumWidth(text) + 12;
    const bh = 20;
    const bx = c.w - 2 - bw;
    const by = Math.max(this.top + 1, Math.min(this.bottom - bh - 1, y - bh / 2));
    c._roundRect(bx, by, bw, bh, 4);
    ctx.fillStyle = C.bgInverse;
    ctx.fill();
    ctx.fillStyle = C.textInverse;
    ctx.textBaseline = 'alphabetic';
    c._tnum(text, bx + bw / 2, c._mid(by + bh / 2, 9), 'center');
  }

  /** Подсветка разделителя под пальцем: полосы 6 над и под линией, сама
   *  линия — border/base/select (Touch line). */
  drawPressed(c) {
    const ctx = c.ctx;
    ctx.fillStyle = C.dividerPress;
    ctx.fillRect(0, this.top - SUB.band, c.w, SUB.band);
    ctx.fillRect(0, this.top + 1, c.w, SUB.band);
    ctx.fillStyle = C.dividerPressLine;
    ctx.fillRect(0, this.top, c.w, 1);
  }
}
