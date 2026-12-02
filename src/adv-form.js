/**
 * Содержимое расширенных настроек индикатора (Figma «Indicator Advanced
 * Settings», 3189:121055; mid — 3707:28840, выбор типа линии — 3707:29404).
 *
 * Блоки через 24 (Frame 7, spacing/xl): параметры — Slider-Input со
 * степперами − / +; стили — по строке на линию: толщина и рядом кнопки
 * типа и цвета линии; редкие настройки — селекторы («Тип цены», «Тип MA»),
 * свичи и «Сигналы»; описание
 * под названием индикатора.
 *
 * Тип линии задаётся каждой линии, как цвет. Кнопка типа показывает
 * текущий; тап — на месте строки три варианта (Line type, 3707:29643),
 * выбор прячет их обратно.
 *
 * Поле, которое отличается от умолчания, помечено точкой слева (Ellipse 8,
 * 3295:28006) — до сброса, а не только до закрытия шторки: точка
 * показывает ровно то, что вернёт «Сбросить».
 * Поля берутся из SETTINGS (src/indicators.js), значения правятся прямо в
 * индикаторе, onChange(d, what) пересчитывает и перерисовывает.
 */

import { SliderInput } from './slider-input.js';
import { SETTINGS, OVERLAYS, styleRows } from './indicators.js';
import { lineStyles, defaultLineStyle, fillStyles, defaultFillStyle } from './chart.js';
import { ICONS, colorIcon, styleIcon } from './icons.js';
import { tick } from './haptics.js';
import { ctxMenu, menuList, openCtxMenu, closeCtxMenu } from './menu.js';

export const LINE_TYPES = [
  { id: 'solid', icon: 'line-solid', label: 'Сплошная' },
  { id: 'dash-long', icon: 'line-dash-long', label: 'Длинный пунктир' },
  { id: 'dash-short', icon: 'line-dash-short', label: 'Короткий пунктир' },
];
// толщина линии: 1,0 — как в макете (штрих 1 pt на графике) и начало
// полосы, 3,0 — её середина (Alligator settings, «Линия «челюсти»»);
// подпись — в пунктах, как в макете: «1 pt», «1,5 pt»
const WIDTH = {
  min: 1, max: 5, step: 0.1,
  format: (v) => `${String(+v.toFixed(1)).replace('.', ',')} pt`,
};
/* Удержание − / + — как у степперов цены алерта (src/app.js): первый шаг
   на касании, через DELAY значение идёт само, интервал сокращается от SLOW
   до FAST за RAMP */
const REPEAT = { delay: 400, slow: 120, fast: 40, ramp: 2000 };
let repeat = null;     // удержание степпера

function startRepeat(s, dir) {
  stopRepeat();
  if (s.nudge(dir)) tick();
  const t0 = performance.now();
  const next = () => {
    if (!s.nudge(dir)) { stopRepeat(); return; }   // упёрлись в край — дальше некуда
    tick();
    const k = Math.min(1, (performance.now() - t0 - REPEAT.delay) / REPEAT.ramp);
    repeat.timer = setTimeout(next, REPEAT.slow + (REPEAT.fast - REPEAT.slow) * k);
  };
  repeat = { timer: setTimeout(next, REPEAT.delay) };
}
export function stopRepeat() {
  if (!repeat) return;
  clearTimeout(repeat.timer);
  repeat = null;
}
// палец ушёл с кнопки или отпущен — стоп
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, stopRepeat, true);
window.addEventListener('blur', stopRepeat);

/**
 * Степперы − / + у Slider-Input (3707:28861): шаг на касании, удержание —
 * автоповтор. label — что меняют, для подписей кнопок.
 */
