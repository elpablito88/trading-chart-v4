/**
 * Форма торговли в шторке тулбара выделения (src/adv-sheet.js) — на тех же
 * контролах, что форма алерта (src/alert-form.js) и настройки индикатора:
 * списки ячеек Indicator.Settings (src/slider-input.js, cell) — подпись
 * слева, степперы − / + и поле справа, протяжка и режим точности; ячейки
 * со свичем и меню (src/menu.js); подписи под блоками.
 *
 * Что внутри — по объекту (src/trade.js, get):
 *  - TP / SL: цена активации, лоты, ROI (полоса 0–150 %, как слайдер в
 *    «.sheet v.3»), ожидаемый результат; ниже парный уровень со свичем —
 *    выключили — снимается, включили — встаёт на ROI 1 %. Позиция и счёт.
 *  - Ордер: цена, лоты, сумма; счёт.
 *  - Позиция: Take-Profit и Stop-Loss со свичами — цена активации, ROI
 *    от входа, лоты (частичный TP / SL), ожидаемый результат; ниже карусель
 *    счетов (у каждого счёта своя позиция).
 *  - Новая заявка: сторона и тип (Лимит / Рынок), цена, лоты, сумма; TP и SL
 *    со свичами и ROI от цены заявки; счёт — меню, смена счёта меняет
 *    позицию на графике.
 *
 * Значения правят модель через trade.set*, изменения — черновые до
 * «Подтвердить» (src/app.js). Перетаскивание линии на графике обновляет
 * форму через render без пересборки.
 */
import { SliderInput } from './slider-input.js';
import { stopRepeat } from './adv-form.js';
import { ICONS } from './icons.js';
import { tick } from './haptics.js';
import { fmtPrice } from './series.js';
import { ctxMenu, menuList, openCtxMenu, closeCtxMenu } from './menu.js';
import { ACCS, KIND_LABEL, LOT, POS_ID, r2, TIF, TIF_TEXT, STATUS_TEXT } from './trade.js';

