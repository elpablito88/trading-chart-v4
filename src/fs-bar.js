/**
 * Нижний тулбар fullscreen (Figma «Fullscreen toolbar», 6135:652701): две
 * страницы — график (Toolbar 6128:244112) и торговля (Trade 6128:243981),
 * меняются горизонтальным свайпом по тулбару.
 *
 * Механика — как у адресной строки Safari на iPhone. Нажали — центральные
 * плашки выше на 4 и остаются такими до конца докатки. Плашки едут за
 * пальцем (следующая — через gap 28 от текущей), а дойдя до границы окна
 * (12 от боковых кнопок), не уходят под край, а сжимаются до нуля: входящая
 * в начале пути и уходящая в конце — нулевой ширины; содержимое
 * стоит на месте несжатой плашки и режется её краем, к середине пути гаснет
 * (в середине обе плашки пустые). Боковые кнопки остаются на месте: до
 * середины прежние сжимаются к половине и гаснут, после — новые вырастают
 * из половины и проявляются. Отпустили — докатка к ближайшей странице или в
 * сторону броска.
 *
 * Всё рисуется из одного числа p ∈ [0, 1] (за краями — с резиной), разметка
 * и размеры — в styles.css (.fsbar).
 *
 * В горизонтальном режиме (setLandscape) тулбар — колонка справа только со
 * страницей графика: свайпа нет, раскладка целиком в CSS (.is-landscape).
 */

const SLOP = 8;           // px — горизонталь больше этого и больше вертикали: свайп
const RUBBER = 0.35;      // сопротивление за крайними страницами, как у карусели
const VELOCITY_WINDOW = 50; // мс — скорость по последним точкам (как в carousel.js)
const MIN_FLING = 0.25;   // px/мс — быстрее: листаем в сторону броска, даже до середины не дотянув
// докатка — ease-out cubic, как у карусели и кнопки возврата к свечам (360)
const T_SNAP = 360;
const T_MIN = 200;
const T_MAX = 500;
const SIDE_MIN = 0.5;     // боковые кнопки в середине пути — вдвое меньше
const EDGE = 12;          // граница окна плашек — в 12 от боковых кнопок
const GAP = 28;           // между уходящей и входящей плашкой — gap 28, как в Trade
const PLATE_FADE = 8;     // уже 8 — капсула гаснет, чтобы не мелькала волосяная линия

const clamp01 = (v) => Math.min(1, Math.max(0, v));

