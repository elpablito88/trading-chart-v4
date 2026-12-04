/**
 * Баббл, вариант «Вертикальный» — стеклянная пилюля быстрого выставления
 * у левого края графика, по центру его высоты (реф — быстрое меню cTrader).
 *
 * Как живёт:
 *  - Выезжает слева, когда отпустили палец после долгого нажатия
 *    (перекрестие): берёт его цену, перекрестие уходит — остаётся
 *    горизонтальная линия этой цены с бейджем на шкале.
 *  - Пилюля стоит на месте, линия привязана к цене: график листают и
 *    масштабируют как обычно, линия едет вместе с ценой (sync из
 *    chart.onDraw).
 *  - Тянут пилюлю вверх-вниз — двигается цена (линия), сама пилюля на месте.
 *  - Убирается: смахнули влево за край, тап мимо по графику, нажали
 *    действие, новое долгое нажатие (новое перекрестие), выделили объект.
 *
 * Кнопки сверху вниз: Купить (↑), Продать (↓), Алерт — прозрачные,
 * стрелки цветом направления.
 */

import { ICONS } from './icons.js';
import { fmtPrice } from './series.js';
import { tick } from './haptics.js';

const BTN = 40;
const GAP = 4;
const PAD = 4;
const GRIP = 16;
const RAIL_H = GRIP + 3 * BTN + 2 * GAP + PAD;      // 148
const EDGE = 8;           // от левого края графика
const SLOP = 6;           // px — до этого касание пилюли ещё тап
const SWIPE_OUT = 56;     // px влево — пилюля уезжает
const T_OUT = 180;

export function initQuickRail({ chart, host, onAction }) {
  const line = document.createElement('div');
  line.className = 'qrline';
  line.innerHTML = '<i class="qrline__dash"></i><span class="qrline__tag tnum"></span>';
  const rail = document.createElement('div');
  rail.className = 'qrail';
  rail.setAttribute('role', 'toolbar');
  rail.setAttribute('aria-label', 'Быстрая заявка');
  rail.setAttribute('aria-hidden', 'true');
  rail.innerHTML = '<span class="qrail__grip" aria-hidden="true"><i></i></span>'
    + `<button class="qrail__btn is-buy" type="button" data-act="buy" aria-label="Купить">${ICONS['arrow-up']}</button>`
    + `<button class="qrail__btn is-sell" type="button" data-act="sell" aria-label="Продать">${ICONS['arrow-down']}</button>`
    + `<button class="qrail__btn" type="button" data-act="alert" aria-label="Алерт">${ICONS['bell-plus']}</button>`;
  host.append(line, rail);
  const tag = line.querySelector('.qrline__tag');

  let price = null;       // цена пилюли; null — закрыта
  let hideT = 0;

  function sync() {
    if (price == null) return;
    const plotW = chart.plotW;
    const y = chart.yOf(price);
    const inView = y >= 0 && y <= chart.priceH;
    line.hidden = !inView;
    line.style.transform = `translateY(${Math.round(y)}px)`;
    line.style.width = `${chart.w}px`;
    line.style.setProperty('--plot-w', `${plotW}px`);
    tag.textContent = fmtPrice(price, 2);
    // по центру области цен, у левого края
    rail.style.left = `${EDGE}px`;
    rail.style.top = `${Math.round(Math.max(4, (chart.priceH - RAIL_H) / 2))}px`;
  }

  function open(p) {
    clearTimeout(hideT);
    price = p;
    rail.style.setProperty('--dx', '0px');
    rail.classList.remove('is-leaving');
    line.classList.remove('is-leaving');
    sync();
    // заново запустить въезд, даже если пилюля уже была на экране
    rail.classList.remove('is-open'); line.classList.remove('is-open');
    void rail.offsetWidth;
    rail.classList.add('is-open'); line.classList.add('is-open');
    rail.setAttribute('aria-hidden', 'false');
  }

  function close() {
    if (price == null) return;
    price = null;
    rail.classList.add('is-leaving'); line.classList.add('is-leaving');
    rail.setAttribute('aria-hidden', 'true');
    clearTimeout(hideT);
    hideT = setTimeout(() => {
      rail.classList.remove('is-open', 'is-leaving', 'is-swipe');
      line.classList.remove('is-open', 'is-leaving');
      rail.style.setProperty('--dx', '0px');
    }, T_OUT);
  }

  /* ── Жесты по пилюле: тап — действие, вертикаль — цена, вправо — убрать ── */
  let g = null;
  rail.addEventListener('pointerdown', (e) => {
    if (price == null || (e.button != null && e.button !== 0)) return;
    e.stopPropagation();
    e.preventDefault();
    try { rail.setPointerCapture(e.pointerId); } catch { /* синтетические события */ }
    g = { id: e.pointerId, x0: e.clientX, y0: e.clientY, y: chart.yOf(price), mode: null,
      btn: e.target.closest('.qrail__btn') };
    g.btn?.classList.add('is-down');
  });
  rail.addEventListener('pointermove', (e) => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x0; const dy = e.clientY - g.y0;
    if (!g.mode) {
      if (Math.hypot(dx, dy) < SLOP) return;
      g.mode = -dx > Math.abs(dy) ? 'swipe' : 'move';
      g.btn?.classList.remove('is-down');
      if (g.mode === 'swipe') rail.classList.add('is-swipe');
    }
    if (g.mode === 'move') {
      const y = Math.max(chart.yTop, Math.min(chart.priceH - 4, g.y + dy));
      const p = Math.round(chart.priceAt(y) * 100) / 100;
      if (p !== price) { price = p; sync(); }
    } else {
      const k = Math.max(0, -dx);
      rail.style.setProperty('--dx', `${-k}px`);
      rail.style.opacity = String(Math.max(0.2, 1 - k / (SWIPE_OUT * 2)));
    }
  });
  const up = (e) => {
    if (!g || e.pointerId !== g.id) return;
    const s = g; g = null;
    s.btn?.classList.remove('is-down');
    rail.style.opacity = '';
    if (s.mode === 'swipe') {
      rail.classList.remove('is-swipe');
      if (s.x0 - e.clientX > SWIPE_OUT && e.type !== 'pointercancel') { tick(); close(); } else rail.style.setProperty('--dx', '0px');
      return;
    }
    if (s.mode === 'move') { tick(); return; }
    if (s.btn && e.type !== 'pointercancel') {
      tick();
      const p = price;
      close();
      onAction(s.btn.dataset.act, p);
    }
  };
  rail.addEventListener('pointerup', up);
  rail.addEventListener('pointercancel', up);
  for (const ev of ['touchstart', 'touchmove']) rail.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
  rail.addEventListener('contextmenu', (e) => e.preventDefault());

  return {
    open, close, sync,
    get isOpen() { return price != null; },
    get price() { return price; },
  };
}