const h = (tag, cls, html = '') => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html) el.innerHTML = html;
  return el;
};
const fmt = (v) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2).replace('.', ',')}`;
const money = (v) => `${fmtPrice(v, 2, true)} ₽`;
const pct = (v) => `${fmtPrice(Math.abs(v), 2)}%`;
const PRICE_ACCEL = { slowMinPx: 2, slowMaxPx: 20, vSlow: 0.05, vFast: 0.5, fineMinPx: 6, fineMaxPx: 24 };
const DEF_ROI = { tp: 1, sl: 1 };
const WALLET = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3"/><path d="M4 7.5V17a2 2 0 0 0 2 2h7"/><path d="M4 8h14a2 2 0 0 1 2 2v2.5"/><path d="M18 14.2l1.1 2.2 2.4.35-1.75 1.7.42 2.4L18 19.7l-2.17 1.15.42-2.4-1.75-1.7 2.4-.35z" fill="currentColor" stroke="none"/></svg>';   // свич включили — уровень на таком ROI

export function initTradeForm({ bodyEl, menuHost, trade, lastPrice, pricePerPt, onModel, onAccount, onScrub, onEdit }) {
  let cur = null;   // { id, kind, root, fields: Map, ... }

  /* ── Контролы ────────────────────────────────────────────── */
  const priceCell = (label, value, onChange) => new SliderInput({
    label, min: 0.01, max: 1e6, step: 0.01, value, free: true, cell: true, fit: true,
    pxStep: 2, fineRatio: 0.25, accel: PRICE_ACCEL, valuePerPx: () => pricePerPt(),
    unit: '₽', format: fmt, onScrub, onEdit, onChange,
  });
  const lotsCell = (label, value, max, onChange, note = null) => new SliderInput({
    label, min: 1, max, smax: Math.min(max, 100), step: 1, value, cell: true, fine: false, note, onScrub, onEdit, onChange,
  });
  // у заявки — штуки: в API количество в штуках (лот GAZP — 10 шт.)
  const ofPcs = (v) => `(${v * LOT} шт.)`;
  // у TP / SL позиции — доля от позиции в скобках: «70 (64%)»
  const ofPos = (v) => `(${Math.round((v / trade.position.lots) * 100)}%)`;
  const roiCell = (label, value, max, onChange) => new SliderInput({
    label, min: 0, max, smax: max, step: 0.01, value, cell: true, unit: '%', onScrub, onEdit, onChange,
  });
  const row = (el) => { const r = h('div', 'advrow'); r.append(el); return r; };
  const list = (...els) => { const l = h('div', 'advlist2'); for (const e of els) if (e) l.append(e.el ? row(e.el) : e); return l; };
  function infoCell(label) {
    const c = h('div', 'advlist__cell', `<span class="advlist__label">${label}</span><span class="advlist__value"></span>`);
    return { el: c, value: c.querySelector('.advlist__value') };
  }
  function switchCell(label, onToggle) {
    const c = h('label', 'advlist__cell is-btn tradeswitch', `<span class="advlist__label">${label}</span>`);
    const sw = h('input', 'switch'); sw.type = 'checkbox'; sw.setAttribute('aria-label', label);
    sw.addEventListener('change', () => { tick(); onToggle(sw.checked); });
    c.append(sw);
    return { el: c, sw };
  }
  function accountCell() {
    const c = h('button', 'advlist__cell is-btn',
      `<span class="advlist__label">Счёт</span><span class="advlist__pick"><span class="advlist__value"></span>${ICONS['chevron-up-down']}</span>`);
    c.type = 'button';
    c.setAttribute('aria-haspopup', 'menu');
    const pick = c.querySelector('.advlist__pick');
    c.addEventListener('click', () => openAccounts(pick, c));
    return { el: c, value: pick.firstChild };
  }
  function seg(options, onPick) {
    const el = h('div', 'tradeseg');
    el.setAttribute('role', 'radiogroup');
    for (const [id, label, tone] of options) {
      const b = h('button', `tradeseg__btn${tone ? ` is-${tone}` : ''}`, label);
      b.type = 'button'; b.dataset.v = id; b.setAttribute('role', 'radio');
      el.append(b);
    }
    el.addEventListener('click', (e) => { const b = e.target.closest('.tradeseg__btn'); if (b && b.getAttribute('aria-checked') !== 'true') { tick(); onPick(b.dataset.v); } });
    return { el, set(v) { for (const b of el.children) b.setAttribute('aria-checked', String(b.dataset.v === v)); } };
  }
  /** Купить / Продать — вкладки с подчёркиванием цветом стороны (v.4) */
  function sideTabs(onPick) {
    const el = h('div', 'tradetabs');
    el.setAttribute('role', 'tablist');
    for (const [id, label] of [['buy', 'Купить'], ['sell', 'Продать']]) {
      const b = h('button', `tradetabs__btn is-${id}`, label);
      b.type = 'button'; b.dataset.v = id; b.setAttribute('role', 'tab');
      el.append(b);
    }
    el.addEventListener('click', (e) => { const b = e.target.closest('.tradetabs__btn'); if (b && b.getAttribute('aria-selected') !== 'true') { tick(); onPick(b.dataset.v); } });
    return { el, set(v) { for (const b of el.children) b.setAttribute('aria-selected', String(b.dataset.v === v)); } };
  }
  /** Счёт выставленной заявки (ордер, TP / SL): поменять его уже нельзя —
   *  одна карточка Account.Cell 48 без листания и индикатора слайдера. */
  function accountFixed() {
    const el = h('div', 'accfix');
    const c = h('div', 'acccell', '<img class="acccell__ic" alt=""><span class="acccell__n"></span><span class="acccell__b tnum"></span>');
    el.append(c);
    return {
      el,
      set(k) {
        const a = ACCS[k];
        c.querySelector('.acccell__ic').src = `assets/acc/${a.iis ? 'iis' : a.id === 'main' ? 'wallet-star' : 'wallet'}.svg`;
        c.querySelector('.acccell__n').textContent = a.n;
        c.querySelector('.acccell__b').textContent = money(a.bal ?? 0);
      },
    };
  }
  /** Account.Carousel (Kit.FinamTrade, 🟢 v.1.0.0): карточки Account.Cell 48
   *  (иконка 20, имя и оценка — Body 14 Medium), листаются вбок со снапом,
   *  соседняя выглядывает справа; Slider indicator снизу. Один на всех
   *  вкладках шторки; смена карточки — смена счёта. */
  function accountCards() {
    const wrap = h('div', 'acccar');
    let dragEnd = 0;
    const track = h('div', 'acccar__track');
    const dots = h('div', 'acccar__dots');
    ACCS.forEach((a, k) => {
      const icon = a.iis ? 'iis' : a.id === 'main' ? 'wallet-star' : 'wallet';   // main — счёт по умолчанию
      const c = h('div', 'acccell', `<img class="acccell__ic" src="assets/acc/${icon}.svg" alt=""><span class="acccell__n"></span><span class="acccell__b tnum"></span>`);
      c.querySelector('.acccell__n').textContent = a.n;
      c.querySelector('.acccell__b').textContent = money(a.bal ?? 0);
      c.addEventListener('click', () => { if (performance.now() - dragEnd < 300) return; if (k !== trade.account) { tick(); onAccount(k); } });
      track.append(c);
      dots.append(h('i'));
    });
    wrap.append(track, dots);
    const step = () => (track.children[1] ? track.children[1].offsetLeft - track.children[0].offsetLeft : 1);
    let t = 0; let lock = false;
    track.addEventListener('scroll', () => {
      const i = Math.max(0, Math.min(ACCS.length - 1, Math.round(track.scrollLeft / step())));
      [...dots.children].forEach((d, k) => d.classList.toggle('is-on', k === i));
      if (lock) return;
      clearTimeout(t);
      t = setTimeout(() => { if (i !== trade.account) { tick(); onAccount(i); } }, 140);
    }, { passive: true });
    // свайп по карусели — не жест шторки
    for (const ev of ['pointerdown', 'touchstart']) track.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
    // драг мышью (на телефоне листает нативная прокрутка): карточка едет за
    // курсором, отпустили — доезжает до ближайшей; быстрый рывок — на соседнюю
    let d = null;
    track.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' || e.button !== 0) return;
      d = { x: e.clientX, s: track.scrollLeft, t: performance.now(), moved: false };
      track.setPointerCapture(e.pointerId);
      track.classList.add('is-drag');
    });
    track.addEventListener('pointermove', (e) => {
      if (!d) return;
      const dx = e.clientX - d.x;
      if (Math.abs(dx) > 4) d.moved = true;
      track.scrollLeft = d.s - dx;
    });
    const end = (e) => {
      if (!d) return;
      const dx = e.clientX - d.x; const v = dx / Math.max(1, performance.now() - d.t);
      let i = Math.round(track.scrollLeft / step());
      if (Math.abs(v) > 0.4 && Math.abs(dx) > 12) i = Math.round(d.s / step()) + (dx < 0 ? 1 : -1);
      i = Math.max(0, Math.min(ACCS.length - 1, i));
      track.classList.remove('is-drag');
      track.scrollTo({ left: i * step(), behavior: 'smooth' });
      if (d.moved) dragEnd = performance.now();
      d = null;
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
    return {
      el: wrap,
      set(i) {
        [...dots.children].forEach((d, k) => d.classList.toggle('is-on', k === i));
        const x = i * step();
        if (Math.abs(track.scrollLeft - x) > 4) { lock = true; track.scrollLeft = x; setTimeout(() => { lock = false; }, 60); }
      },
    };
  }
  /** TP и SL со свичами (у заявки и новой заявки — от её цены). */
  function levelSwitches(id, get, set) {
    const blocks = []; const L = {};
    for (const k of ['tp', 'sl']) {
      const sw = switchCell(KIND_LABEL[k], (on) => { set(k, on ? trade.priceFromRoi(id, k, DEF_ROI[k]) : null); onModel(); });
      const price = priceCell('Цена активации', lastPrice(), (v) => { set(k, v); onModel(); });
      const roi = roiCell('ROI', DEF_ROI[k], trade.roiMax(id, k), (v) => { set(k, v <= 0 ? null : trade.priceFromRoi(id, k, v)); onModel(); });
      const rows = [row(price.el), row(roi.el)];
      const l = h('div', 'advlist2'); l.append(sw.el, ...rows);
      const m = msg();
      const b = h('div', 'tradeblock'); b.append(l, m);
      blocks.push(b);
      L[k] = { sw, roi, price, rows, msg: m };
    }
    return {
      blocks,
      sync(o, base) {
        for (const k of ['tp', 'sl']) {
          const X = L[k]; const v = get(k); const on = v != null;
          X.sw.sw.checked = on;
          for (const r of X.rows) r.hidden = !on;
          if (on) { put(X.price, v); put(X.roi, Math.max(0, trade.roiOf(id, k, v) ?? 0)); }
          X.msg.innerHTML = on ? outcome(id, k, v, o.lots, base) : '';
          X.msg.hidden = !on;
        }
      },
    };
  }
  function msg() { return h('p', 'trademsg'); }
  /** Срок заявки — сегменты «День / До отмены / До дд.мм»
   *  (time_in_force / valid_before). */
  function tifBlock(onPick) {
    const s = seg(TIF(), (v) => { onPick(v); onModel(); });
    const b = h('div', 'tradeblock tradetif');
    b.append(h('p', 'tradecap', 'Срок действия'), s.el);
    return { el: b, set: (v) => s.set(v || 'gtc') };
  }
  /** Исполнение SL / TP после срабатывания (PlaceSLTPOrder): у SL —
   *  лимитная заявка по своей цене (limit_price), у TP — защитный спред
   *  (tp_guard_spread, %). Выключено — рыночная. */
  function execBlock(kind, get, set) {
    const label = kind === 'sl' ? 'Лимитная заявка' : 'Защитный спред';
    const sw = switchCell(label, (on) => {
      const o = get();
      set(kind === 'sl' ? { lim: on ? r2(o.price * (o.dir > 0 ? 0.997 : 1.003)) : null } : { spread: on ? 0.1 : null });
      onModel();
    });
    const val = kind === 'sl'
      ? priceCell('Цена исполнения', lastPrice(), (v) => { set({ lim: r2(v) }); onModel(); })
      : new SliderInput({ label: 'Спред', min: 0.01, max: 5, smax: 1, step: 0.01, value: 0.1, cell: true, unit: '%', onScrub, onEdit, onChange: (v) => { set({ spread: v }); onModel(); } });
    const r = row(val.el);
    const l = h('div', 'advlist2'); l.append(sw.el, r);
    const m = msg();
    const b = h('div', 'tradeblock'); b.append(l, m);
    return {
      el: b,
      sync(v) {
        const on = v != null; sw.sw.checked = on; r.hidden = !on;
        if (on) put(val, v);
        m.innerHTML = kind === 'sl'
          ? (on ? 'После срабатывания — лимитная заявка: исполнится по этой цене или лучше, но может не исполниться при резком движении.' : 'После срабатывания — рыночная заявка.')
          : (on ? 'После срабатывания — лимитная заявка с отступом от цены: защищает от проскальзывания.' : 'После срабатывания — рыночная заявка.');
      },
    };
  }
  /** Тип и сумма заявки — текст под ценой и лотами; ошибки проверки — красным. */
  function orderText(o) {
    const what = o.side === 'buy' ? 'покупку' : 'продажу';
    const pcs = `${o.lots} лот (${o.lots * LOT} шт.)`;
    const sum = money(o.price * o.lots * LOT);
    const t = o.otype === 'stop'
      ? `Стоп-заявка на ${what}: когда цена ${o.side === 'buy' ? 'поднимется' : 'опустится'} до ${money(o.price)}, будет выставлена рыночная заявка на ${pcs}. Сумма ≈ ${sum}`
      : `Лимитная заявка на ${what}: ${pcs} по ${money(o.price)}. Сумма ${sum}`;
    return `${t}. Действует ${TIF_TEXT[o.tif || 'gtc']}.${o.check ? `<br><span class="neg">${o.check}</span>` : ''}`;
  }
  /** Значение поля — только если его сейчас не тянут и не вводят. */
  function put(s, v) {
    if (!s || v == null || s.drag || s.el.classList.contains('is-editing')) return;
    if (Math.abs(s.value - v) > 1e-9) s.setValue(v);
  }

  /* ── Меню счетов ─────────────────────────────────────────── */
  let menuEl = null;
  function openAccounts(pick, cell) {
    closeMenu();
    menuEl = ctxMenu('advmenu');
    const ul = menuList(menuEl);
    ACCS.forEach((a, i) => {
      const on = i === trade.account;
      const it = h('button', '', `<i class="menu__check">${on ? ICONS.check : ''}</i><span>${a.n}${a.iis ? ' · ИИС' : ''}</span>`);
      it.type = 'button';
      it.setAttribute('role', 'menuitemradio');
      it.setAttribute('aria-checked', String(on));
      it.addEventListener('click', () => { if (!on) { tick(); onAccount(i); } closeMenu(); });
      ul.append(it);
    });
    menuHost.append(menuEl);
    const cr = cell.getBoundingClientRect();
    const pr = pick.getBoundingClientRect();
    openCtxMenu(menuEl, { button: pick, from: new DOMRect(pr.left, cr.top, pr.width, cr.height), inset: cr.right - pr.right, direction: 'top', anchor: 'end', margin: 8 });
    document.addEventListener('pointerdown', outsideMenu, true);
  }
  function outsideMenu(e) { if (menuEl && !menuEl.contains(e.target)) { closeMenu(); e.stopPropagation(); } }
  function closeMenu() {
    document.removeEventListener('pointerdown', outsideMenu, true);
    if (!menuEl) return;
    const el = menuEl; menuEl = null;
    closeCtxMenu(el);
    setTimeout(() => el.remove(), 200);
  }

  /* ── Подписи ─────────────────────────────────────────────── */
  function outcome(id, kind, price, lots, base, opt = null) {
    if (price == null) return '';
    if (!trade.validLevel(id, kind, price)) return `<span class="neg">${trade.sideHint(id, kind)}</span>`;
    const pnl = trade.pnlAt(id, price, lots); const s = pnl >= 0 ? '+' : '−';
    const exec = kind === 'sl' && opt?.lim != null ? `лимитная заявка на ${lots} лот по ${money(opt.lim)}`
      : kind === 'tp' && opt?.spread != null ? `лимитная заявка на ${lots} лот с защитным спредом ${pct(opt.spread)}`
        : `рыночная заявка на ${lots} лот`;
    return `Когда рыночная цена достигнет ${money(price)}, будет выставлена ${exec}${base ? ` ${base}` : ''}. `
      + `${pnl >= 0 ? 'Ожидаемая прибыль' : 'Ожидаемый убыток'} <span class="${pnl >= 0 ? 'pos' : 'neg'}">${s}${money(Math.abs(pnl))}</span>`;
  }
  function posLine() {
    const P = trade.position; const pc = trade.pctAt(null, lastPrice());
    return `${P.side === 'long' ? 'Лонг' : 'Шорт'} ${P.lots} лот · ${money(P.entry)} · <span class="${pc >= 0 ? 'pos' : 'neg'}">${pc >= 0 ? '+' : '−'}${pct(pc)}</span>`;
  }

  /* ── TP / SL ─────────────────────────────────────────────── */
  function buildLevel(o) {
    const root = h('div', 'advform tradeform');
    const id = o.id; const P = trade.position;
    const f = {};
    f.price = priceCell('Цена активации', o.price ?? lastPrice(), (v) => { trade.setPrice(id, v); onModel(); });
    f.lots = lotsCell('Количество', o.lots, P.lots, (v) => { trade.setLots(id, v); onModel(); }, ofPos);
    f.roi = roiCell('ROI', Math.max(0, trade.roiOf(id, o.kind, o.price) ?? 0), trade.roiMax(id, o.kind), (v) => {
      trade.setPrice(id, v <= 0 ? null : trade.priceFromRoi(id, o.kind, v)); onModel();
    });
    f.msg = msg();
    const main = h('div', 'tradeblock');
    main.append(list(f.price, f.lots, f.roi), f.msg);

    // парный уровень: свич, цена, лоты, ROI
    const pk = o.pair.kind;
    f.pairSw = switchCell(KIND_LABEL[pk], (on) => {
      trade.setPair(id, { price: on ? trade.priceFromRoi(id, pk, DEF_ROI[pk]) : null }); onModel();
    });
    f.pPrice = priceCell('Цена активации', o.pair.price ?? lastPrice(), (v) => { trade.setPair(id, { price: r2(v) }); onModel(); });
    f.pLots = lotsCell('Количество', o.pair.lots, P.lots, (v) => { trade.setPair(id, { lots: v }); onModel(); }, ofPos);
    f.pRoi = roiCell('ROI', Math.max(0, trade.roiOf(id, pk, o.pair.price) ?? 0), trade.roiMax(id, pk), (v) => {
      trade.setPair(id, { price: v <= 0 ? null : trade.priceFromRoi(id, pk, v) }); onModel();
    });
    f.pRows = [row(f.pPrice.el), row(f.pLots.el), row(f.pRoi.el)];
    const pairList = h('div', 'advlist2'); pairList.append(f.pairSw.el, ...f.pRows);
    f.pMsg = msg();
    const pair = h('div', 'tradeblock'); pair.append(pairList, f.pMsg);

    f.exec = execBlock(o.kind, () => ({ price: trade.get(id)?.price ?? o.price, dir: trade.baseOf(POS_ID).dir }), (p) => trade.setOpt(id, p));
    f.tif = tifBlock((v) => trade.setOpt(id, { tif: v }));
    f.pos = infoCell('Позиция');
    const info = h('div', 'advlist2'); info.append(f.pos.el);
    f.accs = accountFixed();
    root.append(main, f.exec.el, f.tif.el, pair, info, f.accs.el);
    return { root, f };
  }
  function syncLevel(o) {
    const { f } = cur; const id = o.id; const pk = o.pair.kind;
    put(f.price, o.price); put(f.lots, o.lots);
    put(f.roi, Math.max(0, trade.roiOf(id, o.kind, o.price) ?? 0));
    f.exec.sync(o.kind === 'sl' ? o.lim : o.spread);
    f.tif.set(o.tif);
    f.msg.innerHTML = (o.price == null ? `${KIND_LABEL[o.kind]} будет снят, ордер отменится.` : outcome(id, o.kind, o.price, o.lots, '', o))
      + (lotsHint(o.kind) ? `<br>${lotsHint(o.kind)}` : '');
    const on = o.pair.price != null;
    f.pairSw.sw.checked = on;
    for (const r of f.pRows) r.hidden = !on;
    if (on) { put(f.pPrice, o.pair.price); put(f.pLots, o.pair.lots); put(f.pRoi, Math.max(0, trade.roiOf(id, pk, o.pair.price) ?? 0)); }
    f.pMsg.innerHTML = (on ? outcome(id, pk, o.pair.price, o.pair.lots)
      : o.pair.lv ? `${KIND_LABEL[pk]} будет снят после подтверждения.` : `${KIND_LABEL[pk]} не выставлен.`)
      + (lotsHint(pk) ? `<br>${lotsHint(pk)}` : '');
    f.pos.value.innerHTML = posLine();
    requestAnimationFrame(() => f.accs.set(trade.account));
  }

  /* ── Ордер ───────────────────────────────────────────────── */
  function buildOrder(o) {
    const root = h('div', 'advform tradeform');
    const f = {};
    // статус заявки (OrderStatus): активна, частично исполнена, ждёт активации
    f.status = infoCell('Статус');
    const st = h('div', 'advlist2'); st.append(f.status.el);
    f.price = priceCell('Цена', o.price, (v) => { trade.setPrice(o.id, v); onModel(); });
    f.lots = lotsCell('Количество', o.lots, 10000, (v) => { trade.setLots(o.id, v); onModel(); }, ofPcs);
    f.msg = msg();
    const block = h('div', 'tradeblock'); block.append(list(f.price, f.lots), f.msg);
    f.tif = tifBlock((v) => trade.setOpt(o.id, { tif: v }));
    f.lv = levelSwitches(o.id, (k) => trade.get(o.id)?.[k] ?? null, (k, v) => trade.setOrderLevel(o.id, k, v));
    f.accs = accountFixed();
    root.append(st, block, f.tif.el, ...f.lv.blocks, f.accs.el);
    return { root, f };
  }
  function syncOrder(o) {
    const { f } = cur;
    put(f.price, o.price); put(f.lots, o.lots);
    f.status.value.textContent = o.filled ? `${STATUS_TEXT.partial} · ${o.filled} из ${o.committed.lots} лот` : STATUS_TEXT[o.status] || STATUS_TEXT.new;
    f.tif.set(o.tif);
    // правка цены, лотов или срока — заявку снимут и выставят заново
    const resend = o.dirty && (o.price !== o.committed.price || o.lots !== o.committed.lots || o.tif !== o.committed.tif);
    f.msg.innerHTML = orderText(o) + (resend ? '<br>Изменить выставленную заявку нельзя: при подтверждении она будет снята и выставлена заново.' : '');
    f.lv.sync(o, 'после исполнения заявки');
    requestAnimationFrame(() => f.accs.set(trade.account));
  }

  /* ── Новая заявка ────────────────────────────────────────── */
  function buildDraft(o) {
    const root = h('div', 'advform tradeform is-draft');
    const f = {};
    f.side = sideTabs((v) => { trade.setDraft({ side: v, tp: null, sl: null }); onModel(); });
    f.price = priceCell('Цена', o.price, (v) => { trade.setPrice('draft', v); onModel(); });
    f.lots = lotsCell('Количество', o.lots, 10000, (v) => { trade.setLots('draft', v); onModel(); }, ofPcs);
    f.msg = msg();
    const block = h('div', 'tradeblock'); block.append(list(f.price, f.lots), f.msg);
    f.tif = tifBlock((v) => trade.setDraft({ tif: v }));

    f.lv = levelSwitches('draft', (k) => trade.get('draft')?.[k] ?? null, (k, v) => trade.setDraftLevel(k, v));
    f.accs = accountCards();
    root.append(f.side.el, block, f.tif.el, ...f.lv.blocks, f.accs.el);
    return { root, f };
  }
  function syncDraft(o) {
    const { f } = cur;
    f.side.set(o.side);
    put(f.price, o.price);
    put(f.lots, o.lots);
    f.msg.innerHTML = orderText(o);
    f.tif.set(o.tif);
    f.lv.sync(o, 'после исполнения заявки');
    requestAnimationFrame(() => f.accs.set(trade.account));
  }

  /* ── Позиция ─────────────────────────────────────────────── */
  /* Частичные TP / SL: по каждому виду — все уровни списком (свич, цена
     активации, количество, ROI, ожидаемый результат), под ними «Добавить».
     Уровней нет — один свич, как раньше: включили — встаёт уровень на всю
     позицию. Сумма лотов по виду больше позиции — подсказка красным. */
  function lotsHint(kind) {
    const used = trade.lotsUsed(kind); const all = trade.position.lots;
    if (used > all) return `<span class="neg">Сумма ${KIND_LABEL[kind]} — ${used} лот, в позиции ${all}. Уменьшите количество.</span>`;
    // частичные покрывают не всю позицию — сколько осталось без уровня
    const free = trade.freeLots(kind);
    return free ? `${free} лот из ${all} без ${KIND_LABEL[kind]}. Добавьте уровень или увеличьте количество.` : '';
  }
  function buildPosition(o) {
    const root = h('div', 'advform tradeform');
    const f = { lv: new Map(), empty: {}, hint: {} };
    f.pos = infoCell('Позиция');
    const info = h('div', 'advlist2'); info.append(f.pos.el);
    root.append(info);
    const P = () => trade.position;
    for (const k of ['tp', 'sl']) {
      const levels = o.levels.filter((l) => l.kind === k);
      if (!levels.length) {
        const sw = switchCell(KIND_LABEL[k], (on) => { if (on) trade.addLevel(k, { select: false }); onModel(); });
        const l = h('div', 'advlist2'); l.append(sw.el);
        const m = msg();
        const b = h('div', 'tradeblock'); b.append(l, m);
        root.append(b);
        f.empty[k] = { sw, msg: m };
        continue;
      }
      levels.forEach((x, i) => {
        const id = x.id;
        const title = levels.length > 1 ? `${KIND_LABEL[k]} ${i + 1}` : KIND_LABEL[k];
        const sw = switchCell(title, (on) => { trade.toggleLevel(id, on); onModel(); });
        const price = priceCell('Цена активации', x.price ?? lastPrice(), (v) => { trade.setPrice(id, r2(v)); onModel(); });
        const lots = lotsCell('Количество', x.lots, P().lots, (v) => { trade.setLots(id, v); onModel(); }, ofPos);
        const roi = roiCell('ROI', Math.max(0, trade.roiOf(POS_ID, k, x.price) ?? 0), trade.roiMax(POS_ID, k), (v) => {
          trade.setPrice(id, v <= 0 ? null : trade.priceFromRoi(POS_ID, k, v)); onModel();
        });
        const rows = [row(price.el), row(lots.el), row(roi.el)];
        const l = h('div', 'advlist2'); l.append(sw.el, ...rows);
        const m = msg();
        const b = h('div', 'tradeblock'); b.append(l, m);
        root.append(b);
        f.lv.set(id, { k, sw, price, lots, roi, rows, msg: m });
      });
      // ещё один уровень этого вида — лоты делятся (src/trade.js, addLevel)
      const add = h('button', 'advlist__cell is-btn tradeadd', `<span class="advlist__label">Добавить ${KIND_LABEL[k]}</span>`);
      add.type = 'button';
      add.addEventListener('click', () => { tick(); trade.addLevel(k, { select: false }); onModel(); });
      const al = h('div', 'advlist2'); al.append(add);
      const hm = msg();
      const hb = h('div', 'tradeblock'); hb.append(al, hm);
      root.append(hb);
      f.hint[k] = hm;
    }
    f.accs = accountCards();
    root.append(f.accs.el);
    return { root, f };
  }
  function syncPosition(o) {
    const { f } = cur;
    f.pos.value.innerHTML = posLine();
    for (const x of o.levels) {
      const X = f.lv.get(x.id); if (!X) continue;
      const on = x.price != null;
      X.sw.sw.checked = on;
      for (const r of X.rows) r.hidden = !on;
      if (on) { put(X.price, x.price); put(X.lots, x.lots); put(X.roi, Math.max(0, trade.roiOf(POS_ID, X.k, x.price) ?? 0)); }
      X.msg.innerHTML = on ? outcome(POS_ID, X.k, x.price, x.lots) : `${KIND_LABEL[X.k]} будет снят после подтверждения.`;
    }
    for (const k of ['tp', 'sl']) {
      if (f.empty[k]) { f.empty[k].sw.sw.checked = false; f.empty[k].msg.innerHTML = `${KIND_LABEL[k]} не выставлен.`; }
      if (f.hint[k]) { const t = lotsHint(k); f.hint[k].innerHTML = t; f.hint[k].hidden = !t; }
    }
    requestAnimationFrame(() => f.accs.set(trade.account));
  }

  /* ── Сборка ──────────────────────────────────────────────── */
  const BUILD = { tp: buildLevel, sl: buildLevel, order: buildOrder, draft: buildDraft, position: buildPosition };
  const SYNC = { tp: syncLevel, sl: syncLevel, order: syncOrder, draft: syncDraft, position: syncPosition };
  function render(o) {
    if (!o) return;
    // TP и SL — одна форма; у позиции форма пересобирается, когда меняется
    // набор её уровней (добавили, сняли новый)
    const kindKey = o.kind === 'sl' ? 'tp' : o.kind === 'position' ? `position:${o.levels.map((l) => l.id).join(',')}` : o.kind;
    if (!cur || cur.id !== o.id || cur.kindKey !== kindKey || !bodyEl.contains(cur.root)) {
      if (cur?.id !== o.id) bodyEl.scrollTop = 0;
      closeMenu(); stopRepeat();
      bodyEl.textContent = '';
      const { root, f } = BUILD[o.kind](o);
      bodyEl.append(root);
      cur = { id: o.id, kindKey, root, f };
    }
    SYNC[o.kind](o);
  }
  return {
    render,
    close() { closeMenu(); stopRepeat(); cur = null; },
  };
}