export function steppers(s, label) {
  const steps = h('div', 'advsteps');
  for (const [dir, verb, icon] of [[-1, 'Уменьшить', 'step-minus'], [1, 'Увеличить', 'step-plus']]) {
    const b = h('button', 'advsteps__btn', ICONS[icon]);
    b.type = 'button';
    b.dataset.dir = String(dir);
    b.setAttribute('aria-label', `${verb}: ${label.toLowerCase()}`);
    b.addEventListener('pointerleave', stopRepeat);
    steps.append(b);
  }
  steps.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.advsteps__btn');
    if (!b || (e.button != null && e.button !== 0)) return;
    e.preventDefault();   // без выделения и выноски iOS при удержании
    startRepeat(s, +b.dataset.dir);
  });
  // клавиатура: click без касания (detail 0) — один шаг
  steps.addEventListener('click', (e) => {
    const b = e.target.closest('.advsteps__btn');
    if (b && e.detail === 0) s.nudge(+b.dataset.dir);
  });
  return steps;
}

/**
 * Отличается ли что-то от умолчаний — ровно то, что вернёт «Сбросить»:
 * параметры, толщина, прозрачность и цвет линий (относительно цвета
 * индикатора), тип линии, общая прозрачность, сигналы.
 */
export function settingsChanged(d) {
  const def = OVERLAYS[d.cat]?.params ?? [];
  if (def.some((v, i) => (d.params[i] ?? v) !== v)) return true;
  if (d.signals || (d.opacity ?? 1) !== 1) return true;
  if (fillStyles(d).some((st, k) => fillChanged(st, defaultFillStyle(d, k)))) return true;
  return lineStyles(d).some((st, k) => lineChanged(st, defaultLineStyle(d, k)));
}

const typeOf = (id) => LINE_TYPES.find((t) => t.id === id) ?? LINE_TYPES[0];
const lineChanged = (st, base) => st.width !== base.width || st.opacity !== base.opacity
  || st.type !== base.type || st.color.toUpperCase() !== base.color.toUpperCase();
const fillChanged = (st, base) => st.opacity !== base.opacity || st.width !== base.width
  || st.color.toUpperCase() !== base.color.toUpperCase()
  || (st.color2 ?? '').toUpperCase() !== (base.color2 ?? '').toUpperCase();
/* Селекторы и свичи — не Slider-Input, а ячейки в списке редких настроек */
const isCellField = (f) => f?.kind === 'select' || f?.kind === 'bool';

const h = (tag, cls, html = '') => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html) el.innerHTML = html;
  return el;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * bodyEl — прокручиваемое тело шторки; frameEl — тулбар (для меню типа
 * цены); catalog — Map id → запись каталога;
 * hasSignals(cat); onChange(d, 'params' | 'style' | 'signals');
 * onScrub(on); onEdit(on, slider); openColor(d, line, button) — палитра А;
 * openStyle(d, line, cell, label, kind) — шторка стилей Б (src/style-sheet.js),
 * kind 'fill' — заливка (только цвет и прозрачность);
 * variant() — 'a' | 'b'.
 *
 * Вариант Б (Figma Indicator Advanced Settings, 4775:97313): списки ячеек
 * 48 через 24 — параметры (Indicator.Settings: подпись, − поле +, протяжка
 * от точки касания), стили (Indicator.Style: подпись и иконка цвета, типа и
 * прозрачности, тап — шторка стилей), редкие — тип цены и сигналы одним
 * списком. Вариант А — прежняя форма (Slider-Input со степперами рядом,
 * толщина полосой, тип и цвет кнопками) — оставлен для сравнения.
 */
