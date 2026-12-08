/**
 * Slider-Input (Figma «Slider-Input v3», 3705:47378) — полоса со значением:
 * заливка до значения с ручкой на конце, подпись слева, значение справа.
 * Тот же слайдер, что прозрачность в палитре, плюс ввод с клавиатуры.
 *
 * - Тап по значению справа — ввод с клавиатуры (состояние Activated); у
 *   слайдеров с вводом значение на подложке. Тап по остальной полосе ставит
 *   ручку в точку касания — и у слайдеров без ввода (прозрачность, толщина).
 * - Повели пальцем — полоса остаётся на месте в форме, в состоянии Pressed
 *   (3167:114411); значение — по положению пальца на полосе.
 * - В точном режиме (Figma «Slider - Drag» → Fine-tuning, 3686:80668)
 *   полоса отрывается от формы, встаёт во всю ширину экрана с отступами
 *   FINE_INSET (какой бы узкой ни была в форме) и идёт по Y за пальцем один
 *   к одному, значение — плашкой над ней, а всё вокруг пропадает
 *   (onScrub) — видно, как меняется линия на графике.
 * - Держат палец на месте с касания дольше PRESS_DELAY — полоса плавно
 *   сжимается до самого режима точности, как карточка шаблона под пальцем
 *   (обычный тап короче — не сжимается); повели — разжимается и до
 *   следующего касания больше не сжимается (палец вёл и остановился —
 *   сжатие лишнее, проверено на телефоне). Вошли в режим точности — сразу
 *   разжимается и одним движением растёт во всю ширину (--fine-in в
 *   styles.css), всё вокруг пропадает сразу; отпустили — сразу на месте.
 * - Задержали палец на месте — режим точности (Fine-tuning): ручка и
 *   заливка по-прежнему идут за пальцем, но значение меняется на шаг за
 *   FINE_PX (или своего finePx) пальца от точки входа, а не по доле ширины. На полосе линейка
 *   значений — насечка примерно через 50 px, масштаб вдвое крупнее хода
 *   (вдвое крупнее хода пальца): под ручкой всегда текущее значение, и
 *   линейка едет навстречу пальцу с его скоростью — как в примере из Play.
 *   Палец в крайних 5 % полосы — значение идёт само с постоянной скоростью
 *   (слева вниз, справа вверх), линейка прокручивается под ручкой; без
 *   ускорения к краю — оно не понравилось. Держится до отпускания, потом
 *   заливка доезжает до места, где ей быть по значению.
 *
 * В прокручиваемой шторке вертикальный жест не забираем: палец на пороге
 * ушёл больше вверх-вниз, чем вбок, — касание отдаём прокрутке и шторке
 * (lockY). В режиме точности направление уже не важно.
 *
 * Во время скраба полоса встаёт position: fixed на своё место — иначе её
 * обрезала бы прокрутка содержимого, — а на её месте остаётся заглушка той
 * же высоты.
 *
 * Ячейка (cell — вариант Б, Figma Indicator.Settings, 4775:167284): строка
 * списка 48 — подпись слева, справа степперы − / + и поле ввода между ними
 * (ширина 48 или по содержимому — fit). Протяжка — относительная, как у
 * free: значение идёт от того места, где палец начал, — CELL_PX пальца на
 * шаг (или свой pxStep), подходит и для больших, и для бесконечных диапазонов. Пока палец на ячейке, степперы
 * уступают место шкале — насечки едут за пальцем. Удержание — тот же режим
 * точности, полоса 48. Слева может стоять своя кнопка (icon — режим цены
 * алерта).
 *
 * Поле без диапазона (free — цена алерта, Figma «Price States», 4346:44624):
 * заливки и ручки нет, края полосы ничего не значат. Протяжка меняет
 * значение от того, где палец начал, — span за всю ширину полосы; тап
 * мимо значения ничего не ставит. Режим точности — как у всех: линейка,
 * ручка под пальцем и плашка со значением.
 */

import { tick } from './haptics.js';
import { ICONS } from './icons.js';

