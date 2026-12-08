/**
 * Шторка стилей линии — вариант Б (Figma StyleSheet, 4785:1817; Style
 * Sheet, 4775:185341). Все стили линии одним окном: цвет (наборы для
 * нескольких линий и сетка 6 × 10), прозрачность (полоса на шахматке и
 * поле с процентами), толщина (5 кнопок) и тип (сплошная и два пунктира).
 *
 * Окно у низа экрана с полями 8: фон, рамка и тень — как у контекстного
 * меню (bg/base/elevated, border/base/default, cardMid), радиус — по углам
 * дисплея (--panel-r). Само не закрывается: ✕, смахнуть вниз или тап мимо.
 * Выезжает снизу и уходит вниз.
 *
 * Что правит — решает открывший (src/app.js): target.read() отдаёт текущий
 * стиль, set*() меняют линию или индикатор целиком.
 */

import { ICONS } from './icons.js';
import { tick } from './haptics.js';

/* Сетка цветов — из макета по рядам (Palette / Color, 10 в ряд) */
const GRID = [
  '#FFFFFF', '#DBDBDB', '#B8B8B8', '#9C9C9C', '#808080', '#636363', '#464646', '#383838', '#262626', '#000000',
  '#801922', '#E65100', '#C98600', '#1B5E20', '#004035', '#006064', '#0C3299', '#311B92', '#49148A', '#880E4F',
  '#B22833', '#F57C00', '#FBC02D', '#388E3C', '#046656', '#0097A7', '#1848CC', '#512DA8', '#7B1FA2', '#C2185B',
  '#F23645', '#FF9800', '#FFEB3B', '#4CAF50', '#089981', '#00BCD4', '#2962FF', '#673AB7', '#9C27B0', '#E91E63',
  '#F77C80', '#FFB74D', '#FFF176', '#81C784', '#42BDA8', '#4DD0E1', '#5B9CF6', '#9575CD', '#BA68C8', '#F06292',
  '#FFA4A7', '#FFCE85', '#FFF5A1', '#ABDBAD', '#74D4C4', '#80DEEA', '#92C2FC', '#B59DE0', '#D395DE', '#F792B4',
];
/* Наборы для индикатора с несколькими линиями — верхний ряд, градиент под
   135° (как в макете). Линиям цвета раздаются по порядку с равным шагом */
export const SETS = [
  ['#F23645', '#2962FF', '#4CAF50'],
  ['#FBC02D', '#2962FF', '#92C2FC'],
  ['#4CAF50', '#FFB74D', '#F23645'],
  ['#2962FF', '#673AB7', '#BA68C8'],
  ['#F792B4', '#92C2FC', '#FFF5A1'],
];
/* Толщина — 5 кнопок 1…5 pt; иконки — полосы такой же толщины (из макета) */
/* Толщина и тип — Line.Button (5103:45958) с линией Line.Button / Line
   (5105:45979): не иконка 24, а линия из полосок, которая тянется. У
   толщины — во всю ширину кнопки, высотой 1…5 pt; у типа — 48 по центру,
   2 pt: сплошная, пунктир — 3 штриха через 4, точки — 6 через 6 */
const WIDTHS = [1, 2, 3, 4, 5];
const widthLine = (w) => `<span class="stylesheet__line is-stretch" style="--lw:${w}px" aria-hidden="true"><i></i></span>`;
const TYPES = [
  { id: 'solid', segs: 1, label: 'Сплошная' },
  { id: 'dash-long', segs: 3, label: 'Длинный пунктир' },
  { id: 'dash-short', segs: 6, label: 'Короткий пунктир' },
];
const typeLine = (t) => `<span class="stylesheet__line is-${t.id}" aria-hidden="true">${'<i></i>'.repeat(t.segs)}</span>`;
const CLOSE_PX = 80;      // смахнули вниз дальше — закрыть
const FLICK = 0.5;        // px/мс — бросок вниз закрывает и короче

const h = (tag, cls, html = '') => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html) el.innerHTML = html;
  return el;
};

/** Цвета набора для n линий: из трёх — с равным шагом. */
export function spreadSet(set, n) {
  return Array.from({ length: n }, (_, i) => set[Math.round((i * (set.length - 1)) / Math.max(1, n - 1))]);
}

