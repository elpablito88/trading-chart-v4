/**
 * Поповеры срока алерта: календарь даты и колесо времени (Figma «Alert -
 * Setting full», 5414:21583 и 5415:24539; сообщения — «Time's arrived»,
 * 5415:26178).
 *
 * Поповер не модальный: подложки нет, экран под ним живой. Тап мимо
 * закрывает его и проходит дальше как обычно; тап по другой кнопке даты
 * или времени переключает поповер на неё (это решает вызывающий — кнопки
 * помечены data-term). Ложится под ячейку на всю ширину экрана с полями 16
 * (Cal: x 16, w 361), а если снизу не помещается — над ней.
 *
 * Календарь (iOS: Date & Time Picker → Calendar, 5415:23136) — неделя с
 * понедельника, всегда шесть рядов, чтобы поповер не прыгал по высоте.
 * Колесо (→ Wheels, 5415:23070) — часы, минуты, секунды; строки ложатся
 * на цилиндр по точкам макета (WHEEL ниже), ведётся пальцем с инерцией.
 */

import { ICONS } from './icons.js';
import { tick } from './haptics.js';

const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const WEEKDAYS = ['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ', 'ВС'];
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();

const h = (tag, cls, html = '') => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html) el.innerHTML = html;
  return el;
};

/* ── Обратный отсчёт (Time's arrived, Helper: Note) ─────────────
   меньше минуты — «59 с»; больше — «4 мин 59 с»; больше часа —
   «8 ч 33 мин 20 с»; больше 48 часов — дни, секунды прячем:
   «3 д 8 ч 25 мин». Нулевые части не пишем. */
export function countdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const parts = [];
  if (hours >= 48) {
    parts.push(`${Math.floor(hours / 24)} д`);
    if (hours % 24) parts.push(`${hours % 24} ч`);
    if (m) parts.push(`${m} мин`);
  } else {
    if (hours) parts.push(`${hours} ч`);
    if (m) parts.push(`${m} мин`);
    if (s || !parts.length) parts.push(`${s} с`);
  }
  return parts.join(' ');
}

/* ── Колесо ─────────────────────────────────────────────────────
   Точки строк из макета (.wheelPicker - iOS): сдвиг от центра по Y, кегль
   (22,17 у выбранной → 18,37 → 14,57 → 11,40 → 5,07) и прозрачность 35 %
   у всех, кроме выбранной. Между точками — линейно, дальше 4-й строка
   гаснет. Кегль переводим в сжатие только по высоте — ширина цифр та же,
   строка поворачивается на цилиндре, а не уменьшается; края колеса ещё
   гасит фейд сверху и снизу (маска .wheel__cols в styles.css). */
const WHEEL = [
  { y: 0, s: 1 },
  { y: 29.5, s: 18.371 / 22.172 },
  { y: 53.8, s: 14.57 / 22.172 },
  { y: 73.9, s: 11.403 / 22.172 },
  { y: 82.6, s: 5.068 / 22.172 },
];
const PITCH = 30;      // pt пальца на строку — как шаг строк у центра колеса
const VISIBLE = 5;     // строк в каждую сторону
const SETTLE_MS = 260;
const FLING_MS = 180;  // проекция броска: скорость × столько мс

function wheelPoint(d) {
  const a = Math.abs(d);
  const i = Math.min(Math.floor(a), WHEEL.length - 1);
  const p = WHEEL[i];
  const q = WHEEL[i + 1];
  const t = a - i;
  const y = q ? p.y + (q.y - p.y) * t : p.y;
  const s = q ? p.s + (q.s - p.s) * t : p.s;
  const op = a <= 1 ? 1 - 0.65 * a : a <= 4 ? 0.35 : Math.max(0, 0.35 * (1 - (a - 4) / 0.6));
  return { y: Math.sign(d) * y, s, op };
}

