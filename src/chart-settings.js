/**
 * Настройки графика (Figma Chart settings, 6143:340273) — шторка по кнопке
 * с шестерёнкой: в панели над графиком и в нижнем тулбаре fullscreen.
 *
 * Сверху вниз: «Тип графика» (меню из значения со стрелками), стиль ряда,
 * «Общие настройки», «Торговля», «Отступ справа»; внизу — «Сбросить».
 * Стиль ряда зависит от типа. У свечей — как в макете: Рост / Падение /
 * Нейтральная (Indicator.Style → шторка стилей: цвет и прозрачность) и
 * «Граница свечей». У линейного графика в макете своего экрана нет — по
 * образцу свечей одна ячейка «Линия» с полным стилем линии: цвет,
 * прозрачность, толщина и тип.
 *
 * Что уже рисует график (chart.look): цвета, линия цены, объём, сетка,
 * открытые позиции, отступ справа. «Закрепить меню у перекрестия» —
 * поведение баббла в Tracking mode (src/app.js, onPin). Граница свечей,
 * панель навигации, логарифмическая шкала и активные заявки пока только
 * помнят состояние.
 *
 * «Отступ справа» — в свечах, как rightOffset у графиков TradingView
 * (Lightweight Charts, Charting Library): пустых шагов свечи за последней.
 * Ячейка — тот же Slider-Input, что у параметров индикатора Б: степперы,
 * протяжка, режим точности и ввод с клавиатуры. Ввод не ограничен сверху
 * (RIGHT_MAX — только защита от опечатки), предел ставит сам график:
 * не больше 90 % ширины (src/chart.js, rightGap).
 */

import { ICONS, styleIcon } from './icons.js';
import { DS } from './tokens.js';
import { ctxMenu, menuList, openCtxMenu, closeCtxMenu } from './menu.js';
import { tick } from './haptics.js';
import { SliderInput } from './slider-input.js';

const CLOSE_PX = 80;      // смахнули вниз дальше — закрыть
const FLICK = 0.5;        // px/мс — бросок вниз закрывает и короче

/* Типы, которые график умеет рисовать; подписи — как в ячейке макета */
const TYPES = [
  { id: 'candles', label: 'Свечи' },
  { id: 'line', label: 'Линия' },
];

/* Цвета по умолчанию — те же роли DS, что у графика (src/chart.js, C) */
const BASE = {
  up: DS['bg-positive-default'],     // data/graph/grow
  down: DS['bg-negative-default'],   // data/graph/fall
  flat: DS['text-base-tertiary'],
  line: DS['text-base-default'],     // data/graph/default
};

const DEFAULTS = {
  border: false, priceLine: true, volume: true, nav: false, pin: true,
  grid: true, log: false, positions: true, orders: true,
};
const RIGHT_MAX = 9999;
const KB_GAP = 24;        // поле над клавиатурой — как в настройках индикатора

/* Свичи по группам — в порядке макета; look — ключ в chart.look */
const GENERAL = [
  ['priceLine', 'Линия цены', 'priceLine'],
  ['volume', 'Объём торгов', 'volume'],
  ['nav', 'Панель навигации'],
  ['pin', 'Закрепить меню у перекрестия'],
  ['grid', 'Сетка', 'grid'],
  ['log', 'Логарифмическая шкала', 'log'],   // в этом прототипе шкала уже логарифмическая по свичу (chart.look.log)
];
const TRADING = [
  ['positions', 'Открытые позиции', 'positions'],
  ['orders', 'Активные заявки'],
  // выключен — результат позиции на графике в рублях (сокращённо, у
  // выделенной — полностью), включён — в процентах (src/trade.js)
  ['pnlPct', 'PnL позиции в %', 'pnlPct'],
];

const h = (tag, cls, html = '') => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html) el.innerHTML = html;
  return el;
};

/**
 * root — экран (#screen); chart — график (тип и look); styleSheet — шторка
 * стилей (src/style-sheet.js); onType(type) — тип сменили здесь (иконки
 * кнопок типа); onPin(on) — «Закрепить меню у перекрестия»; kbTop() — верх
 * клавиатуры в координатах окна, пока вводят отступ (своя на компьютере,
 * системная на телефоне).
 */