export function initFsBar(root, { onPage } = {}) {
  const row = root.querySelector('.fsbar__row');
  const dots = root.querySelector('.fsbar__dots');
  const pages = [...root.querySelectorAll('.fsbar__page')];
  const inners = pages.map((pg) => pg.firstElementChild);
  const contents = pages.map((pg) => [...pg.querySelectorAll('.fsbar__group > *, .fsacct > *')]);
  const slots = [0, 1].map((i) => [...root.querySelectorAll(`.fsbar__slot[data-page="${i}"]`)]);
  const acct = root.querySelector('.fsacct');
  const acctName = acct.querySelector('.fsacct__name');

  let p = 0;          // видимая позиция: 0 — график, 1 — торговля
  let page = 0;
  let drag = null;
  let raf = 0;
  let swallowClick = false;
  let pressed = false;
  let landscape = false;

  /* Геометрия в координатах ряда (без px 28 тулбара). Плашка страницы —
     по центру между её боковыми кнопками: Mid 1 (160, по содержимому) между
     H1 60 и шестерёнкой, Mid 2 между кнопками 48 через gap 28 — 185 */
  let geo = null;
  function measure() {
    const W = row.clientWidth;
    if (!W) return false;
    const box = (i) => {
      const l = slots[i].find((el) => el.classList.contains('is-left'));
      const r = slots[i].find((el) => el.classList.contains('is-right'));
      return [l.offsetLeft + l.offsetWidth, r.offsetLeft];
    };
    const [a0, b0] = box(0);
    const [a1, b1] = box(1);
    const w0 = inners[0].offsetWidth;
    const w1 = b1 - a1 - 2 * GAP;
    const l0 = (a0 + b0 - w0) / 2;
    const l1 = a1 + GAP;
    const lo = Math.max(a0, a1) + EDGE;
    const hi = Math.min(b0, b1) - EDGE;
    geo = {
      lo,
      hi,
      rest: [[l0, w0], [l1, w1]],
      // входящая плашка стоит через GAP от правого края текущей. На экране
      // шире 393 между плашкой и границей окна запас больше, и через GAP она
      // уже была бы внутри окна — тогда шаг больше: в покое входящая всегда
      // за правой границей (ширина 0), а уходящая в конце — за левой
      pitch: Math.max(l0 + w0 + GAP - l1, hi - l1, l0 + w0 - lo),
    };
    inners[1].style.width = `${w1}px`;
    return true;
  }
  const pitch = () => geo?.pitch || 1;

  function render() {
    if (landscape) return;
    if (!geo && !measure()) return;
    const { lo, hi, rest, pitch: P } = geo;
    pages.forEach((pg, i) => {
      // несжатая плашка: место в покое плюс сдвиг ленты
      const [l0, w] = rest[i];
      const l = l0 + (i - p) * P;
      const r = l + w;
      // у границ окна плашка сжимается — до нуля, прижатая к границе
      let L = Math.max(l, lo);
      let R = Math.min(r, hi);
      if (L > R) { if (l > hi) L = R = hi; else L = R = lo; }
      const width = R - L;
      pg.style.width = `${width.toFixed(2)}px`;
      pg.style.transform = `translate3d(${L.toFixed(2)}px, -50%, 0)`;
      inners[i].style.transform = `translate3d(${(l - L).toFixed(2)}px, 0, 0)`;
      const d = Math.abs(p - i);
      const plate = clamp01(width / PLATE_FADE);
      pg.style.opacity = plate;
      pg.style.visibility = plate <= 0.001 ? 'hidden' : '';
      const o = clamp01(1 - d * 2);
      for (const n of contents[i]) n.style.opacity = o;
      pg.style.pointerEvents = o < 0.5 ? 'none' : '';
    });
    const q = clamp01(p);
    // прежние: сжимаются до середины, содержимое гаснет чуть раньше
    // (0…0,45), плашка — вокруг середины (0,4…0,6), чтобы смена не мигала
    const s0 = 1 - (1 - SIDE_MIN) * clamp01(q / 0.5);
    const c0 = 1 - clamp01(q / 0.45);
    const o0 = 1 - clamp01((q - 0.4) / 0.2);
    // новые: проявляются с 0,45 и растут из половины со второй половины пути
    const s1 = SIDE_MIN + (1 - SIDE_MIN) * clamp01((q - 0.5) / 0.5);
    const o1 = clamp01((q - 0.45) / 0.55);
    // обратный путь (с торговли на график) — те же формулы: q убывает
    side(slots[0], s0, o0, c0);
    side(slots[1], s1, o1, 1);
    dots.style.setProperty('--k', q.toFixed(3));
  }

  function side(list, scale, opacity, content) {
    for (const el of list) {
      el.style.transform = scale === 1 ? '' : `scale(${scale.toFixed(3)})`;
      el.style.opacity = opacity;
      el.style.visibility = opacity <= 0.001 ? 'hidden' : '';
      el.style.pointerEvents = opacity < 0.5 ? 'none' : '';
      const inner = el.querySelector('.fsbar__group > *');
      if (inner) inner.style.opacity = content;
    }
  }

  /* ── Докатка ────────────────────────────────────────────── */
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  /** К странице to; v — скорость пальца в px/мс (для стыковки без рывка). */
  function animateTo(to, v = 0) {
    stop();
    const from = p;
    const D = to - from;
    const done = () => {
      p = to;
      render();
      if (!drag) setPressed(false);
      if (page !== to) { page = to; onPage?.(page); }
    };
    if (Math.abs(D) < 0.001) { done(); return; }
    // ease-out cubic: начальная скорость 3D/T — подбираем T под палец
    const vp = -v / pitch();
    let T = T_SNAP;
    if (vp && Math.sign(vp) === Math.sign(D)) T = Math.max(T_MIN, Math.min(T_MAX, (3 * Math.abs(D)) / Math.abs(vp)));
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / T);
      p = from + D * (1 - (1 - t) ** 3);
      render();
      if (t < 1) raf = requestAnimationFrame(step);
      else { raf = 0; done(); }
    };
    raf = requestAnimationFrame(step);
  }

  /* ── Жест ───────────────────────────────────────────────── */
  function setPressed(on) {
    if (pressed === on) return;
    pressed = on;
    root.classList.toggle('is-pressed', on);
  }

  root.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    if (drag || landscape) return;
    stop();
    // нажатие по центральной части (не по боковой кнопке) — плашки +4
    if (!e.target.closest('.fsbar__slot')) setPressed(true);
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, p0: p, moved: false, samples: [{ t: e.timeStamp, x: e.clientX }] };
  });

  root.addEventListener('pointermove', (e) => {
    const g = drag;
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x0;
    const dy = e.clientY - g.y0;
    if (!g.moved) {
      if (Math.abs(dy) > SLOP && Math.abs(dy) > Math.abs(dx)) { drag = null; release(); return; }
      if (Math.abs(dx) <= SLOP || Math.abs(dx) <= Math.abs(dy)) return;
      g.moved = true;
      setPressed(true);   // свайп и от боковой кнопки поднимает плашки
      g.x0 = e.clientX;   // без скачка на величину порога
      try { root.setPointerCapture(e.pointerId); } catch { /* синтетические события */ }
    }
    let raw = g.p0 - (e.clientX - g.x0) / pitch();
    if (raw < 0) raw *= RUBBER;
    else if (raw > 1) raw = 1 + (raw - 1) * RUBBER;
    p = raw;
    render();
    g.samples.push({ t: e.timeStamp, x: e.clientX });
    while (g.samples.length > 2 && e.timeStamp - g.samples[0].t > VELOCITY_WINDOW) g.samples.shift();
  });

  // отпустили без свайпа — плашки обратно, если лента стоит на странице
  const release = () => { if (!raf) setPressed(false); };

  const end = (e) => {
    const g = drag;
    if (!g || e.pointerId !== g.id) return;
    drag = null;
    if (!g.moved) {
      // касание прервало докатку — докатываем дальше
      if (p !== page && !raf) animateTo(p > 0.5 ? 1 : 0);
      else release();
      return;
    }
    // касание стало свайпом — click по кнопке под пальцем не засчитываем
    swallowClick = true;
    setTimeout(() => { swallowClick = false; }, 0);
    const a = g.samples[0];
    const b = g.samples[g.samples.length - 1];
    const v = e.type === 'pointercancel' || b.t === a.t ? 0 : (b.x - a.x) / (b.t - a.t);
    let to;
    if (Math.abs(v) > MIN_FLING) to = v < 0 ? 1 : 0;
    else to = p > 0.5 ? 1 : 0;
    animateTo(to, v);
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  root.addEventListener('click', (e) => {
    if (!swallowClick) return;
    e.stopPropagation();
    e.preventDefault();
  }, true);

  /* ── Имя счёта: не влезает — вариант «Overflow» (6128:244343) ── */
  function syncAccount() {
    acct.classList.remove('is-overflow');
    if (acctName.scrollWidth > acctName.clientWidth + 0.5) acct.classList.add('is-overflow');
  }

  // ряд получает ширину при входе в fullscreen (до него тулбар скрыт)
  new ResizeObserver(() => { if (!landscape && measure()) { render(); syncAccount(); } }).observe(row);

  /** Горизонтальный режим: только страница графика, раскладка — из CSS. */
  function setLandscape(on) {
    if (landscape === on) return;
    landscape = on;
    stop();
    drag = null;
    setPressed(false);
    p = 0;
    if (page !== 0) { page = 0; onPage?.(page); }
    if (on) {
      // inline-стили свайпа мешали бы колонке — снимаем
      const els = [...pages, ...inners, ...slots.flat(), ...contents.flat(), ...slots.flat().map((el) => el.querySelector('.fsbar__group > *')).filter(Boolean)];
      for (const el of els) el.removeAttribute('style');
      dots.style.removeProperty('--k');
    } else {
      geo = null;
      if (measure()) { render(); syncAccount(); }
    }
  }
  render();

  return {
    get page() { return page; },
    setPage(i, animate = true) { if (animate) animateTo(i); else { stop(); p = page = i; render(); } },
    setAccountName(name) { acctName.textContent = name; syncAccount(); },
    setLandscape,
  };
}