export function initAdvForm({ bodyEl, frameEl, catalog, hasSignals, onChange, onScrub, onEdit, openColor, openStyle, variant = () => 'a' }) {
  let about = null;      // длинные описания грузятся при первом открытии
  let cur = null;        // { d, key, params: [{ s, i }], widths: [s], … }
  let menuEl = null;
  let picking = null;    // строка линии, где открыт выбор типа

  function loadAbout() {
    if (about) return;
    about = {};
    import('./about.js').then((m) => { about = m.ABOUT; if (cur) renderAbout(cur.d); });
  }

  const slider = (opts) => new SliderInput({ onScrub, onEdit, ...opts });
  const button = (cls, label, html = '') => {
    const b = h('button', cls, html);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    return b;
  };

  function build(d) {
    loadAbout();
    closeMenu();
    closePicker();
    stopRepeat();
    const set = SETTINGS[d.cat] ?? { fields: [] };
    const styles = lineStyles(d);
    if (cur?.d.id !== d.id) bodyEl.scrollTop = 0;   // другой индикатор — с начала
    const b = variant() === 'b';
    cur = { d, key: keyOf(d), params: [], widths: [], colors: [], kinds: [], rows: [], styleRows: [], fills: [], selects: [], bools: [], deps: [], signals: null };
    bodyEl.textContent = '';
    const form = h('div', `advform${b ? ' is-b' : ''}`);
    if (b) { buildB(d, set, styles, form); return; }

    // ── параметры: полоса и степперы − / + (3707:28861) ──
    const main = h('div', 'advgroup');
    set.fields.forEach((f, i) => {
      if (!f || isCellField(f)) return;
      const s = slider({
        label: f.label, min: f.min, max: f.max, smax: f.smax, step: f.step, value: d.params[i],
        onChange(v) {
          d.params[i] = v;
          if (i === 0 && f.kind === 'int' && !f.shift) d.period = v;
          onChange(d, 'params');
        },
      });
      const row = h('div', 'advparam');
      row.append(s.el, steppers(s, f.label));
      if (f.br) row.classList.add('is-br');
      main.append(row);
      cur.params.push({ s, i, row });
    });
    if (main.childElementCount) form.append(main);

    // ── стили: толщина, тип и цвет каждой линии (3707:28875) ──
    const look = h('div', 'advgroup advlook');
    const names = set.lines ?? [];
    (set.noLines ? [] : styles).forEach((st, k) => {
      const row = h('div', 'advline');
      // трендовые: «Нисходящий тренд», «Восходящий тренд» — без «Линия «…»»
      const label = set.lineLabels?.[k] ?? (styles.length > 1 ? `Линия «${names[k] ?? k + 1}»` : 'Линия');
      const s = slider({
        label, ...WIDTH, value: st.width, input: false,
        onChange(v) { lineStyles(d)[k].width = v; onChange(d, 'style'); },
      });
      const btns = h('div', 'advline__btns');
      const kind = button('advline__btn', `Тип: ${label.toLowerCase()}`);
      kind.addEventListener('click', () => openPicker(d, k, row));
      const c = button('advline__btn', `Цвет: ${label.toLowerCase()}`);
      c.addEventListener('click', () => openColor(d, k, c));
      btns.append(kind, c);
      row.append(s.el, btns);
      look.append(row);
      cur.widths.push(s);
      cur.kinds.push(kind);
      cur.colors.push(c);
      cur.rows.push(row);
    });
    form.append(look);

    // ── редкие: селекторы, свичи, сигналы — отдельными ячейками через 8 ──
    const cells = h('div', 'advcells');
    rareCells(d, set, cells);
    if (cells.childElementCount) form.append(cells);

    // ── описание под названием индикатора ──
    const desc = h('div', 'advgroup advabout');
    form.append(desc);
    cur.about = desc;
    bodyEl.append(form);
    renderAbout(d);
    sync(d);
  }

  /** Вариант Б: списки ячеек (Figma Settings: max open, 4775:98780). */
  function buildB(d, set, styles, form) {
    // ── параметры: Indicator.Settings, разрыв br — новый список ──
    let list = null;
    const paramRow = (f, i) => {
      const s = slider({
        label: f.label, min: f.min, max: f.max, smax: f.smax, step: f.step, value: d.params[i], cell: true,
        signed: !!f.signed,
        onChange(v) {
          d.params[i] = v;
          if (i === 0 && f.kind === 'int' && !f.shift) d.period = v;
          onChange(d, 'params');
        },
      });
      const row = h('div', 'advrow');
      row.append(s.el);
      cur.params.push({ s, i, row });
      return row;
    };
    set.fields.forEach((f, i) => {
      // поле при свиче (showIf) — в списке своего свича, ниже
      if (!f || isCellField(f) || f.showIf != null) return;
      if (!list || f.br) { list = h('div', 'advlist2'); form.append(list); }
      list.append(paramRow(f, i));
    });
    // Свич own — своим списком после полей, его поля (showIf) — под ним и
    // только когда он включён: пока выключен, они на линию не влияют
    // (EVWMA: «Использовать константу» → «Константа»)
    set.fields.forEach((f, i) => {
      if (f?.kind !== 'bool' || !f.own) return;
      const box = h('div', 'advlist2');
      const l = h('label', 'advcell', `<span class="advcell__label">${esc(f.label)}</span><input type="checkbox" class="switch">`);
      const sw = l.querySelector('input');
      box.append(l);
      const deps = set.fields.map((g, j) => (g?.showIf === i ? paramRow(g, j) : null)).filter(Boolean);
      box.append(...deps);
      for (const row of deps) cur.deps.push({ row, i });
      sw.addEventListener('change', () => {
        d.params[i] = sw.checked;
        for (const row of deps) row.hidden = !sw.checked;
        onChange(d, 'params');
      });
      cur.bools.push({ sw, i });
      form.append(box);
    });

    // ── стили: Indicator.Style — строки как поля стиля у Финама (styleRows):
    // у каналов «Середина» и «Границы», у конверта и уровней — «Линии»;
    // строка правит все свои линии. У фракталов линий нет ──
    const look = h('div', 'advlist2');
    for (const { label, idx } of styleRows(d.cat, styles.length)) {
      const row = h('div', 'advrow');
      const cell = h('button', 'stylecell', `<span class="stylecell__label">${esc(label)}</span><span class="stylecell__icon"></span>`);
      cell.type = 'button';
      cell.setAttribute('aria-label', `Стиль: ${label.toLowerCase()}`);
      cell.addEventListener('click', () => openStyle(d, idx, cell, label));
      row.append(cell);
      look.append(row);
      cur.styleRows.push({ icon: cell.querySelector('.stylecell__icon'), row, idx });
    }
    // заливки и значки (облако Ишимоку, фракталы) — те же ячейки стиля, в
    // шторке только цвет и прозрачность
    (set.fills ?? []).forEach(({ label }, k) => {
      const row = h('div', 'advrow');
      const cell = h('button', 'stylecell', `<span class="stylecell__label">${esc(label)}</span><span class="stylecell__icon"></span>`);
      cell.type = 'button';
      cell.setAttribute('aria-label', `Заливка: ${label.toLowerCase()}`);
      cell.addEventListener('click', () => openStyle(d, k, cell, label, 'fill'));
      row.append(cell);
      look.append(row);
      cur.fills.push({ icon: cell.querySelector('.stylecell__icon'), row });
    });
    // заливка не в конце, а после строки fillAt (MACD Histogram: «Сигнальная
    // линия», «Заливка», «Нулевая линия» — как в макете)
    if (set.fillAt != null && cur.fills.length) {
      const ref = cur.styleRows[set.fillAt]?.row ?? null;
      for (const { row } of cur.fills) look.insertBefore(row, ref);
    }
    form.append(look);

    // ── редкие: селекторы (тип цены, тип MA…), свичи и сигналы — одним списком ──
    const cells = h('div', 'advcells is-list');
    rareCells(d, set, cells, true);
    if (cells.childElementCount) form.append(cells);

    const desc = h('div', 'advgroup advabout');
    form.append(desc);
    cur.about = desc;
    bodyEl.append(form);
    renderAbout(d);
    sync(d);
  }

  /** Ячейки редких настроек: селектор на каждое поле select (подпись,
      значение и стрелки — как «Тип цены» в макете), свич на bool и
      «Сигналы», если они есть у индикатора. */
  function rareCells(d, set, cells, skipOwn = false) {
    set.fields.forEach((f, i) => {
      if (skipOwn && f?.own) return;   // Б: свич со своими полями — отдельным списком (buildB)
      if (f?.kind === 'select') {
        const btn = h('button', 'advcell',
          `<span class="advcell__label">${esc(f.label)}</span><span class="advcell__pick"><span class="advcell__value"></span>${ICONS['chevron-up-down']}</span>`);
        btn.type = 'button';
        btn.addEventListener('click', () => openSelect(btn, d, i, f.options));
        cells.append(btn);
        cur.selects.push({ cell: btn, el: btn.querySelector('.advcell__value'), i });
      } else if (f?.kind === 'bool') {
        const l = h('label', 'advcell', `<span class="advcell__label">${esc(f.label)}</span><input type="checkbox" class="switch">`);
        const sw = l.querySelector('input');
        sw.addEventListener('change', () => { d.params[i] = sw.checked; onChange(d, 'params'); });
        cells.append(l);
        cur.bools.push({ sw, i });
      }
    });
    if (hasSignals(d.cat)) {
      const l = h('label', 'advcell',
        `<span class="advcell__label">Сигналы${ICONS.signal}</span><input type="checkbox" class="switch">`);
      const sw = l.querySelector('input');
      sw.addEventListener('change', () => { d.signals = sw.checked; onChange(d, 'signals'); });
      cells.append(l);
      cur.signals = sw;
    }
  }

  const keyOf = (d) => `${d.id}:${lineStyles(d).length}:${variant()}`;

  function renderAbout(d) {
    const text = about?.[d.cat] || catalog.get(d.cat)?.desc || '';
    cur.about.innerHTML = `<div class="advbody__title">${esc(catalog.get(d.cat)?.title ?? d.kind)}</div>`
      + text.split('\n').filter(Boolean).map((p) => `<p class="advbody__text">${esc(p)}</p>`).join('');
  }

  /** Значения в уже построенной форме — без пересборки (полоса может быть под пальцем). */
  function sync(d) {
    for (const { s, i } of cur.params) if (!s.drag) s.setValue(d.params[i]);
    const styles = lineStyles(d);
    cur.widths.forEach((s, k) => { if (!s.drag) s.setValue(styles[k].width); });
    cur.colors.forEach((c, k) => {
      // у одной линии кнопка — как в тулбаре; прозрачность — общая и своя
      c.innerHTML = colorIcon([styles[k].color], (d.opacity ?? 1) * styles[k].opacity);
    });
    // Б: иконка стиля — цвет, прозрачность пополам и тип линии кольцом (по
    // первой линии строки)
    for (const { icon, idx } of cur.styleRows) {
      const st = styles[idx[0]];
      icon.innerHTML = styleIcon([st.color], (d.opacity ?? 1) * st.opacity, st.type);
    }
    // тип — иконкой цвета линии, как в макете
    cur.kinds.forEach((b, k) => {
      b.innerHTML = ICONS[typeOf(styles[k].type).icon];
      b.style.color = styles[k].color;
    });
    const fills = fillStyles(d);
    // пара (столбцы MACD Histogram) — иконка градиентом рост → падение
    cur.fills.forEach(({ icon }, k) => { icon.innerHTML = styleIcon([fills[k].color, fills[k].color2 ?? fills[k].color], fills[k].opacity); });
    for (const { el, i } of cur.selects) el.textContent = String(d.params[i]).toUpperCase();
    for (const { sw, i } of cur.bools) sw.checked = !!d.params[i];
    for (const { row, i } of cur.deps) row.hidden = !d.params[i];
    if (cur.signals) cur.signals.checked = !!d.signals;

    // точки у полей, отличных от умолчаний
    const def = OVERLAYS[d.cat]?.params ?? [];
    for (const { s, i, row } of cur.params) row.classList.toggle('is-changed', d.params[i] !== def[i]);
    cur.rows.forEach((row, k) => row.classList.toggle('is-changed', lineChanged(styles[k], defaultLineStyle(d, k))));
    for (const { row, idx } of cur.styleRows) {
      row.classList.toggle('is-changed', idx.some((k) => lineChanged(styles[k], defaultLineStyle(d, k))));
    }
    cur.fills.forEach(({ row }, k) => row.classList.toggle('is-changed', fillChanged(fills[k], defaultFillStyle(d, k))));
    for (const { cell, i } of cur.selects) cell.classList.toggle('is-changed', d.params[i] !== def[i]);
    for (const { sw, i } of cur.bools) sw.closest('.advcell').classList.toggle('is-changed', d.params[i] !== def[i]);
    if (cur.signals) cur.signals.closest('.advcell').classList.toggle('is-changed', !!d.signals);
  }

  /** Перестроить под индикатор или только обновить значения. */
  function render(d) {
    if (!cur || cur.key !== keyOf(d) || !bodyEl.contains(cur.about)) build(d);
    else { cur.d = d; sync(d); }
  }

  /* ── Тип линии: три варианта на месте строки (3707:29643) ─── */
  function openPicker(d, k, row) {
    closePicker();
    const pick = h('div', 'advpick');
    pick.setAttribute('role', 'radiogroup');
    pick.setAttribute('aria-label', 'Тип линии');
    const now = lineStyles(d)[k].type;
    for (const t of LINE_TYPES) {
      const b = button('advpick__btn', t.label, ICONS[t.icon]);
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(t.id === now));
      b.addEventListener('click', () => {
        const st = lineStyles(d)[k];
        if (st.type !== t.id) { st.type = t.id; tick(); onChange(d, 'style'); }
        closePicker();
      });
      pick.append(b);
    }
    row.append(pick);
    row.classList.add('is-picking');
    picking = row;
    document.addEventListener('pointerdown', outsidePicker, true);
  }
  // тап мимо вариантов — выбор закрывается, тип прежний
  function outsidePicker(e) {
    if (picking && !picking.querySelector('.advpick')?.contains(e.target)) closePicker();
  }
  function closePicker() {
    document.removeEventListener('pointerdown', outsidePicker, true);
    if (!picking) return;
    picking.querySelector('.advpick')?.remove();
    picking.classList.remove('is-picking');
    picking = null;
  }

  /* ── Селектор (тип цены, тип MA…): меню под ячейкой (Figma Context menu → selectable) ── */
  function openSelect(cell, d, i, options) {
    closeMenu();
    menuEl = ctxMenu('advmenu');
    const list = menuList(menuEl);
    for (const p of options) {
      // галочка выбора — слева, у остальных пункт держит её пустой слот
      const b = h('button', '', `<i class="menu__check">${d.params[i] === p ? ICONS.check : ''}</i><span>${p.toUpperCase()}</span>`);
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(d.params[i] === p));
      b.addEventListener('click', () => {
        if (d.params[i] !== p) { d.params[i] = p; onChange(d, 'params'); }
        closeMenu();
      });
      list.append(b);
    }
    frameEl.append(menuEl);
    // вырастает из значения со стрелками (pop-up button), как меню корзины:
    // источник — значение на всю высоту ячейки, меню поверх него по правому
    // краю ячейки, подпись «Тип цены» остаётся видна; вниз, не влезает — вверх
    const pick = cell.querySelector('.advcell__pick');
    const cr = cell.getBoundingClientRect();
    const pr = pick.getBoundingClientRect();
    openCtxMenu(menuEl, {
      button: pick, from: new DOMRect(pr.left, cr.top, pr.width, cr.height),
      inset: cr.right - pr.right, direction: 'bottom', anchor: 'end', margin: 8,
    });
    document.addEventListener('pointerdown', outside, true);
  }
  function outside(e) {
    if (menuEl && !menuEl.contains(e.target)) {
      closeMenu();
      e.stopPropagation();
    }
  }
  function closeMenu() {
    document.removeEventListener('pointerdown', outside, true);
    if (!menuEl) return;
    // сворачивается в ячейку и только потом уходит из DOM (--bloom-out 200)
    const el = menuEl;
    menuEl = null;
    closeCtxMenu(el);
    setTimeout(() => el.remove(), 200);
  }

  const close = () => { closeMenu(); closePicker(); stopRepeat(); };
  return { render, sync, closeMenu: close };
}
