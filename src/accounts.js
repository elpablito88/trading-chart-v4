/**
 * Смена счёта в fullscreen (Chart.FullScreen.Account, 6129:344312).
 *
 * Шторка открывается из шапки (бейдж счёта) и с плашки счёта на странице
 * «торговля» нижнего тулбара. Два режима одной шторки:
 *
 * — выбор (StyleSheet, 6129:345537): окно у низа экрана с полями 8, как
 *   шторка стилей; тап по счёту выбирает его и закрывает шторку. Под списком
 *   — «Управление счетами».
 * — настройка (6130:357892): шторка вырастает на всю высоту, без полей и
 *   рамки, фон темнее. У счёта — скрыть (глаз), сделать счётом по умолчанию
 *   (звезда, он один) и ручка ≡: за неё счёт перетаскивают. Внизу —
 *   «Показать скрытые» (переключатель) и ✓ — сохранить и закрыть. ✕ и
 *   смахивание правки отменяют.
 *
 * Счёт по умолчанию — значок со звездой: кошелёк акцентным цветом, у ИИС —
 * своя цветная версия; в поле выбора (бейдж шапки, плашка тулбара) — те же
 * значки монохромные. Его подставит форма заявки (в прототипе её нет —
 * только состояние). Значки — из design.md (src/icons-ds.js).
 * Состояния ячейки — Mobile / Account.List.Cell (6130:359628): default,
 * drag, hidden.
 */

import { ICONS } from './icons.js';
import { tick } from './haptics.js';

/* Счета из макета (Account.List.Mobile) и два скрытых для демонстрации —
   обычно скрывают счета с нулевым балансом */
export const ACCOUNTS = [
  { id: 'kub', name: 'Кубышка', num: '15185R7A8U', value: 2560000, profit: 19285.91 },
  { id: 'klf', name: 'КЛФ-423953', num: '76184t0', value: 76123012.98, profit: 493920.4 },
  { id: 'iis', name: 'Инвестиционный счёт', num: '151185RI112B', value: 5983450, profit: -895.5, iis: true },
  { id: 'main', name: 'Мой основной счёт', num: 'B0389/B0389', value: 928711.35, profit: 515.45 },
  { id: 'old', name: 'Старый брокерский', num: 'КЛФ-208117', value: 0, profit: 0, hidden: true },
  { id: 'trip', name: 'Копилка на отпуск', num: '40517Q2D9', value: 12.4, profit: -0.35, hidden: true },
];

const CLOSE_PX = 80;      // смахнули вниз дальше — закрыть
const FLICK = 0.5;        // px/мс — бросок вниз закрывает и короче
const HOLD = 120;         // выбор виден, прежде чем шторка уедет (как SHEET_HOLD)

const h = (tag, cls, html = '') => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html) el.innerHTML = html;
  return el;
};

/* Суммы в счетах набраны с пробелом между разрядами (Account item /
   Estimate) — в отличие от цен на графике */