class Wheel {
  /** count — значений по кругу (24 или 60), value — начальное, onChange(v). */
  constructor({ count, value, label, onChange }) {
    this.count = count;
    this.pos = value;        // дробная позиция; значение — округлённая по модулю
    this.onChange = onChange;
    this.el = h('div', 'wheel__col');
    this.el.setAttribute('role', 'spinbutton');
    this.el.setAttribute('aria-label', label);
    this.items = [];
    for (let i = -VISIBLE; i <= VISIBLE; i++) {
      const it = h('span', 'wheel__item tnum');
      this.el.append(it);
      this.items.push(it);
    }
    this.anim = 0;
    this._bind();
    this._render();
  }

  get value() { return ((Math.round(this.pos) % this.count) + this.count) % this.count; }

  /** Снаружи — без onChange: значение пришло не от пальца. */
  setValue(v) {
    cancelAnimationFrame(this.anim);
    this.pos = v;
    this.last = undefined;
    this._render();
  }

  _render() {
    const base = Math.round(this.pos);
    const frac = this.pos - base;
    this.items.forEach((it, k) => {
      const i = k - VISIBLE;
      const d = i - frac;
      const p = wheelPoint(d);
      it.textContent = pad(((base + i) % this.count + this.count) % this.count);
      it.style.transform = `translateY(${p.y.toFixed(2)}px) scaleY(${p.s.toFixed(3)})`;
      it.style.opacity = p.op.toFixed(3);
    });
    this.el.setAttribute('aria-valuenow', String(this.value));
    const v = this.value;
    if (v !== this.last) {
      if (this.last !== undefined) { tick(); this.onChange(v); }
      this.last = v;
    }
  }

  _to(target, ms = SETTLE_MS) {
    cancelAnimationFrame(this.anim);
    const from = this.pos;
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - t) ** 3;   // ease-out cubic
      this.pos = from + (target - from) * e;
      this._render();
      if (t < 1) this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }

  _bind() {
    let g = null;
    this.el.addEventListener('pointerdown', (e) => {
      cancelAnimationFrame(this.anim);
      try { this.el.setPointerCapture(e.pointerId); } catch { /* синтетическое касание — без захвата */ }
      g = { id: e.pointerId, y0: e.clientY, p0: this.pos, moved: false, samples: [{ t: performance.now(), y: e.clientY }] };
    });
    this.el.addEventListener('pointermove', (e) => {
      if (!g || e.pointerId !== g.id) return;
      const dy = e.clientY - g.y0;
      if (Math.abs(dy) > 4) g.moved = true;
      this.pos = g.p0 - dy / PITCH;
      const now = performance.now();
      g.samples.push({ t: now, y: e.clientY });
      while (g.samples.length > 2 && now - g.samples[0].t > 80) g.samples.shift();
      this._render();
    });
    const end = (e) => {
      if (!g || e.pointerId !== g.id) return;
      const s = g.samples;
      const a = s[0];
      const b = s[s.length - 1];
      const fresh = performance.now() - b.t < 60;
      if (!g.moved) {
        // тап по строке — докрутить к ней (без движения пальца)
        const r = this.el.getBoundingClientRect();
        const y = e.clientY - (r.top + r.height / 2);
        let best = 0;
        for (let i = -4; i <= 4; i++) if (Math.abs(wheelPoint(i).y - y) < Math.abs(wheelPoint(best).y - y)) best = i;
        this._to(Math.round(this.pos) + best);
      } else {
        const v = fresh && b.t > a.t ? -(b.y - a.y) / (b.t - a.t) / PITCH : 0;   // строк/мс
        const target = Math.round(this.pos + v * FLING_MS * 4);
        this._to(target, Math.min(900, SETTLE_MS + Math.abs(target - this.pos) * 40));
      }
      g = null;
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
    // колесо мыши и тачпад — для проверки в браузере
    let acc = 0;
    this.el.addEventListener('wheel', (e) => {
      e.preventDefault();
      acc += e.deltaY;
      if (Math.abs(acc) < 24) return;
      const n = Math.sign(acc);
      acc = 0;
      this._to(Math.round(this.pos) + n, 160);
    }, { passive: false });
  }
}