/** root — экран (#screen): окно ложится поверх всего, в его границах. */
export function initStyleSheet({ root }) {
  const wrap = h('div', 'stylesheet');
  wrap.setAttribute('aria-hidden', 'true');
  const catcher = h('div', 'stylesheet__catch');
  const panel = h('div', 'stylesheet__panel');
  panel.setAttribute('role', 'dialog');
  wrap.append(catcher, panel);

  // ── навбар: как у стандартной шторки, ручка скрыта ──
  const nav = h('div', 'stylesheet__nav', '<span class="stylesheet__title"></span>');
  const close = h('button', 'sheet__close', ICONS.dismiss);
  close.type = 'button';
  close.setAttribute('aria-label', 'Закрыть');
  nav.append(close);
  const titleEl = nav.querySelector('.stylesheet__title');

  // ── цвета ──
  const colors = h('div', 'stylesheet__colors');
  const sets = h('div', 'stylesheet__sets');
  sets.setAttribute('role', 'listbox');
  sets.setAttribute('aria-label', 'Наборы цветов');
  // наборы — общие (SETS) или свои у цели: у «Заливки» MACD Histogram одна
  // пара рост / падение (5987:120393)
  let setsKey = '';
  function fillSets(list) {
    const key = list.map((x) => x.join(',')).join('|');
    if (key === setsKey) return;
    setsKey = key;
    sets.replaceChildren(...list.map((set) => {
      const b = h('button', 'stylesheet__cell');
      b.type = 'button';
      b.dataset.set = set.join(',');
      b.style.background = set.length > 2
        ? `linear-gradient(135deg, ${set[0]} 10%, ${set[1]} 50%, ${set[2]} 90%)`
        : `linear-gradient(135deg, ${set[0]} 10%, ${set[1] ?? set[0]} 90%)`;
      b.setAttribute('aria-label', `Набор: ${set.join(', ')}`);
      return b;
    }));
  }
  fillSets(SETS);
  const grid = h('div', 'stylesheet__grid');
  grid.setAttribute('role', 'listbox');
  grid.setAttribute('aria-label', 'Цвет линии');
  for (const c of GRID) {
    const b = h('button', 'stylesheet__cell');
    b.type = 'button';
    b.dataset.color = c;
    b.style.background = c;
    b.setAttribute('aria-label', c);
    grid.append(b);
  }

  // ── прозрачность: полоса на шахматке, ручка 32 с рамкой 3, поле 56 ──
  const opRow = h('div', 'stylesheet__opacity');
  const track = h('div', 'stylesheet__track', '<span class="stylesheet__knob"></span>');
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', 'Прозрачность');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.tabIndex = 0;
  const opInput = h('input', 'stylesheet__input tnum');
  Object.assign(opInput, { type: 'text', inputMode: 'numeric', enterKeyHint: 'done', autocomplete: 'off', spellcheck: false });
  opInput.setAttribute('aria-label', 'Прозрачность, %');
  opRow.append(track, opInput);
  colors.append(sets, grid, opRow);

  // ── толщина и тип: группы кнопок-переключателей ──
  const lines = h('div', 'stylesheet__lines');
  const widths = h('div', 'stylesheet__toggles is-widths');
  widths.setAttribute('role', 'radiogroup');
  widths.setAttribute('aria-label', 'Толщина линии');
  for (const w of WIDTHS) {
    const b = h('button', 'stylesheet__toggle', widthLine(w));
    b.type = 'button';
    b.dataset.width = String(w);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', `${w} pt`);
    widths.append(b);
  }
  const types = h('div', 'stylesheet__toggles is-types');
  types.setAttribute('role', 'radiogroup');
  types.setAttribute('aria-label', 'Тип линии');
  for (const t of TYPES) {
    const b = h('button', 'stylesheet__toggle', typeLine(t));
    b.type = 'button';
    b.dataset.type = t.id;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', t.label);
    types.append(b);
  }
  lines.append(widths, types);
  panel.append(nav, colors, lines);
  root.append(wrap);

  let target = null;

  function sync() {
    if (!target) return;
    const st = target.read();
    const pick = (st.color ?? '').toUpperCase();
    for (const b of grid.children) b.setAttribute('aria-selected', String(b.dataset.color === pick));
    const now = (st.colors ?? []).map((c) => c.toUpperCase()).join(',');
    for (const b of sets.children) {
      // раскладка набора — по ролям линий индикатора, если цель их знает
      const set = b.dataset.set.split(',');
      const cs = target.spread ? target.spread(set) : spreadSet(set, st.colors?.length ?? 0);
      b.setAttribute('aria-selected', String(cs.map((c) => c.toUpperCase()).join(',') === now));
    }
    const pct = Math.round(st.opacity * 100);
    panel.style.setProperty('--sc', st.color ?? st.colors?.[0] ?? '#2962FF');
    track.style.setProperty('--k', String(st.opacity));
    track.setAttribute('aria-valuenow', String(pct));
    if (document.activeElement !== opInput) opInput.value = `${pct}%`;
    for (const b of widths.children) b.setAttribute('aria-checked', String(+b.dataset.width === Math.round(st.width)));
    for (const b of types.children) b.setAttribute('aria-checked', String(b.dataset.type === st.type));
  }

  /** Открыть для target (см. src/app.js, styleTarget). */
  function open(t) {
    target = t;
    titleEl.textContent = t.title;
    wrap.classList.toggle('has-sets', !!t.sets);
    fillSets(Array.isArray(t.sets) ? t.sets : SETS);
    // заливка — только палитра и прозрачность; значок (фракталы) — ещё
    // толщина, она же размер значка, но без типа линии
    wrap.classList.toggle('is-fill', !!t.fill && !t.width);
    wrap.classList.toggle('is-mark', (!!t.fill && !!t.width) || !!t.noType);
    sync();
    panel.style.transform = '';
    wrap.classList.add('is-open');
    wrap.setAttribute('aria-hidden', 'false');
  }

  function hide() {
    if (!wrap.classList.contains('is-open')) return;
    wrap.classList.remove('is-open');
    wrap.setAttribute('aria-hidden', 'true');
    panel.style.transform = '';
    opInput.blur();
    target?.onClose?.();
    target = null;
  }

  const isOpen = () => wrap.classList.contains('is-open');

  close.addEventListener('click', hide);
  // тап мимо — закрывает и дальше не проходит
  catcher.addEventListener('pointerdown', (e) => { e.preventDefault(); hide(); });

  grid.addEventListener('click', (e) => {
    const b = e.target.closest('.stylesheet__cell');
    if (!b || !target) return;
    if (b.getAttribute('aria-selected') !== 'true') tick();
    target.setColor(b.dataset.color);
    sync();
  });
  sets.addEventListener('click', (e) => {
    const b = e.target.closest('.stylesheet__cell');
    if (!b || !target) return;
    if (b.getAttribute('aria-selected') !== 'true') tick();
    target.setSet(b.dataset.set.split(','));
    sync();
  });
  widths.addEventListener('click', (e) => {
    const b = e.target.closest('.stylesheet__toggle');
    if (!b || !target) return;
    if (b.getAttribute('aria-checked') !== 'true') tick();
    target.setWidth(+b.dataset.width);
    sync();
  });
  types.addEventListener('click', (e) => {
    const b = e.target.closest('.stylesheet__toggle');
    if (!b || !target) return;
    if (b.getAttribute('aria-checked') !== 'true') tick();
    target.setType(b.dataset.type);
    sync();
  });

  // прозрачность: палец на полосе — значение по его положению (центр ручки
  // ходит от 16 до ширины − 16)
  let opDrag = null;
  const setFromX = (x) => {
    const r = track.getBoundingClientRect();
    const k = Math.max(0, Math.min(1, (x - r.left - 16) / Math.max(1, r.width - 32)));
    const v = Math.round(k * 100) / 100;
    if ((v === 0 || v === 1) && target.read().opacity !== v) tick();
    target.setOpacity(v);
    sync();
  };
  track.addEventListener('pointerdown', (e) => {
    if (!target) return;
    opDrag = e.pointerId;
    try { track.setPointerCapture(e.pointerId); } catch { /* синтетические события */ }
    setFromX(e.clientX);
  });
  track.addEventListener('pointermove', (e) => { if (e.pointerId === opDrag) setFromX(e.clientX); });
  for (const t of ['pointerup', 'pointercancel']) track.addEventListener(t, () => { opDrag = null; });
  track.addEventListener('keydown', (e) => {
    if (!target || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const v = target.read().opacity + (e.key === 'ArrowRight' ? 0.01 : -0.01);
    target.setOpacity(Math.round(Math.max(0, Math.min(1, v)) * 100) / 100);
    sync();
  });
  // поле: число процентов, «%» дописывается само
  opInput.addEventListener('focus', () => { opInput.value = String(Math.round(target.read().opacity * 100)); opInput.select(); });
  const commit = () => {
    if (!target) return;
    const v = parseFloat(opInput.value.replace(',', '.'));
    if (Number.isFinite(v)) target.setOpacity(Math.round(Math.max(0, Math.min(100, v))) / 100);
    sync();
    opInput.value = `${Math.round(target.read().opacity * 100)}%`;
  };
  opInput.addEventListener('blur', commit);
  opInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') opInput.blur(); });

  // смахнуть вниз: окно едет за пальцем, дальше CLOSE_PX или броском — закрыть
  let swipe = null;
  panel.addEventListener('pointerdown', (e) => {
    if (track.contains(e.target) || e.target === opInput) return;
    // окно прокручивается (горизонтальный режим) — смахивают только за шапку
    if (panel.scrollHeight > panel.clientHeight && !nav.contains(e.target)) return;
    swipe = { id: e.pointerId, y0: e.clientY, y: e.clientY, t: performance.now(), v: 0, active: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dy = e.clientY - swipe.y0;
    if (!swipe.active) {
      if (dy < 8) return;
      swipe.active = true;
      panel.classList.add('is-dragging');
    }
    const now = performance.now();
    swipe.v = (e.clientY - swipe.y) / Math.max(1, now - swipe.t);
    swipe.y = e.clientY;
    swipe.t = now;
    panel.style.transform = `translateY(${Math.max(0, dy).toFixed(1)}px)`;
  });
  const endSwipe = () => {
    if (!swipe) return;
    const g = swipe;
    swipe = null;
    if (!g.active) return;
    panel.classList.remove('is-dragging');
    // клик от этого же касания не должен выбрать цвет
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    panel.addEventListener('click', swallow, true);
    setTimeout(() => panel.removeEventListener('click', swallow, true), 300);
    if (g.y - g.y0 > CLOSE_PX || g.v > FLICK) hide();
    else panel.style.transform = '';
  };
  window.addEventListener('pointerup', endSwipe);
  window.addEventListener('pointercancel', endSwipe);

  return { open, close: hide, sync, isOpen };
}