const SLOP = 6;            // px — сдвиг, после которого касание уже не тап
// Удержание дольше тапа: через PRESS_DELAY полоса сжимается (is-held) за
// PRESS_DUR — длительность в styles.css, .sinput.is-held — и ровно тогда
// режим точности: без паузы перед разжатием.
const PRESS_DELAY = 150;
const PRESS_DUR = 350;
const HOLD_MS = PRESS_DELAY + PRESS_DUR;   // удержание на месте — режим точности (как долгое нажатие в iOS)
const HOLD_SLOP = 3;       // px — дрожание пальца, которое удержанию не мешает
// Шаг протяжки — по пальцу, как подобрали на телефоне 12.11.2026: в ячейке
// 6 pt на шаг, в режиме точности вдвое медленнее — 12 pt
const CELL_PX = 6;         // px пальца на один шаг при протяжке ячейки
const FINE_PX = 12;        // px пальца на один шаг в режиме точности (по умолчанию)
// линейка вдвое крупнее хода пальца — тогда она едет навстречу пальцу с его
// скоростью; насечки — через столько шагов, чтобы шли примерно каждые 50 px
// (при FINE_PX 12 — 24 px на шаг, насечка через 2 шага, 48 px). Считается на
// экземпляр: у цены алерта свой ход (finePx)
const rulerOf = (finePx) => {
  const px = finePx * 2;
  return { px, every: Math.max(1, Math.round(50 / px)) };
};
const TICK_START = 10;     // px — шаг насечек в начале разжатия: расходятся от пальца к 50
// полоса возвращается на место после скраба — за --fine-dur (styles.css)
const cssMs = (name, fallback) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || fallback;
const fineDur = () => cssMs('--fine-dur', 400);
// разжатие и рост во всю ширину при входе в режим точности (styles.css)
const fineIn = () => cssMs('--fine-in', 150);
const EDGE_ZONE = 0.05;    // крайние 5 % полосы — значение идёт само
// шагов в секунду при FINE_PX, постоянно (подбираем на телефоне); при другом
// ходе точного режима — та же скорость в px пальца (EDGE_RATE · FINE_PX px/с)
const EDGE_RATE = 10;
const KNOB_INSET = 9.5;    // центр ручки от конца заливки: p 8 + половина ручки 3
const FINE_INSET = 20;     // точный режим — во всю ширину экрана, по 20 с боков (3686:80668)
const VALUE_HIT = 8;       // px слева от значения, которые ещё открывают ввод — подложка мелкая
const BADGE_GAP = 20;      // плашка над полосой (styles.css, .sinput__badge bottom)
const BADGE_GAP_CELL = 24; // у ячейки Б — плашка выше (Slider (longpress): центр в 70 над полосой 48)
// удержание степпера ячейки — как у степперов параметров (src/adv-form.js)
const REPEAT = { delay: 400, slow: 120, fast: 40, ramp: 2000 };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// знак валюты отбивается от числа тонким пробелом (U+2009) — правило всего
// интерфейса; проценты — слитно; прочие единицы — обычным
const unitGap = (unit) => (/^[₽$€£¥]$/.test(unit) ? '\u2009' : unit === '%' ? '' : ' ');
const decimals = (step) => (String(step).split('.')[1] ?? '').length;

