/**
 * Настройки графика — шторка Chart.Settings.Mobile (Figma FTD-31941),
 * перенесено из proto v.3. Открывается кнопкой настроек в панели над
 * графиком (шестерёнка, в варианте А — слайдеры).
 *
 * Главное здесь — «Высота графика». По умолчанию график растягивается на
 * свободное место (стандартная высота). Слайдер делает его ниже или выше,
 * вплоть до «на весь экран». Если график выше свободного места, колонка от
 * шапки до периодов скроллится (кнопки заявки остаются внизу): внизу график
 * на весь экран с периодами под ним, вверху снова котировка и тулбар. Экран
 * доводится до одного из этих двух положений. Пока тянут слайдер, шторка
 * прозрачная — видно, как растёт график.
 *
 * Работают: линия цены, объём, сетка, логарифмическая шкала, отступ справа,
 * «Панель навигации» (периоды под графиком). Остальное пока только
 * переключается. Настройки запоминаются на устройстве.
 */
import { M } from './chart.js';

const KEY = 'finam-chart:chart-settings';
const DEF = {
  h: 0, rofs: 3, intv: 2,
  priceLine: true, volume: true, nav: true, grid: true, log: true, range: true,
  popen: false, orders: false, deals: true, signals: true,
};
const H_MIN = 280;
const SNAP = 12;       // px — у стандартной высоты слайдер прилипает
const RGAP0 = M.rightGap;

const SW1 = [['priceLine', 'Линия цены'], ['volume', 'Объём торгов'], ['nav', 'Панель навигации'], ['grid', 'Сетка'], ['log', 'Логарифмическая шкала'], ['range', 'Диапазон графика']];
const SW2 = [['popen', 'Открытие позиции'], ['orders', 'Активные заявки'], ['deals', 'Сделки'], ['signals', 'Сигналы индикаторов']];

const icon = (d) => `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="${d}" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/></svg>`;