/* ── Календарь ──────────────────────────────────────────────── */
function buildCalendar({ value, min, onPick }) {
  const root = h('div', 'cal');
  const head = h('div', 'cal__head');
  const title = h('div', 'cal__title', `<span></span>${ICONS['chevron-right-small']}`);
  const prev = h('button', 'cal__arrow', ICONS['chevron-backward']);
  const next = h('button', 'cal__arrow', ICONS['chevron-right']);
  prev.type = next.type = 'button';
  prev.setAttribute('aria-label', 'Предыдущий месяц');
  next.setAttribute('aria-label', 'Следующий месяц');
  const arrows = h('div', 'cal__arrows');
  arrows.append(prev, next);
  head.append(title, arrows);
  const week = h('div', 'cal__row cal__week');
  for (const w of WEEKDAYS) week.append(h('span', 'cal__wd', w));
  const grid = h('div', 'cal__grid');
  grid.setAttribute('role', 'grid');
  root.append(head, week, grid);

  let sel = new Date(value);
  let view = new Date(sel.getFullYear(), sel.getMonth(), 1);
  const minKey = min ? dayKey(min) : -Infinity;

  function draw() {
    title.firstChild.textContent = `${MONTHS_NOM[view.getMonth()]} ${view.getFullYear()} г.`;
    // назад — не раньше месяца с первым доступным днём
    prev.disabled = !!min && view.getFullYear() * 12 + view.getMonth() <= min.getFullYear() * 12 + min.getMonth();
    grid.textContent = '';
    const lead = (view.getDay() + 6) % 7;   // понедельник — первый
    const days = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
    for (let r = 0; r < 6; r++) {
      const row = h('div', 'cal__row');
      row.setAttribute('role', 'row');
      for (let c = 0; c < 7; c++) {
        const n = r * 7 + c - lead + 1;
        const cell = h('button', 'cal__day tnum');
        cell.type = 'button';
        if (n < 1 || n > days) {
          cell.disabled = true;
          cell.classList.add('is-empty');
        } else {
          const d = new Date(view.getFullYear(), view.getMonth(), n);
          cell.textContent = String(n);
          cell.dataset.day = String(n);
          cell.disabled = dayKey(d) < minKey;
          const on = dayKey(d) === dayKey(sel);
          cell.classList.toggle('is-selected', on);
          cell.setAttribute('aria-selected', String(on));
        }
        row.append(cell);
      }
      grid.append(row);
    }
  }
  prev.addEventListener('click', () => { if (prev.disabled) return; view.setMonth(view.getMonth() - 1); draw(); });
  next.addEventListener('click', () => { view.setMonth(view.getMonth() + 1); draw(); });
  grid.addEventListener('click', (e) => {
    const cell = e.target.closest('.cal__day');
    if (!cell || cell.disabled) return;
    tick();
    sel = new Date(sel);
    sel.setFullYear(view.getFullYear(), view.getMonth(), Number(cell.dataset.day));
    draw();
    onPick(sel);
  });
  draw();
  return { el: root, set(v) { sel = new Date(v); draw(); } };
}

/* ── Колёса ─────────────────────────────────────────────────────
   parts — столбцы [{ count, label }], values — их значения; onPick(values) */
function buildWheels({ parts, values, onPick }) {
  const root = h('div', 'wheel');
  const band = h('div', 'wheel__band');
  const cols = h('div', 'wheel__cols');
  const cur = [...values];
  const wheels = parts.map((p, i) => new Wheel({
    count: p.count, value: cur[i], label: p.label,
    onChange: (v) => { cur[i] = v; onPick([...cur]); },
  }));
  cols.append(...wheels.map((w) => w.el));
  root.append(band, cols);
  return {
    el: root,
    set(vs) { vs.forEach((v, i) => { cur[i] = v; wheels[i].setValue(v); }); },
  };
}

const HOURS = { count: 24, label: 'Часы' };
const MINUTES = { count: 60, label: 'Минуты' };
const SECONDS = { count: 60, label: 'Секунды' };