const NBSP = ' ';
function money(v) {
  const [int, frac] = Math.abs(v).toFixed(2).split('.');
  return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP)},${frac}`;
}

/**
 * root — экран (#screen); onChange(account, icon) — выбран другой счёт или
 * сменился значок выбранного (стал или перестал быть счётом по умолчанию):
 * icon — ключ монохромного значка для поля выбора; notice(text) — тост.
 */
export function initAccounts({ root, onChange, notice }) {
  const byId = new Map(ACCOUNTS.map((a) => [a.id, a]));
  // сохранённое состояние: порядок, скрытые, по умолчанию, выбранный
  const state = {
    order: ACCOUNTS.map((a) => a.id),
    hidden: new Set(ACCOUNTS.filter((a) => a.hidden).map((a) => a.id)),
    def: 'main',
    selected: 'klf',
  };
  let draft = null;       // правки в режиме настройки до ✓
  let manage = false;

  const wrap = h('div', 'acctsheet');
  wrap.setAttribute('aria-hidden', 'true');
  const catcher = h('div', 'acctsheet__catch');
  const panel = h('div', 'acctsheet__panel');
  panel.setAttribute('role', 'dialog');
  wrap.append(catcher, panel);

  // ── навбар: Grabber и ряд 48 — заголовок по центру, ✕ справа ──
  const nav = h('div', 'acctsheet__nav',
    '<span class="acctsheet__grabber" aria-hidden="true"></span><span class="acctsheet__title"></span>');
  const close = h('button', 'sheet__close', ICONS.dismiss);
  close.type = 'button';
  close.setAttribute('aria-label', 'Закрыть');
  nav.append(close);
  const titleEl = nav.querySelector('.acctsheet__title');

  const body = h('div', 'acctsheet__body');
  const list = h('div', 'acctlist');
  body.append(list);

  // ── футер выбора: Button XS Ghost с иконкой слева ──
  const foot = h('div', 'acctsheet__foot');
  const manageBtn = h('button', 'acctsheet__xs',
    `<span class="acctsheet__xsicon">${ICONS['slider-horizontal']}</span><span>Управление счетами</span>`);
  manageBtn.type = 'button';
  foot.append(manageBtn);

  // ── футер настройки (Footer 3 groups): фейд, «Показать скрытые» и ✓ ──
  const bar = h('div', 'acctbar', '<div class="barfade"></div>');
  const hiddenBtn = h('button', 'acctbar__ghost');
  hiddenBtn.type = 'button';
  const saveBtn = h('button', 'tbb__btn is-primary', ICONS.check);
  saveBtn.type = 'button';
  saveBtn.setAttribute('aria-label', 'Сохранить');
  const g1 = h('div', 'acctbar__group');
  const g2 = h('div', 'acctbar__group');
  g1.append(hiddenBtn);
  g2.append(saveBtn);
  bar.append(g1, g2);

  panel.append(nav, body, foot, bar);
  root.append(wrap);

  // ── ячейка ──
  // в списке ИИС цветной (individual-invest.account*.colored), кошелёк
  // по умолчанию красится CSS
  function iconOf(a, def) {
    const fav = a.id === def;
    if (a.iis) return ICONS[fav ? 'iis-favorite-colored' : 'iis-colored'];
    return ICONS[fav ? 'wallet-star' : 'wallet'];
  }
  // в поле выбора — монохромные (individual-invest.favorite.account и др.)
  function fieldIcon(a) {
    const fav = a.id === state.def;
    return a.iis ? (fav ? 'iis-favorite' : 'iis') : (fav ? 'wallet-star' : 'wallet');
  }
  const changed = () => { const a = byId.get(state.selected); onChange?.(a, fieldIcon(a)); };
  function cell(a, { def, hidden, edit }) {
    const el = h(edit ? 'div' : 'button', 'acctcell');
    el.dataset.id = a.id;
    if (!edit) {
      el.type = 'button';
      el.setAttribute('role', 'option');
      el.setAttribute('aria-selected', String(a.id === state.selected));
    }
    el.classList.toggle('is-edit', edit);
    el.classList.toggle('is-hidden', hidden);
    el.classList.toggle('is-default', a.id === def);
    el.classList.toggle('is-iis', !!a.iis);
    const sign = a.profit > 0 ? '+' : a.profit < 0 ? '–' : '';
    const tone = a.profit > 0 ? 'is-pos' : a.profit < 0 ? 'is-neg' : '';
    el.innerHTML =
      `<span class="acctcell__icon">${iconOf(a, def)}</span>` +
      '<span class="acctcell__main">' +
        `<span class="acctcell__name">${a.name}</span>` +
        `<span class="acctcell__num">${a.num}</span>` +
      '</span>' +
      '<span class="acctcell__sum">' +
        `<span class="acctcell__value tnum"><span>${money(a.value)}</span><span>₽</span></span>` +
        `<span class="acctcell__profit tnum ${tone}">${sign ? `<span class="acctcell__sign">${sign}</span>` : ''}<span>${money(a.profit)}</span><span>₽</span></span>` +
      '</span>';
    if (edit) {
      const acts = h('span', 'acctcell__acts');
      acts.innerHTML =
        `<button class="acctcell__act" type="button" data-act="hide" aria-label="${hidden ? 'Показывать' : 'Скрыть'}" aria-pressed="${hidden}">${ICONS[hidden ? 'eye-slash' : 'eye']}</button>` +
        `<button class="acctcell__act${a.id === def ? ' is-on' : ''}" type="button" data-act="fav" aria-label="Счёт по умолчанию" aria-pressed="${a.id === def}">${ICONS[a.id === def ? 'star-filled' : 'star']}</button>` +
        `<span class="acctcell__act is-drag" data-act="drag" aria-label="Перетащить">${ICONS['drag-handle']}</span>`;
      el.append(acts);
    }
    return el;
  }

  function render() {
    if (manage) {
      const rows = draft.order
        .filter((id) => draft.showHidden || !draft.hidden.has(id) || draft.justHidden.has(id))
        .map((id) => cell(byId.get(id), { def: draft.def, hidden: draft.hidden.has(id), edit: true }));
      list.replaceChildren(...rows);
      hiddenBtn.textContent = draft.showHidden ? 'Не показывать скрытые' : 'Показать скрытые';
      hiddenBtn.setAttribute('aria-pressed', String(draft.showHidden));
    } else {
      const rows = state.order
        .filter((id) => !state.hidden.has(id))
        .map((id) => cell(byId.get(id), { def: state.def, hidden: false, edit: false }));
      list.replaceChildren(...rows);
    }
    list.setAttribute('role', manage ? 'list' : 'listbox');
    titleEl.textContent = manage ? 'Настройка счетов' : 'Выберите счёт';
  }

  const isOpen = () => wrap.classList.contains('is-open');

  function open() {
    // всегда с режима выбора — без анимации перехода
    manage = false;
    draft = null;
    panel.classList.add('is-instant');
    wrap.classList.remove('is-manage');
    panel.style.top = '';
    render();
    body.scrollTop = 0;
    panel.style.transform = '';
    void panel.offsetWidth;
    panel.classList.remove('is-instant');
    wrap.classList.add('is-open');
    wrap.setAttribute('aria-hidden', 'false');
  }

  function hide() {
    if (!isOpen()) return;
    endDrag(true);
    wrap.classList.remove('is-open');
    wrap.setAttribute('aria-hidden', 'true');
    panel.style.transform = '';
  }

  /* В режим настройки: окно растёт до полной высоты. top у окна выбора —
     auto, переход от него не анимируется, поэтому сначала фиксируем его
     текущее место в px, затем ставим класс — top, поля и радиусы едут. */
  function enterManage() {
    draft = {
      order: [...state.order],
      hidden: new Set(state.hidden),
      def: state.def,
      showHidden: false,
      justHidden: new Set(),   // скрыли сейчас — остаются в списке до ✓
    };
    manage = true;
    panel.classList.add('is-instant');
    panel.style.top = `${panel.offsetTop}px`;
    void panel.offsetWidth;
    panel.classList.remove('is-instant');
    wrap.classList.add('is-manage');
    panel.style.top = '';
    render();
    body.scrollTop = 0;
    tick();
  }

  function save() {
    state.order = draft.order;
    state.hidden = draft.hidden;
    state.def = draft.def;
    // выбранный счёт скрыли — переходим на счёт по умолчанию
    if (state.hidden.has(state.selected) && state.selected !== state.def) state.selected = state.def;
    changed();   // имя или значок поля (звезда) могли смениться
    tick();
    hide();
  }

  // ── выбор ──
  list.addEventListener('click', (e) => {
    if (manage) return onAct(e);
    const el = e.target.closest('.acctcell');
    if (!el) return;
    const id = el.dataset.id;
    if (id !== state.selected) {
      tick();
      state.selected = id;
      for (const c of list.children) c.setAttribute('aria-selected', String(c === el));
      changed();
    }
    setTimeout(hide, HOLD);
  });

  // ── настройка: скрыть, по умолчанию ──
  function onAct(e) {
    const b = e.target.closest('[data-act]');
    if (!b || b.dataset.act === 'drag') return;
    const id = b.closest('.acctcell').dataset.id;
    if (b.dataset.act === 'hide') {
      if (draft.hidden.has(id)) {
        draft.hidden.delete(id);
        draft.justHidden.delete(id);
      } else {
        // счёт по умолчанию подставляется в заявку — скрыть его нельзя
        if (id === draft.def) { notice?.('Счёт по умолчанию нельзя скрыть'); return; }
        draft.hidden.add(id);
        draft.justHidden.add(id);
      }
    } else if (b.dataset.act === 'fav') {
      if (id === draft.def) return;   // по умолчанию всегда один
      draft.def = id;
      draft.hidden.delete(id);        // скрытый счёт по умолчанию — показываем
      draft.justHidden.delete(id);
    }
    tick();
    render();
  }

  hiddenBtn.addEventListener('click', () => {
    draft.showHidden = !draft.showHidden;
    draft.justHidden.clear();
    tick();
    render();
  });
  manageBtn.addEventListener('click', enterManage);
  saveBtn.addEventListener('click', save);
  close.addEventListener('click', hide);
  // тап мимо — закрывает и дальше не проходит
  catcher.addEventListener('pointerdown', (e) => { e.preventDefault(); hide(); });

  /* ── Перетаскивание за ручку ≡: ячейка идёт за пальцем (drag — стекло
     и тень cardHigh), соседи расступаются на шаг ряда (56 + gap 4). ── */
  let drag = null;
  list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('[data-act="drag"]');
    if (!handle || !manage) return;
    e.preventDefault();
    e.stopPropagation();   // не смахивание шторки
    const row = handle.closest('.acctcell');
    const rows = [...list.children];
    const i = rows.indexOf(row);
    const step = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop : row.offsetHeight;
    drag = { id: e.pointerId, row, rows, i, to: i, y0: e.clientY, step };
    try { handle.setPointerCapture(e.pointerId); } catch { /* синтетические события */ }
    list.classList.add('is-sorting');
    row.classList.add('is-drag');
    tick();
  });
  list.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { row, rows, i, step } = drag;
    const dy = Math.max(-i * step, Math.min((rows.length - 1 - i) * step, e.clientY - drag.y0));
    row.style.transform = `translateY(${dy.toFixed(1)}px)`;
    const to = Math.max(0, Math.min(rows.length - 1, Math.round(i + dy / step)));
    if (to === drag.to) return;
    drag.to = to;
    tick();
    rows.forEach((r, j) => {
      if (r === row) return;
      const s = j > i && j <= to ? -step : j < i && j >= to ? step : 0;
      r.style.transform = s ? `translateY(${s}px)` : '';
    });
  });
  function endDrag(cancel = false) {
    if (!drag) return;
    const { row, rows, i, to, step } = drag;
    drag = null;
    if (cancel || to === i) {
      list.classList.remove('is-sorting');
      for (const r of rows) r.style.transform = '';
      row.classList.remove('is-drag');
      return;
    }
    // ячейка доезжает на новое место, затем порядок применяется
    row.classList.add('is-settle');
    row.style.transform = `translateY(${(to - i) * step}px)`;
    setTimeout(() => {
      const shown = rows.map((r) => r.dataset.id);
      const [moved] = shown.splice(i, 1);
      shown.splice(to, 0, moved);
      // скрытые, которых нет в списке, остаются на своих местах
      const set = new Set(shown);
      let k = 0;
      draft.order = draft.order.map((id) => (set.has(id) ? shown[k++] : id));
      list.classList.remove('is-sorting');
      render();
    }, 160);
  }
  for (const t of ['pointerup', 'pointercancel']) list.addEventListener(t, (e) => { if (drag && e.pointerId === drag.id) endDrag(t === 'pointercancel'); });

  // смахнуть вниз: окно едет за пальцем, дальше CLOSE_PX или броском — закрыть
  let swipe = null;
  panel.addEventListener('pointerdown', (e) => {
    if (drag) return;
    // список прокручивается — смахивают за шапку или из долистанного до верха
    if (body.scrollHeight > body.clientHeight && body.scrollTop > 0 && !nav.contains(e.target)) return;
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
    const g = swipe;
    swipe = null;
    if (!g.active) return;
    panel.classList.remove('is-dragging');
    // клик от этого же касания не должен выбрать счёт
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    panel.addEventListener('click', swallow, true);
    setTimeout(() => panel.removeEventListener('click', swallow, true), 300);
    if (g.y - g.y0 > CLOSE_PX || g.v > FLICK) hide();
    else panel.style.transform = '';
  };
  window.addEventListener('pointerup', endSwipe);
  window.addEventListener('pointercancel', endSwipe);

  return {
    open,
    close: hide,
    isOpen,
    get selected() { return byId.get(state.selected); },
    /** Выбрать счёт снаружи (карусель счетов в шторке торговли): поле
     *  выбора в fullscreen и список — за ним; onChange — как при тапе. */
    select(id) {
      if (!byId.has(id) || id === state.selected) return;
      state.selected = id;
      for (const el of list.children) if (el.dataset?.id) el.setAttribute('aria-selected', String(el.dataset.id === id));
      changed();
    },
    get defaultAccount() { return byId.get(state.def); },
  };
}