export class SliderInput {
  /**
   * label, min, max, step, value; smax — верх полосы, если он ниже max:
   * полоса и скраб ходят до smax, а с клавиатуры и в точном режиме можно
   * до max (значение выше smax — заливка во всю полосу);
   * input — можно ли вводить с клавиатуры;
   * format(v) — текст значения; onChange(v) — на каждое изменение;
   * onScrub(on, slider) — начало и конец скраба (спрятать всё вокруг);
   * onEdit(on) — начало и конец ввода; lockY — отдавать вертикаль прокрутке.
   */
  /*
   * free — без диапазона: протяжка сдвигает значение на span за ширину
   * полосы; unit — единица после значения («₽», «%»); prefix — элемент
   * перед значением (кнопка режима у цены алерта), касание его — не слайдер;
   * inputMode — клавиатура ввода, если нужна не та, что по шагу и минимуму;
   * signed — значение со знаком (смещение цены алерта): клавиатура цифровая,
   * знак «+» / «−» стоит в поле перед числом, тап по полю его переключает;
   * tone(v) — 'pos' / 'neg' / '' — цвет значения по знаку (у смещения цены
   * алерта: плюс зелёный, минус красный), пока вводят — по набранному.
   * pxStep — протяжка по дистанции: px пальца на шаг (у ячейки по умолчанию
   * CELL_PX); finePx — px пальца на шаг в режиме точности (FINE_PX).
   * valuePerPx() — значение на px пальца вместо pxStep (цена алерта: по
   * масштабу графика), точный режим — fineRatio от него. accel — ускорение
   * от скорости пальца ({ slowMinPx, slowMaxPx, vSlow, vFast }, _accelerate)
   * и пределы точного режима (fineMinPx, fineMaxPx — px пальца на шаг).
   * fine: false — без режима точности (удержание не сжимает полосу): у
   * целых счётчиков вроде сделок алерта шаг 1 и так точный.
   */
  constructor({ label, min, max, smax = max, step = 1, value, input = true, format, onChange, onScrub, onEdit, lockY = true,
    free = false, span = 0, unit = '', prefix = null, inputMode = null, signed = false, cell = false, icon = null, fit = false, tone = null, note = null,
    pxStep = 0, finePx = FINE_PX, valuePerPx = null, fineRatio = 0.25, accel = null, fine = true }) {
    // note(v) — подпись после значения тоном тише, как единица: «70 (64%)»
    Object.assign(this, { label, min, max, smax: Math.min(smax, max), step, input, onChange, onScrub, onEdit, lockY, free, span, unit, prefix, cell, tone, signed, note });
    this.dec = decimals(step);
    this.format = format ?? ((v) => v.toFixed(this.dec).replace('.', ','));
    this.value = this._round(value);
    this.drag = null;
    // протяжка от точки касания: без диапазона и у ячейки
    this.rel = free || cell;
    // протяжка по дистанции пальца: pxStep px на шаг (цена алерта — свой),
    // у ячейки по умолчанию CELL_PX; иначе span за ширину полосы, как у free
    this.pxStep = pxStep || (cell && !span ? CELL_PX : 0);
    this.span = span;
    this.finePx = finePx;
    this.ruler = rulerOf(finePx);
    this.baseFinePx = finePx;
    // valuePerPx() — сколько значения на px пальца (цена алерта — по масштабу
    // графика); берётся раз на касание, точный режим — fineRatio от него
    this.valuePerPx = valuePerPx;
    this.fineRatio = fineRatio;
    this.accel = accel;
    this.fineOn = fine;
    this.badgeGap = cell ? BADGE_GAP_CELL : BADGE_GAP;

    const el = document.createElement('div');
    el.className = `sinput${input ? ' has-input' : ''}${free ? ' is-free' : ''}${cell ? ' is-cell' : ''}${fit ? ' is-fit' : ''}`;
    el.tabIndex = 0;
    el.setAttribute('role', 'slider');
    el.setAttribute('aria-label', label);
    el.setAttribute('aria-valuemin', String(min));
    el.setAttribute('aria-valuemax', String(max));
    const track = '<span class="sinput__track"><span class="sinput__fill"><span class="sinput__handle"></span></span></span>';
    const badge = '<span class="sinput__badge tnum" aria-hidden="true"></span>';
    if (cell) {
      // степпер и шкала делят место: при касании степпер гаснет, шкала проявляется
      const side = (dir, verb, ic) => `<span class="sinput__side${dir > 0 ? ' is-right' : ''}">`
        + `<button class="sinput__step" type="button" data-dir="${dir}" aria-label="${verb}" tabindex="-1">${ICONS[ic]}</button>`
        + '<span class="sinput__ticks" aria-hidden="true"></span></span>';
      el.innerHTML = `${track}<span class="sinput__label"></span><span class="sinput__ctl">`
        + side(-1, 'Уменьшить', 'minus-large')
        + '<span class="sinput__field"><span class="sinput__value tnum"></span></span>'
        + side(1, 'Увеличить', 'plus-large')
        + `</span>${badge}`;
    } else {
      el.innerHTML = `${track}<span class="sinput__label"></span><span class="sinput__value tnum"></span>${badge}`;
    }
    el.querySelector('.sinput__label').textContent = label;
    if (cell && icon) {
      icon.classList.add('sinput__icon');
      el.insertBefore(icon, el.querySelector('.sinput__label'));
      this.prefix = icon;
    } else if (prefix) el.insertBefore(prefix, el.querySelector('.sinput__value'));
    this.el = el;
    this.valueEl = el.querySelector('.sinput__value');
    this.fieldEl = el.querySelector('.sinput__field');
    this.badgeEl = el.querySelector('.sinput__badge');
    if (input) {
      const inp = document.createElement('input');
      inp.className = 'sinput__input tnum';
      inp.type = 'text';
      // со знаком — цифровая: минус на ней не найти, его ставит тап по полю
      inp.inputMode = signed ? 'decimal' : inputMode ?? (this.dec || min < 0 ? 'decimal' : 'numeric');
      inp.enterKeyHint = 'done';
      inp.autocomplete = 'off';
      inp.spellcheck = false;
      inp.tabIndex = -1;
      inp.setAttribute('aria-label', label);
      (this.fieldEl ?? el).appendChild(inp);
      this.inputEl = inp;
      // Enter и Escape завершают ввод сами: blur приходит не всегда (окно без
      // фокуса), а клавиатуру убирает уже он
      inp.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        this._cancelEdit = e.key === 'Escape';
        this._endEdit();
        inp.blur();
      });
      inp.addEventListener('blur', () => this._endEdit());
      // со знаком: знак всегда первым символом — набранные или вставленные
      // «+», «-», «−» убираем, свой ставим (курсор — на том же месте от конца)
      if (signed) inp.addEventListener('input', () => {
        const tail = inp.value.length - (inp.selectionEnd ?? inp.value.length);
        const body = inp.value.replace(/^[+−]/, '');   // без своего знака впереди
        if (/[-−]/.test(body)) this.neg = !this.neg;   // минус с аппаратной клавиатуры — тоже смена знака
        inp.value = this._sign() + body.replace(/[+\-−]/g, '');
        const at = Math.max(1, inp.value.length - tail);
        inp.setSelectionRange(at, at);
      });
      // цвет по знаку — сразу по набранному, не дожидаясь конца ввода
      if (tone) inp.addEventListener('input', () => this._toneTyped());
    }
    this._render();

    el.addEventListener('pointerdown', this._down);
    el.addEventListener('pointermove', this._move);
    el.addEventListener('pointerup', this._up);
    el.addEventListener('pointercancel', this._cancel);
    el.addEventListener('lostpointercapture', this._cancel);
    // начатый скраб и режим точности прокрутке не отдаём (iOS решает про
    // прокрутку по touchmove, touch-action на это уже не влияет)
    el.addEventListener('touchmove', (e) => { if (this.drag?.moved || this.drag?.fine) e.preventDefault(); }, { passive: false });
    el.addEventListener('click', () => {
      if (!this._tapEdit) return;
      this._tapEdit = false;
      this.startEdit();   // фокус — из click: iOS поднимает клавиатуру только из жеста
    });
    el.addEventListener('keydown', (e) => {
      if (e.target !== el || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      this._set(this.value + (e.key === 'ArrowRight' ? this.step : -this.step));
    });
    if (cell) this._bindSteps();
    // Со знаком: тап по полю во время ввода меняет знак — целиком по полю
    // попадать удобнее, чем в сам знак. Курсор при этом не переставляется,
    // клавиатура остаётся (preventDefault у касания и мыши).
    if (signed && this.inputEl) {
      const area = this.fieldEl ?? this.inputEl;
      area.addEventListener('pointerdown', (e) => {
        if (!this.el.classList.contains('is-editing')) return;
        e.preventDefault();
        e.stopPropagation();
        tick();
        this._flipSign();
      });
      for (const t of ['mousedown', 'touchend']) {
        area.addEventListener(t, (e) => { if (this.el.classList.contains('is-editing')) e.preventDefault(); }, { passive: false });
      }
    }
  }

  /* Степперы ячейки: шаг на касании, удержание — автоповтор с разгоном */
  _bindSteps() {
    const stop = () => { clearTimeout(this.repeatTimer); this.repeatTimer = 0; };
    for (const b of this.el.querySelectorAll('.sinput__step')) {
      b.addEventListener('pointerdown', (e) => {
        if (e.button != null && e.button !== 0) return;
        e.preventDefault();   // без выделения и выноски iOS при удержании
        e.stopPropagation();
        const dir = +b.dataset.dir;
        stop();
        if (this.nudge(dir)) tick();
        const t0 = performance.now();
        const next = () => {
          if (!this.nudge(dir)) { stop(); return; }
          tick();
          const k = Math.min(1, (performance.now() - t0 - REPEAT.delay) / REPEAT.ramp);
          this.repeatTimer = setTimeout(next, REPEAT.slow + (REPEAT.fast - REPEAT.slow) * k);
        };
        this.repeatTimer = setTimeout(next, REPEAT.delay);
      });
      // клавиатура: click без касания — один шаг
      b.addEventListener('click', (e) => { if (e.detail === 0) this.nudge(+b.dataset.dir); });
      b.addEventListener('pointerleave', stop);
    }
    for (const t of ['pointerup', 'pointercancel']) window.addEventListener(t, stop, true);
    window.addEventListener('blur', stop);
  }

  /** Оборвать касание (закрыли палитру, приложение ушло в фон). */
  cancel() { if (this.drag) this._finish(); }

  /** На шаг вниз или вверх (степперы − / +); false — упёрлись в край. */
  nudge(dir) {
    // Во время ввода шаг идёт от набранного, и набранное сразу меняется на
    // результат: иначе степпер правил скрытое значение под полем, а blur
    // потом затирал его тем, что было в поле. Фокус остаётся — степпер
    // гасит pointerdown (preventDefault), клавиатура не прячется.
    if (this.el.classList.contains('is-editing')) {
      const typed = this._parse(this.inputEl.value);
      if (Number.isFinite(typed)) this._set(typed);
      const v = this.value;
      this._set(v + dir * this.step);
      this.neg = this.value < 0;
      const t = this._editText(this.value);
      this.inputEl.value = t;
      this.inputEl.setSelectionRange(t.length, t.length);
      return this.value !== v;
    }
    const v = this.value;
    this._set(v + dir * this.step);
    return this.value !== v;
  }

  /** Значение снаружи (сменился индикатор, сброс) — без onChange. */
  setValue(v) {
    this.value = this._round(v);
    this._render();
  }

  _round(v) {
    const k = Math.round((clamp(v, this.min, this.max) - this.min) / this.step);
    return +(this.min + k * this.step).toFixed(this.dec);
  }

  get p() { return this.smax > this.min ? clamp((this.value - this.min) / (this.smax - this.min), 0, 1) : 0; }

  _render() {
    const text = this.format(this.value);
    this.el.style.setProperty('--p', this.p.toFixed(4));
    this.el.classList.toggle('is-zero', this.p <= 0);
    if (this.tone) this.el.dataset.tone = this.tone(this.value) || '';
    this.valueEl.textContent = text;
    // единица — тоном тише, через пробел (Figma Right label: «346,53 ₽»);
    // знак валюты — через тонкий пробел (правило интерфейса), % — слитно
    if (this.unit) {
      const u = document.createElement('span');
      u.className = 'sinput__unit';
      u.textContent = `${unitGap(this.unit)}${this.unit}`;
      this.valueEl.append(u);
    }
    const note = this.note?.(this.value);
    if (note) {
      const n = document.createElement('span');
      n.className = 'sinput__unit';
      n.textContent = `\u00a0${note}`;
      this.valueEl.append(n);
    }
    const badge = this.unit ? `${text}${unitGap(this.unit)}${this.unit}` : text;
    if (this.badgeEl.textContent !== badge) {
      this.badgeEl.textContent = badge;
      if (this.el.classList.contains('is-scrubbing')) this._measureBadge();
    }
    this.el.setAttribute('aria-valuenow', String(this.value));
    this.el.setAttribute('aria-valuetext', text);
  }

  // ширина бейджа для упора в края полосы (--bw в styles.css)
  _measureBadge() {
    this.el.style.setProperty('--bw', `${this.badgeEl.offsetWidth}px`);
  }

  _set(v) {
    const next = this._round(v);
    if (next === this.value) return;
    // упёрлись в край — щелчок, как у карусели на элементе
    if (next === this.min || next === this.max || (next === this.smax && this.value < this.smax)) tick();
    this.value = next;
    this._render();
    this.onChange?.(next);
  }

  _setFromX(x, r = this.drag.rect) {
    this._set(this.min + clamp((x - r.left) / r.width, 0, 1) * (this.smax - this.min));
  }

  /* ── Жест ──────────────────────────────────────────────── */

  _down = (e) => {
    if (this.drag || this.el.classList.contains('is-editing')) return;
    if (e.button != null && e.button !== 0) return;
    if (this.prefix?.contains(e.target)) return;   // кнопка режима — своя
    if (e.target.closest?.('.sinput__step')) return;   // степперы ячейки — свои
    this._restore();   // ещё возвращалась после прошлого скраба
    this.drag = {
      id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY,
      hx: e.clientX, hy: e.clientY, moved: false, scrub: false, fine: false,
      rect: this.el.getBoundingClientRect(),
      onValue: this._onValue(e.clientX),
      // масштаб — на всё касание: если график перемасштабируется под
      // линией, скорость под пальцем не поплывёт
      vpp: this.valuePerPx?.() || 0,
    };
    // точный режим от масштаба: шаг на step / (vpp · fineRatio) px пальца, у
    // ускоренной протяжки — в пределах fineMinPx…fineMaxPx (на дневках
    // четверть масштаба — быстрее медленной протяжки, это не точно)
    this.finePx = this.drag.vpp ? this.step / (this.drag.vpp * this.fineRatio) : this.baseFinePx;
    if (this.drag.vpp && this.accel?.fineMinPx) this.finePx = clamp(this.finePx, this.accel.fineMinPx, this.accel.fineMaxPx);
    this.ruler = rulerOf(this.finePx);
    try { this.el.setPointerCapture(e.pointerId); } catch { /* синтетические события */ }
    this.el.classList.add('is-pressed');
    this._hold();
    this._press();
  };

  /** Попал ли палец в значение — тап по нему открывает ввод. */
  _onValue(x) {
    const r = (this.fieldEl ?? this.valueEl).getBoundingClientRect();
    return this.fieldEl ? x >= r.left - VALUE_HIT && x <= r.right + VALUE_HIT : x >= r.left - VALUE_HIT;
  }

  /** Сжатие под пальцем — только пока держат на месте. */
  _unhold() {
    clearTimeout(this.pressTimer);
    this.el.classList.remove('is-held');
  }

  _hold() {
    clearTimeout(this.holdTimer);
    if (!this.fineOn) return;
    this.holdTimer = setTimeout(() => this._fine(), HOLD_MS);
  }

  /* Отсчёт до сжатия — только с касания; повёл больше SLOP — снимается
     (_move). Порог крупнее HOLD_SLOP, чтобы полоса не «дышала» под
     дрожащим пальцем. */
  _press() {
    this._unhold();
    if (!this.fineOn) return;   // сжатие — предвестник точного режима
    this.pressTimer = setTimeout(() => this.el.classList.add('is-held'), PRESS_DELAY);
  }

  /** Режим точности: значение дальше идёт от смещения пальца. */
  _fine() {
    const g = this.drag;
    if (!g || g.fine) return;
    this._startScrub();
    g.fine = true;
    g.yFine = g.y;   // по Y полоса идёт от точки входа — без скачка
    g.lastX = g.x;
    g.raw = this.value;
    // Пока полоса разжимается (is-growing, --fine-in): линейка проявляется,
    // а насечки из частых (TICK_START) расходятся к своему шагу от точки под
    // пальцем — старт: узор, сжатый к пальцу в k раз, φ0 = A + (φ − A) · k.
    // Ручка и плашка проявляются там же, под пальцем, без сдвига по X:
    // их место — в px от левого края полосы (--kx), и оно меняется по той же
    // кривой, что и сам край, — на экране они стоят.
    const S = this.ruler.every * this.ruler.px;
    const k = TICK_START / S;
    const A = g.x - g.rect.left;
    const rx = this._ruler(true);
    this.el.style.setProperty('--tick', `${TICK_START}px`);
    this.el.style.setProperty('--rx', `${(A + (rx - A) * k).toFixed(1)}px`);
    this.el.style.setProperty('--kx', `${(g.x - g.home.left + KNOB_INSET).toFixed(1)}px`);
    void this.el.offsetWidth;   // стартовый кадр — без переходов
    this.el.classList.add('is-growing');
    this._unhold();   // разжимается вместе с ростом во всю ширину — с переходом
    this.el.classList.add('is-fine');
    // точный режим — смотрим на график: шторка и палитра пропадают
    this.hidden = true;
    this.onScrub?.(true, this);
    this.el.style.setProperty('--tick', `${S}px`);
    this._follow(g.x);
    this._ruler();
    clearTimeout(this.growTimer);
    this.growTimer = setTimeout(() => this.el.classList.remove('is-growing'), fineIn());
    tick();
    g.edgeT = performance.now();
    g.edgeRaf = requestAnimationFrame(this._edge);
  }

  /** Палец у края полосы — значение идёт само, ровно, без ускорения. */
  _edge = (now) => {
    const g = this.drag;
    if (!g?.fine) return;
    const r = g.rect;
    const zone = r.width * EDGE_ZONE;
    const dir = g.x - r.left < zone ? -1 : r.right - g.x < zone ? 1 : 0;
    const dt = Math.min(250, now - g.edgeT);   // скорость — по времени, даже если кадры проседают
    g.edgeT = now;
    if (dir) {
      g.raw = clamp(g.raw + dir * EDGE_RATE * (FINE_PX / this.finePx) * (dt / 1000) * this.step, this.min, this.max);
      this._set(g.raw);
      this._follow(g.x);   // _set ставит заливку по значению — ручку и плашку обратно под палец
      this._ruler();
    }
    g.edgeRaf = requestAnimationFrame(this._edge);
  };

  /**
   * Протяжка с ускорением (accel, цена алерта) — как курсор на трекпаде:
   * медленный палец — точная подстройка, шаг не чаще чем на slowMinPx и не
   * реже чем на slowMaxPx пальца; быстрый — g.vpp (масштаб графика: линия
   * за пальцем). Между vSlow и vFast px/мс — плавно (smoothstep) и в разах,
   * а не линейно: на дневках быстрый ход в десятки раз больше медленного, и
   * линейно спокойный палец уже разгонял цену в разы. Скорость сглажена,
   * чтобы дрожание пальца не дёргало ход.
   */
  _accelerate(g) {
    const { slowMinPx, slowMaxPx, vSlow, vFast } = this.accel;
    const now = performance.now();
    const ddx = g.x - g.ax;
    const dt = Math.max(1, now - g.at);
    g.ax = g.x;
    g.at = now;
    g.v += (Math.abs(ddx) / dt - g.v) * 0.4;
    const slow = clamp(g.vpp, this.step / slowMaxPx, this.step / slowMinPx);
    const fast = Math.max(g.vpp, slow);
    const k = clamp((g.v - vSlow) / (vFast - vSlow), 0, 1);
    const t = k * k * (3 - 2 * k);
    g.acc = clamp(g.acc + ddx * slow * (fast / slow) ** t, this.min, this.max);
    return g.acc;
  }

  /** Линейка: насечка значения t — в knob + (t − v) · ruler.px от ручки. */
  _ruler(measure = false) {
    const g = this.drag;
    const r = g.rect;
    const S = this.ruler.every * this.ruler.px;
    const knob = g.x - r.left;
    const off = knob - ((g.raw - this.min) / this.step) * this.ruler.px;
    const rx = ((off % S) + S) % S;
    if (!measure) this.el.style.setProperty('--rx', `${rx.toFixed(1)}px`);
    return rx;
  }

  /** Ручка — под пальцем, а не по значению (режим точности); плашка над ней.
   *  --kx — то же место в px, по нему они стоят, пока полоса растёт. */
  _follow(x) {
    const r = this.drag.rect;
    this.el.style.setProperty('--p', clamp((x - r.left + KNOB_INSET) / r.width, 0, 1).toFixed(4));
    this.el.style.setProperty('--kx', `${clamp(x - r.left + KNOB_INSET, 0, r.width).toFixed(1)}px`);
  }

  _move = (e) => {
    const g = this.drag;
    if (!g || e.pointerId !== g.id) return;
    g.x = e.clientX;
    g.y = e.clientY;
    if (Math.hypot(g.x - g.hx, g.y - g.hy) > HOLD_SLOP) {
      g.hx = g.x; g.hy = g.y;
      if (!g.fine) this._hold();
    }
    if (!g.moved) {
      const dx = Math.abs(g.x - g.x0);
      const dy = Math.abs(g.y - g.y0);
      if (Math.hypot(dx, dy) <= SLOP) return;
      // вертикаль — прокрутка и шторка, не слайдер
      if (this.lockY && !g.fine && dy > dx) { this._abandon(); return; }
      g.moved = true;
      this._unhold();   // повёл — сжатие снимается и больше не возвращается
      // без диапазона и у ячейки — от значения и точки, где протяжка началась
      g.xs = g.x;
      g.vs = this.value;
      // с ускорением — значение копится по шагам пальца, у каждого своя скорость
      g.acc = this.value;
      g.ax = g.x;
      g.at = performance.now();
      g.v = 0;
    }
    if (g.fine) {
      // по Y — за пальцем, но в пределах экрана: плашка упирается в его
      // верх, полоса — в низ. Место без сдвига меряем каждый раз: полоса
      // привязана к тулбару, и он мог сдвинуться (шторка ещё доезжала)
      const box = this.el.getBoundingClientRect();
      const dy0 = g.dy ?? 0;
      g.dy = clamp(g.y - g.yFine,
        g.bounds.top + this.badgeEl.offsetHeight + this.badgeGap - (box.top - dy0),
        g.bounds.bottom - (box.bottom - dy0));
      this.el.style.transform = `translateY(${g.dy.toFixed(1)}px)`;
      const dx = g.x - g.lastX;
      g.lastX = g.x;
      g.raw = clamp(g.raw + (dx / this.finePx) * this.step, this.min, this.max);
      this._set(g.raw);
      this._follow(g.x);
      this._ruler();
    } else if (this.rel) {
      const dx = g.x - g.xs;
      if (g.vpp && this.accel) this._set(this._accelerate(g));
      else this._set(g.vs + (g.vpp ? dx * g.vpp : this.pxStep ? (dx / this.pxStep) * this.step : (dx / g.rect.width) * this.span));
      // шкала ячейки едет за пальцем
      if (this.cell) this.el.style.setProperty('--tx', `${(g.x - g.xs).toFixed(1)}px`);
    } else {
      this._setFromX(g.x);
    }
  };

  _up = (e) => {
    const g = this.drag;
    if (!g || e.pointerId !== g.id) return;
    const tap = !g.moved && !g.fine;
    this._finish();
    if (!tap) return;
    if (this.input && g.onValue) this._tapEdit = true;
    else if (!this.rel) this._setFromX(g.x, g.rect);
  };

  _cancel = (e) => {
    if (this.drag && (e.pointerId == null || e.pointerId === this.drag.id)) this._finish();
  };

  /** Касание ушло в прокрутку — ни тапа, ни скраба. */
  _abandon() {
    const g = this.drag;
    try { this.el.releasePointerCapture(g.id); } catch { /* уже отпущен */ }
    this._finish();
  }

  _finish() {
    clearTimeout(this.holdTimer);
    this._unhold();
    const g = this.drag;
    if (g?.edgeRaf) cancelAnimationFrame(g.edgeRaf);
    this.drag = null;
    this.el.classList.remove('is-pressed');
    if (g?.scrub) this._endScrub();
  }

  /* ── Скраб ─────────────────────────────────────────────── */

  _startScrub() {
    const g = this.drag;
    g.scrub = true;
    const r = g.rect;
    // заглушка держит место: содержимое под полосой не съезжает
    const ph = document.createElement('div');
    ph.className = 'sinput-ph';
    ph.style.cssText = `flex:${getComputedStyle(this.el).flex};width:${r.width}px;height:${r.height}px`;
    this.el.after(ph);
    this.ph = ph;
    // Начало координат fixed — ближайший предок с transform: тулбар, а у
    // палитры — сама палитра. Ставим в 0 и меряем, куда встала, — так
    // полоса не прыгает, чей бы transform ни был. Встаёт на своё место
    // без перехода (сжатие is-held — как было, его разожмёт _fine)...
    // Мерим без сжатия is-held: scale сдвигает рамку к центру.
    this.el.style.transition = 'none';
    this.el.style.scale = '1';
    Object.assign(this.el.style, { position: 'fixed', left: '0px', top: '0px', width: `${r.width}px`, margin: '0' });
    const o = this.el.getBoundingClientRect();
    this.el.style.scale = '';
    this.home = { left: `${r.left - o.left}px`, width: `${r.width}px` };
    this.el.style.left = this.home.left;
    this.el.style.top = `${r.top - o.top}px`;
    void this.el.offsetWidth;
    this.el.style.transition = '';
    // ...и одним движением растёт во всю ширину экрана с отступами
    // (переход — у .sinput.is-scrubbing). В горизонтальном режиме шторка —
    // окно сбоку, и полоса растёт только до ширины его полей (те же
    // FINE_INSET от краёв окна, без отступа под вырез справа): у настроек
    // индикатора 360, у настроек графика 337 — не уходит за окно
    const screen = this.el.closest('.screen');
    const sr = (screen ?? document.documentElement).getBoundingClientRect();
    const side = screen?.classList.contains('is-landscape') ? this.el.closest('.charttb.is-sheet, .chartset__panel') : null;
    let box = sr;
    if (side) {
      const b = side.getBoundingClientRect();
      box = new DOMRect(b.left, b.top, b.width - (parseFloat(getComputedStyle(side).paddingRight) || 0), b.height);
    }
    this.el.classList.add('is-scrubbing', 'is-lifted');
    this.el.style.left = `${box.left + FINE_INSET - o.left}px`;
    this.el.style.width = `${box.width - FINE_INSET * 2}px`;
    this._measureBadge();
    // палец, ручка и края с самоходом считаются от полосы, какой она станет
    g.home = r;
    g.rect = new DOMRect(box.left + FINE_INSET, r.top, box.width - FINE_INSET * 2, r.height);
    g.bounds = sr;   // экран — предел хода полосы по Y
  }

  _endScrub() {
    clearTimeout(this.growTimer);
    this.el.classList.remove('is-scrubbing', 'is-fine', 'is-growing');
    this.el.classList.add('is-returning');
    const hidden = this.hidden;
    this.hidden = false;
    this.el.style.removeProperty('--rx');
    this._render();   // из точного режима заливка возвращается к значению
    if (hidden) this.onScrub?.(false, this);
    // полоса доезжает на место и к своей ширине (transition в CSS) и
    // только потом возвращается в поток
    this.el.style.transform = '';
    Object.assign(this.el.style, this.home);
    clearTimeout(this.returnTimer);
    this.returnTimer = setTimeout(() => this._restore(), fineDur());
  }

  _restore() {
    clearTimeout(this.returnTimer);
    if (!this.ph) return;
    this.el.classList.remove('is-lifted', 'is-returning');
    for (const k of ['position', 'left', 'top', 'width', 'margin', 'transform']) this.el.style.removeProperty(k);
    this.ph.remove();
    this.ph = null;
  }

  /* ── Ввод с клавиатуры ─────────────────────────────────── */

  startEdit() {
    if (!this.inputEl) return;
    this.el.classList.add('is-editing');
    this.neg = this.value < 0;
    this.inputEl.value = this._editText(this.value);
    this.inputEl.tabIndex = 0;
    // без прокрутки к полю: экран под шторкой не должен ехать
    this.inputEl.focus({ preventScroll: true });
    // курсор в конце, как в макете (Activated) и в приложении, — без
    // выделения всего значения
    const end = this.inputEl.value.length;
    this.inputEl.setSelectionRange(end, end);
    this.onEdit?.(true, this);
  }

  /** Поле пустое (у значения со знаком — один знак), курсор в конце. */
  clearEdit() {
    if (!this.inputEl) return;
    this.neg = false;
    this.inputEl.value = this.signed ? this._sign() : '';
    const end = this.inputEl.value.length;
    this.inputEl.setSelectionRange(end, end);
    this._toneTyped();
  }

  /** В поле нет числа (пусто или один знак). */
  isEmptyEdit() { return !Number.isFinite(this._parse(this.inputEl?.value ?? '')); }

  _sign() { return this.neg ? '−' : '+'; }

  /** Текст поля для значения v: со знаком — «+1,45» / «−1,45». */
  _editText(v) {
    const t = Math.abs(v).toFixed(this.dec).replace('.', ',');
    if (this.signed) return `${v < 0 ? '−' : '+'}${t}`;
    return `${v < 0 ? '-' : ''}${t}`;
  }

  _toneTyped() {
    if (!this.tone) return;
    const v = this._parse(this.inputEl.value);
    this.el.dataset.tone = Number.isFinite(v) ? this.tone(v) || '' : '';
  }

  /** Тап по полю во время ввода — другой знак (signed). */
  _flipSign() {
    const inp = this.inputEl;
    this.neg = !this.neg;
    const tail = inp.value.length - (inp.selectionEnd ?? inp.value.length);
    inp.value = this._sign() + inp.value.replace(/[+\-−]/g, '');
    const at = Math.max(1, inp.value.length - tail);
    inp.setSelectionRange(at, at);
    this._toneTyped();
  }

  // «+5» и «5» — одно и то же (parseFloat плюс понимает), минус — и типографский
  _parse(t) {
    return parseFloat(t.replace(/\s/g, '').replace(',', '.').replace('−', '-'));
  }

  _endEdit() {
    if (!this.el.classList.contains('is-editing')) return;
    const v = this._parse(this.inputEl.value);
    if (!this._cancelEdit && Number.isFinite(v)) this._set(v);
    this._cancelEdit = false;
    this.el.classList.remove('is-editing');
    this._render();   // цвет по знаку — снова по значению (Escape, пустое поле)
    this.inputEl.tabIndex = -1;
    this.onEdit?.(false, this);
  }
}