/** Время дня: часы, минуты, секунды → Date того же дня. */
function buildTime({ value, onPick }) {
  let base = new Date(value);
  const of = (d) => [d.getHours(), d.getMinutes(), d.getSeconds()];
  const w = buildWheels({
    parts: [HOURS, MINUTES, SECONDS], values: of(base),
    onPick: ([hh, mm, ss]) => { base = new Date(base); base.setHours(hh, mm, ss); onPick(new Date(base)); },
  });
  return { el: w.el, set(v) { base = new Date(v); w.set(of(base)); } };
}

/** Длительность в минутах: часы и минуты, без секунд (условие «В течение времени»). */
function buildDuration({ value, onPick }) {
  const of = (m) => [Math.floor(m / 60) % 24, m % 60];
  const w = buildWheels({
    parts: [HOURS, MINUTES], values: of(value),
    onPick: ([hh, mm]) => onPick(hh * 60 + mm),
  });
  return { el: w.el, set(m) { w.set(of(m)); } };
}

/**
 * host — экран (#screen): поповер ложится поверх шторки, в его границах.
 * open({ kind: 'date' | 'time' | 'duration', anchor, cell, value, min, message, onChange }):
 *   у date и time value — Date, у duration — минуты (колесо без секунд);
 *   anchor — кнопка (на время открытия — Pressed), cell — ячейка, под
 *   которой ложится поповер; message() → { text, warn } — подпись снизу,
 *   её обновляет refresh() (раз в секунду — таймер вызывающего).
 */
export function initTermPicker({ host }) {
  let cur = null;   // { kind, anchor, el, picker, msg, message }

  function close() {
    if (!cur) return;
    cur.anchor.classList.remove('is-pressed');
    cur.anchor.setAttribute('aria-expanded', 'false');
    cur.el.remove();
    cur = null;
  }

  function place() {
    if (!cur) return;
    const hr = host.getBoundingClientRect();
    const cr = cur.cell.getBoundingClientRect();
    const ph = cur.el.offsetHeight;
    let top = cr.bottom - hr.top;
    if (top + ph > hr.height - 8) top = cr.top - hr.top - ph;   // снизу не влезает — над ячейкой
    cur.el.style.top = `${Math.max(8, top)}px`;
  }

  function refresh() {
    if (!cur) return;
    const m = cur.message();
    cur.msg.textContent = m.text;
    cur.msg.classList.toggle('is-warn', !!m.warn);
    place();   // ячейка могла уехать вместе со шторкой — держимся под ней
  }

  function open({ kind, anchor, cell, value, min, message, onChange }) {
    close();
    const el = h('div', `termpop is-${kind === 'date' ? 'date' : 'time'}`);
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', kind === 'date' ? 'Дата' : kind === 'time' ? 'Время' : 'Длительность');
    const build = { date: buildCalendar, time: buildTime, duration: buildDuration }[kind];
    const picker = build({ value, min, onPick: onChange });
    const msg = h('div', 'termpop__msg tnum');
    msg.setAttribute('aria-live', 'polite');
    el.append(picker.el, msg);
    // касания поповера — только его: ни шторка, ни график их не видят
    for (const t of ['pointerdown', 'touchstart']) el.addEventListener(t, (e) => e.stopPropagation(), { passive: true });
    host.append(el);
    anchor.classList.add('is-pressed');
    anchor.setAttribute('aria-expanded', 'true');
    cur = { kind, anchor, cell, el, picker, msg, message };
    refresh();
    place();
  }

  // тап мимо — закрыть; кнопки срока (data-term) переключают поповер сами
  document.addEventListener('pointerdown', (e) => {
    if (!cur || cur.el.contains(e.target) || e.target.closest?.('[data-term]')) return;
    close();
  }, true);

  return {
    open,
    close,
    refresh,
    set(v) { cur?.picker.set(v); },
    get anchor() { return cur?.anchor ?? null; },
  };
}