export function initChartSettings({ chart, screenEl, openSheet, closeSheet, tick = () => {}, onLayout = () => {} }) {
  const sheet = document.querySelector('#setSheet');
  const body = document.querySelector('#setBody');
  const scroller = document.querySelector('#scroller');
  const chartEl = document.querySelector('#chart');
  const rangeEl = screenEl.querySelector('.rangespan');
  const resetBtn = sheet.querySelector('[data-cs-reset]');

  const S = { ...DEF };
  try { Object.assign(S, JSON.parse(localStorage.getItem(KEY) || 'null') || {}); } catch { /* без хранилища — по умолчанию */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* не сохранится */ } };

  /* ── Высота графика ──────────────────────────────────────── */
  // стандартная — сколько график занимает, растянувшись (без прокрутки)
  function natural() {
    const others = [...scroller.children].reduce((s, el) => (el === chartEl || getComputedStyle(el).display === 'none' ? s : s + el.offsetHeight), 0);
    return Math.max(H_MIN, scroller.clientHeight - others);
  }
  // на весь экран — график плюс периоды под ним во всю высоту колонки
  const fullH = () => scroller.clientHeight - (S.nav ? rangeEl.offsetHeight : 0);
  const curH = () => (S.h ? S.h : natural());

  function applyHeight() {
    const custom = S.h > 0;
    scroller.classList.toggle('is-custom', custom);
    if (custom) scroller.style.setProperty('--chart-h', `${Math.round(Math.min(S.h, fullH()))}px`);
    scroller.classList.toggle('is-tall', scroller.scrollHeight > scroller.clientHeight + 1);
    if (!scroller.classList.contains('is-tall')) scroller.scrollTop = 0;
    onLayout();
  }
  function setHeight(h) {
    const nat = natural(); const full = fullH();
    h = Math.round(Math.max(H_MIN, Math.min(full, h)));
    S.h = Math.abs(h - nat) <= SNAP ? 0 : h;     // у стандартной — снова «растягиваться»
    applyHeight();
  }
  const hLabel = () => {
    if (!S.h) return 'Стандартная';
    if (S.h >= fullH() - 1) return 'На весь экран';
    const d = Math.round(S.h - natural());
    return `${d > 0 ? '+' : '−'}${Math.abs(d)} pt`;
  };

  // докрутить до верха или до «график на весь экран»
  const chartTop = () => chartEl.offsetTop;
  function snapScroll() {
    const max = scroller.scrollHeight - scroller.clientHeight; if (max <= 0) return;
    const pts = [0, Math.min(max, chartTop())]; const t = scroller.scrollTop;
    const best = pts.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a));
    if (Math.abs(best - t) > 1) scroller.scrollTo({ top: best, behavior: 'smooth' });
  }
  let snapT = 0;
  scroller.addEventListener('scroll', () => {
    clearTimeout(snapT);
    if (!scroller.dataset.drag) snapT = setTimeout(snapScroll, 140);
  }, { passive: true });

  /* Вертикальный свайп по графику (src/app.js): график держит касание сам
     (touch-action: none), поэтому экран скроллим отсюда. */
  const canScroll = () => scroller.scrollHeight > scroller.clientHeight + 1;
  let vs = null;
  function vscrollStart(clientY) { vs = { y0: clientY, t0: scroller.scrollTop, last: clientY, t: performance.now(), v: 0 }; scroller.dataset.drag = '1'; }
  function vscrollMove(clientY) {
    if (!vs) return;
    const now = performance.now();
    vs.v = (clientY - vs.last) / Math.max(1, now - vs.t); vs.last = clientY; vs.t = now;
    scroller.scrollTop = vs.t0 - (clientY - vs.y0);
  }
  function vscrollEnd() {
    if (!vs) return;
    const v = vs.v; vs = null; delete scroller.dataset.drag;
    // бросок — к положению по направлению, иначе к ближайшему
    const max = scroller.scrollHeight - scroller.clientHeight;
    if (Math.abs(v) > 0.4) scroller.scrollTo({ top: v < 0 ? Math.min(max, chartTop()) : 0, behavior: 'smooth' });
    else snapScroll();
  }

  /* ── Остальные настройки ─────────────────────────────────── */
  function applyOpts() {
    chart.opts.priceLine = S.priceLine;
    chart.opts.volume = S.volume;
    chart.opts.grid = S.grid;
    chart.opts.log = S.log;
    M.rightGap = Math.max(8, RGAP0 + (S.rofs - 3) * M.pitch);
    screenEl.classList.toggle('is-nav-off', !S.nav);
    if (chart.series) chart.pan = chart.clampPan(chart.pan);
    chart.invalidate();
  }
  const isDefault = () => Object.keys(DEF).every((k) => S[k] === DEF[k]);
  const paintReset = () => { resetBtn.disabled = isDefault(); };

  let tab = 'set';
  function render() {
    if (tab === 'sty') { body.innerHTML = '<div class="scard"><div class="sempty">Цвета свечей, линий и фона. В этой итерации не настраиваются.</div></div>'; return; }
    const sw = (list) => `<div class="scard">${list.map(([k, l]) => `<label class="sswr" data-k="${k}"><span>${l}</span><input type="checkbox" class="switch" ${S[k] ? 'checked' : ''} aria-label="${l}"></label>`).join('')}</div>`;
    body.innerHTML = `
      <div class="scard is-pad">
        <div class="sstep"><div class="sstep__box"><span>Отступ справа</span><b data-v="rofs">${S.rofs}</b></div>
          <button type="button" data-st="rofs" data-d="-1" aria-label="Уменьшить отступ">${icon('M4 8h8')}</button><button type="button" data-st="rofs" data-d="1" aria-label="Увеличить отступ">${icon('M4 8h8M8 4v8')}</button></div>
        <div class="sstep"><div class="sstep__box"><span>Интервал</span><b data-v="intv">${S.intv.toFixed(1)}</b></div>
          <button type="button" data-st="intv" data-d="-0.5" aria-label="Уменьшить интервал">${icon('M4 8h8')}</button><button type="button" data-st="intv" data-d="0.5" aria-label="Увеличить интервал">${icon('M4 8h8M8 4v8')}</button></div>
      </div>
      <div class="scard is-pad is-height"><div class="shrow"><span id="hLbl">Высота графика</span><b data-hval></b></div>
        <div class="tsld" data-hs tabindex="0" role="slider" aria-labelledby="hLbl"><i class="tsld__tr"></i><i class="tsld__fl"></i><b class="tsld__kn"></b></div></div>
      ${sw(SW1)}${sw(SW2)}`;
    paintH(); bindH();
  }
  function paintH() {
    const el = body.querySelector('[data-hs]'); if (!el) return;
    const full = fullH(); const f = ((curH() - H_MIN) / Math.max(1, full - H_MIN)) * 100;
    el.querySelector('.tsld__fl').style.width = `${f}%`; el.querySelector('.tsld__kn').style.left = `${f}%`;
    el.setAttribute('aria-valuemin', String(H_MIN)); el.setAttribute('aria-valuemax', String(Math.round(full)));
    el.setAttribute('aria-valuenow', String(Math.round(curH()))); el.setAttribute('aria-valuetext', hLabel());
    body.querySelector('[data-hval]').textContent = hLabel();
  }
  function bindH() {
    const el = body.querySelector('[data-hs]'); let on = false;
    const mv = (e) => { const r = el.getBoundingClientRect(); const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); setHeight(H_MIN + f * (fullH() - H_MIN)); paintH(); };
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); on = true; el.classList.add('is-drag'); el.setPointerCapture(e.pointerId); sheet.classList.add('is-peek'); mv(e); });
    el.addEventListener('pointermove', (e) => { if (on) mv(e); });
    const up = () => { if (!on) return; on = false; el.classList.remove('is-drag'); sheet.classList.remove('is-peek'); save(); paintReset(); };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    // шторка свайпом не должна уезжать, пока тянут ручку
    el.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    el.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (!d) return; e.preventDefault();
      setHeight(curH() + d * (e.shiftKey ? 40 : 10)); paintH(); save(); paintReset();
    });
  }
  body.addEventListener('click', (e) => {
    const st = e.target.closest('[data-st]');
    if (st) {
      const k = st.dataset.st; const d = +st.dataset.d; tick();
      if (k === 'rofs') { S.rofs = Math.max(0, Math.min(20, S.rofs + d)); body.querySelector('[data-v="rofs"]').textContent = S.rofs; applyOpts(); } else { S.intv = Math.max(0.5, Math.min(5, Math.round((S.intv + d) * 10) / 10)); body.querySelector('[data-v="intv"]').textContent = S.intv.toFixed(1); }
      save(); paintReset();
    }
  });
  body.addEventListener('change', (e) => {
    const row = e.target.closest('.sswr'); if (!row) return;
    const k = row.dataset.k; S[k] = e.target.checked; tick();
    applyOpts();
    if (k === 'nav') { applyHeight(); paintH(); }
    save(); paintReset();
  });
  for (const b of sheet.querySelectorAll('.settabs button')) {
    b.addEventListener('click', () => {
      tab = b.dataset.t;
      for (const x of sheet.querySelectorAll('.settabs button')) { x.classList.toggle('is-active', x === b); x.setAttribute('aria-selected', String(x === b)); }
      render();
    });
  }
  resetBtn.addEventListener('click', () => { Object.assign(S, DEF); save(); applyOpts(); applyHeight(); render(); paintReset(); });

  let h0 = 0;
  function open() { h0 = curH(); render(); paintReset(); openSheet(sheet); }
  // высоту поменяли и график не влез — показываем его: экран вниз, график на весь экран
  // (следим только за закрытием: класс в обработчике не трогаем — иначе
  // наблюдатель будил бы сам себя)
  let wasOpen = false;
  new MutationObserver(() => {
    const isOpen = sheet.classList.contains('is-open');
    if (isOpen === wasOpen) return;
    wasOpen = isOpen;
    if (isOpen) return;
    if (Math.abs(curH() - h0) > 1 && canScroll()) setTimeout(() => scroller.scrollTo({ top: Math.min(scroller.scrollHeight - scroller.clientHeight, chartTop()), behavior: 'smooth' }), 260);
    h0 = curH();
  }).observe(sheet, { attributes: true, attributeFilter: ['class'] });
  for (const b of document.querySelectorAll('[data-set-btn]')) b.addEventListener('click', () => { tick(); open(); });

  // экран поменял высоту (поворот, клавиатура, другие панели) — пересчитать
  new ResizeObserver(() => applyHeight()).observe(scroller);

  applyOpts();
  applyHeight();
  return { canScroll, vscrollStart, vscrollMove, vscrollEnd, close: () => closeSheet(sheet), reset: () => { scroller.scrollTop = 0; } };
}