export function initChartSettings({ root, chart, styleSheet, onType, onPin, kbTop }) {
  const LOOK0 = { ...chart.look };
  const state = { ...DEFAULTS };

  const wrap = h('div', 'chartset');
  wrap.setAttribute('aria-hidden', 'true');
  const catcher = h('div', 'chartset__catch');
  const panel = h('div', 'chartset__panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Настройки графика');
  wrap.append(catcher, panel);

  // ── Navbar → Add indicator: место Grabber 12 и ряд 48 ──
  const nav = h('div', 'chartset__nav', '<span class="chartset__title">Настройки графика</span>');
  const close = h('button', 'sheet__close', ICONS.dismiss);
  close.type = 'button';
  close.setAttribute('aria-label', 'Закрыть');
  nav.append(close);

  const body = h('div', 'chartset__body');

  // ── Тип графика: Cell → Base со значением и chevron.up-down ──
  const typeList = h('div', 'advlist');
  const typeCell = h('button', 'advlist__cell chartset__type',
    `<span class="advlist__label">Тип графика</span><span class="advcell__pick"><span class="advlist__value"></span>${ICONS['chevron-up-down']}</span>`);
  typeCell.type = 'button';
  typeList.append(typeCell);

  // ── стиль ряда: у свечей три цвета, у линии одна ячейка ──
  const look = h('div', 'advlist2');
  const styleCell = (key, label) => {
    const b = h('button', 'stylecell', `<span class="stylecell__label">${label}</span><span class="stylecell__icon"></span>`);
    b.type = 'button';
    b.dataset.look = key;
    b.setAttribute('aria-label', `Стиль: ${label.toLowerCase()}`);
    const row = h('div', 'advrow');
    row.append(b);
    return row;
  };
  const candleRows = [styleCell('up', 'Рост'), styleCell('down', 'Падение'), styleCell('flat', 'Нейтральная')];
  const lineRow = styleCell('line', 'Линия');

  const switchCell = (key, label) => {
    const l = h('label', 'advlist__cell chartset__switch', `<span class="advlist__label">${label}</span><input type="checkbox" class="switch">`);
    const sw = l.querySelector('.switch');
    sw.dataset.key = key;
    return l;
  };
  const borderList = h('div', 'advlist');
  borderList.append(switchCell('border', 'Граница свечей'));

  const seriesGroup = h('div', 'chartset__group is-tight');
  seriesGroup.append(typeList, look, borderList);

  const section = (title, items) => {
    const box = h('div', 'chartset__section');
    const list = h('div', 'advlist');
    for (const [key, label] of items) list.append(switchCell(key, label));
    box.append(h('div', 'chartset__head', `<span>${title}</span>`), list);
    return box;
  };

  // ── Отступ справа: Indicator.Settings (6143:340308) — Slider-Input
  // ячейкой: степперы − / + и поле 56 (fit) между ними ──
  const rightList = h('div', 'advlist2');
  const rightRow = h('div', 'advrow');
  const right = new SliderInput({
    label: 'Отступ справа', min: 0, max: RIGHT_MAX, step: 1, value: chart.look.rightBars,
    cell: true, fit: true,
    onChange(v) {
      chart.look.rightBars = v;
      chart.pan = chart.clampPan(chart.pan);
      chart.invalidate();
    },
    onScrub: (on) => onScrub(on),
    onEdit: (on, sl) => onEdit(on, sl),
  });
  rightRow.append(right.el);
  rightList.append(rightRow);

  const commonGroup = h('div', 'chartset__group');
  commonGroup.append(section('Общие настройки', GENERAL), section('Торговля', TRADING), rightList);

  const content = h('div', 'chartset__content');
  content.append(seriesGroup, commonGroup);
  body.append(content);

  // ── Footer: фейд и Action bar — слева пустое место, справа «Сбросить» ──
  const bar = h('div', 'chartset__bar', '<i class="barfade" aria-hidden="true"></i>');
  const resetBtn = h('button', 'tbb__btn', ICONS['arrow-clockwise']);
  resetBtn.type = 'button';
  resetBtn.setAttribute('aria-label', 'Сбросить настройки');
  const g = h('div', 'chartset__barbtn');
  g.append(resetBtn);
  bar.append(g);

  panel.append(nav, body, bar);
  root.append(wrap);

  // ── отрисовка ──
  function colorOf(key) {
    return chart.look[key] ?? BASE[key];
  }
  function render() {
    const isLine = chart.type === 'line';
    typeCell.querySelector('.advlist__value').textContent = TYPES.find((t) => t.id === chart.type)?.label ?? '';
    look.replaceChildren(...(isLine ? [lineRow] : candleRows));
    borderList.hidden = isLine;
    const L = chart.look;
    for (const row of candleRows) {
      const k = row.firstChild.dataset.look;
      row.querySelector('.stylecell__icon').innerHTML = styleIcon([colorOf(k)], L[`${k}A`]);
    }
    lineRow.querySelector('.stylecell__icon').innerHTML = styleIcon([colorOf('line')], L.lineA, L.lineType);
    for (const sw of panel.querySelectorAll('.switch')) sw.checked = !!state[sw.dataset.key];
    right.setValue(chart.look.rightBars);
  }

  // ── тип графика: меню из значения ──
  let menuEl = null;
  function openTypeMenu() {
    closeMenu();
    menuEl = ctxMenu('advmenu');
    const list = menuList(menuEl);
    for (const t of TYPES) {
      const on = t.id === chart.type;
      const b = h('button', '', `<i class="menu__check">${on ? ICONS.check : ''}</i><span>${t.label}</span>`);
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(on));
      b.addEventListener('click', () => {
        if (t.id !== chart.type) {
          tick();
          chart.type = t.id;
          chart.invalidate();
          onType?.(t.id);
          render();
        }
        closeMenu();
      });
      list.append(b);
    }
    wrap.append(menuEl);
    const pick = typeCell.querySelector('.advcell__pick');
    const cr = typeCell.getBoundingClientRect();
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
    const el = menuEl;
    menuEl = null;
    closeCtxMenu(el);
    setTimeout(() => el.remove(), 200);
  }
  typeCell.addEventListener('click', openTypeMenu);

  // ── стиль: шторка стилей поверх настроек ──
  /* Над палитрой — ряд наборов с одним цветом: цветом по умолчанию
     (StyleSheet, 6145:351874). Он адаптивный — токен data/graph/* с разными
     значениями в темах, — поэтому выбранным храним null, а не hex */
  const changed = () => { chart.invalidate(); render(); };
  function styleTarget(key, title) {
    const L = chart.look;
    const base = { title, sets: [[BASE[key]]], spread: (set) => set };
    if (key === 'line') {
      return {
        ...base,
        read: () => ({ color: colorOf('line'), colors: [colorOf('line')], opacity: L.lineA, width: L.lineW, type: L.lineType }),
        setColor(c) { L.line = c; changed(); },
        setSet() { L.line = null; changed(); },
        setOpacity(v) { L.lineA = v; changed(); },
        setWidth(w) { L.lineW = w; changed(); },
        setType(t) { L.lineType = t; changed(); },
      };
    }
    // цвет свечи — только палитра и прозрачность, как у заливки
    return {
      ...base,
      fill: true,
      read: () => ({ color: colorOf(key), colors: [colorOf(key)], opacity: L[`${key}A`] }),
      setColor(c) { L[key] = c; changed(); },
      setSet() { L[key] = null; changed(); },
      setOpacity(v) { L[`${key}A`] = v; changed(); },
    };
  }
  look.addEventListener('click', (e) => {
    const b = e.target.closest('.stylecell');
    if (!b) return;
    styleSheet.open(styleTarget(b.dataset.look, b.querySelector('.stylecell__label').textContent));
  });

  // ── свичи ──
  panel.addEventListener('change', (e) => {
    const sw = e.target.closest('.switch');
    if (!sw) return;
    const key = sw.dataset.key;
    state[key] = sw.checked;
    tick();
    const lookKey = [...GENERAL, ...TRADING].find(([k]) => k === key)?.[2];
    if (lookKey) { chart.look[lookKey] = sw.checked; chart.invalidate(); }
    if (key === 'pin') onPin?.(sw.checked);
  });

  // ── отступ справа: скраб и ввод ──
  // точный режим — шторка пропадает целиком, видно, как сдвигается график
  // (styles.css, .chartset.is-scrubbing); прокрутку возвращаем на место
  let scrubTop = 0;
  function onScrub(on) {
    if (on) scrubTop = body.scrollTop;
    wrap.classList.toggle('is-scrubbing', on);
    if (!on) body.scrollTop = scrubTop;
  }
  // ввод: поле встаёт в KB_GAP над клавиатурой — под ним запас высотой
  // с клавиатуру (--kb), иначе ячейке внизу некуда подняться
  let kbTimer = 0;
  function onEdit(on, sl) {
    clearTimeout(kbTimer);
    if (!on) { panel.style.removeProperty('--kb'); return; }
    const lift = () => {
      const top = kbTop?.();
      if (top == null) return;
      panel.style.setProperty('--kb', `${Math.max(0, panel.getBoundingClientRect().bottom - top)}px`);
      const over = sl.el.getBoundingClientRect().bottom - (top - KB_GAP);
      if (over > 0) body.scrollTo({ top: body.scrollTop + over, behavior: 'smooth' });
    };
    // клавиатура выезжает — сверяемся, когда встала
    kbTimer = setTimeout(lift, 320);
  }

  // ── сброс: всё, кроме типа графика ──
  resetBtn.addEventListener('click', () => {
    const pin = state.pin;
    Object.assign(state, DEFAULTS);
    Object.assign(chart.look, LOOK0);
    chart.invalidate();
    if (pin !== state.pin) onPin?.(state.pin);
    tick();
    render();
  });

  render();   // свичи в DOM — сразу в своём состоянии, не только после open()

  // ── открыть / закрыть ──
  const isOpen = () => wrap.classList.contains('is-open');
  function open() {
    render();
    body.scrollTop = 0;
    panel.style.transform = '';
    wrap.classList.add('is-open');
    wrap.setAttribute('aria-hidden', 'false');
  }
  function hide() {
    if (!isOpen()) return;
    closeMenu();
    styleSheet.close();
    wrap.classList.remove('is-open');
    wrap.setAttribute('aria-hidden', 'true');
    panel.style.transform = '';
  }
  close.addEventListener('click', hide);
  catcher.addEventListener('pointerdown', (e) => { e.preventDefault(); hide(); });

  // смахнуть вниз: окно едет за пальцем, дальше CLOSE_PX или броском — закрыть
  let swipe = null;
  panel.addEventListener('pointerdown', (e) => {
    if (menuEl) return;
    // содержимое прокручено — смахивают за шапку или долистав до верха
    if (body.scrollTop > 0 && !nav.contains(e.target)) return;
    swipe = { id: e.pointerId, y0: e.clientY, y: e.clientY, t: performance.now(), v: 0, active: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dy = e.clientY - swipe.y0;
    if (!swipe.active) {
      if (dy < 8) { if (dy < -8) swipe = null; return; }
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
    const s = swipe;
    swipe = null;
    if (!s.active) return;
    panel.classList.remove('is-dragging');
    // клик от этого же касания не должен переключить свич
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    panel.addEventListener('click', swallow, true);
    setTimeout(() => panel.removeEventListener('click', swallow, true), 300);
    if (s.y - s.y0 > CLOSE_PX || s.v > FLICK) hide();
    else panel.style.transform = '';
  };
  window.addEventListener('pointerup', endSwipe);
  window.addEventListener('pointercancel', endSwipe);

  return {
    open,
    close: hide,
    isOpen,
    get pinned() { return state.pin; },
  };
}
