/**
 * Контекстное меню (Figma Context menu, 4186:36578): разметка, место и
 * появление по паттерну Bloom (joshpuckett.me/bloom), как у меню в bottom
 * bar. Вид и переходы — .ctxmenu в styles.css.
 *
 * Меню — три слоя: сам .ctxmenu несёт тень (её не режет клип), плашка
 * .ctxmenu__plate раскрывается клипом, список .ctxmenu__list выходит из
 * размытия. Клип растёт сразу по ширине и высоте — из одного из двух стартов:
 *
 *   button — меню вырастает из кнопки (Bloom Container): клип стартует с её
 *     пилюли, иконка гаснет в размытие, меню ложится поверх кнопки — его край
 *     на BUTTON_OVERLAP выше её края, левый (правый) край — на BUTTON_INSET
 *     дальше кнопки (bottom bar: кнопка на 28, меню на 16, низ на 16 выше
 *     низа кнопки). Кусок кнопки за краем меню плашка держит выступом
 *     (--ext-t / --ext-b) — открытой его срезает клип.
 *   from — меню встаёт в gap от прямоугольника (карточка, легенда, ячейка)
 *     и растёт из точки: угла на стороне источника, со стороны anchor.
 *
 * direction — куда раскрывается меню от источника (top / bottom); не влезает
 * в контейнер — переворачивается. anchor — по какому краю источника
 * выравнивается (start — левый, end — правый).
 *
 * Скольжение пальцем, как в нативном меню (референс — expo-glass-custom-menu,
 * GlassMenuSession): палец ведёт по пунктам одну плашку подсветки, смена
 * пункта — щелчок хаптики, отпускание на пункте — выбор. Ведёт и то касание,
 * которым меню открыли долгим нажатием (легенда, корзина, карточка), — палец
 * не отрывают, — и новое касание по открытому меню. Палец ловит ближайший
 * пункт в пределах SCRUB_SLACK за краем меню; дальше — подсветка гаснет,
 * отпускание ничего не выбирает. Пока палец ведёт, прокрутка и свайпы шторок
 * не начинаются (touchmove гасится, isMenuScrubbing — для своих жестов).
 */
import { tick } from './haptics.js';

const BUTTON_OVERLAP = 16;
const BUTTON_INSET = 12;
const SCRUB_SLACK = 24;   // GlassMenuSession.ScrubSlack
/* Касание, которым меню открыли, начинает вести после сдвига больше 8 —
   как порог долгого нажатия: меню из корзины ложится под палец на
   «Удалить все», и дрожание пальца с отпусканием не должно его выбрать */
const SCRUB_SLOP = 8;

/* последнее касание, пока оно на экране: меню, открытое под пальцем, сразу
   ведёт его (слушатель на window в capture — раньше всех остальных) */
let held = null;
let heldAt = null;   // где оно коснулось — от этой точки считается порог
window.addEventListener('pointerdown', (e) => { held = e.pointerId; heldAt = { x: e.clientX, y: e.clientY }; }, true);
for (const t of ['pointerup', 'pointercancel']) {
  window.addEventListener(t, (e) => { if (e.pointerId === held) held = null; }, true);
}
let scrub = null;   // { el, id, row, stop }
export const isMenuScrubbing = () => !!scrub;

/** Пустое меню: класс места (tplmenu, advmenu) и пункты — в menuList. */
export function ctxMenu(cls) {
  const el = document.createElement('div');
  el.className = `${cls} ctxmenu`;
  el.setAttribute('role', 'menu');
  el.innerHTML = '<div class="ctxmenu__plate"><div class="ctxmenu__list"></div></div>';
  // новое касание по открытому меню — сразу подсветка пункта под пальцем
  el.addEventListener('pointerdown', (e) => {
    if (!el.classList.contains('is-open') || (e.button != null && e.button !== 0)) return;
    startScrub(el, e.pointerId);
    highlight(rowAt(el, e.clientX, e.clientY));
  });
  return el;
}

export const menuList = (el) => el.querySelector('.ctxmenu__list');

/**
 * Поставить меню и раскрыть. Меню должно лежать в своём контейнере
 * (offsetParent): по нему считаются место и поля margin. Перезапускает
 * появление и с открытого.
 *   button — элемент-кнопка, из которой меню вырастает;
 *   buttonBg — цвет её плашки (у кнопки без плашки — прозрачный);
 *   from — прямоугольник источника в координатах окна; у button — её
 *     рамка по умолчанию, можно шире (значение в ячейке — на всю её высоту);
 *   inset — на сколько край меню дальше края кнопки (по умолчанию 12).
 */
export function openCtxMenu(el, {
  button = null, buttonBg = 'transparent', from = button?.getBoundingClientRect(),
  inset = BUTTON_INSET, direction = 'bottom', anchor = 'start', gap = 8, margin = 16,
} = {}) {
  // старт ставится без перехода, иначе клип поплывёт от прошлого места
  el.classList.add('is-instant');
  closeCtxMenu(el);
  const box = el.offsetParent.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let up = direction === 'top';
  let top;
  let left;
  if (button) {
    // не влезает — на другую сторону, если там места больше
    const roomUp = from.bottom - BUTTON_OVERLAP - (box.top + margin);
    const roomDown = box.bottom - margin - (from.top + BUTTON_OVERLAP);
    if (up ? roomUp < h && roomDown > roomUp : roomDown < h && roomUp > roomDown) up = !up;
    top = up ? from.bottom - BUTTON_OVERLAP - h : from.top + BUTTON_OVERLAP;
    left = anchor === 'end' ? from.right + inset - w : from.left - inset;
  } else {
    const above = from.top - gap - h;
    const below = from.bottom + gap;
    // не влезает — на другую сторону, если там места больше
    const roomUp = from.top - gap - (box.top + margin);
    const roomDown = box.bottom - margin - below;
    if (up ? roomUp < h && roomDown > roomUp : roomDown < h && roomUp > roomDown) up = !up;
    top = up ? above : below;
    left = anchor === 'end' ? from.right - w : from.left;
  }
  left = Math.max(box.left + margin, Math.min(box.right - margin - w, left));
  el.style.left = `${left - box.left}px`;
  el.style.top = `${top - box.top}px`;

  // выступ плашки под кнопку за краем меню
  const extT = button && !up ? Math.max(0, top - from.top) : 0;
  const extB = button && up ? Math.max(0, from.bottom - (top + h)) : 0;
  const pt = top - extT;   // плашка с выступом, в координатах окна
  const ph = h + extT + extB;
  let clip;
  let r;
  if (button) {
    const x = Math.max(0, from.left - left);
    const y = Math.max(0, from.top - pt);
    clip = [y, Math.max(0, w - x - from.width), Math.max(0, ph - y - from.height), x];
    r = Math.min(from.width, from.height) / 2;   // пилюля, как у Bloom без buttonRadius
  } else {
    // точка — угол со стороны источника и anchor
    const end = anchor === 'end';
    clip = [up ? ph : 0, end ? 0 : w, up ? 0 : ph, end ? w : 0];
    r = 0;
  }
  Object.entries({
    '--ext-t': `${extT}px`,
    '--ext-b': `${extB}px`,
    '--clip': clip.map((v) => `${v}px`).join(' '),
    '--clip-r': `${r}px`,
    '--bloom-bg': button ? buttonBg : 'var(--bg-base-elevated)',
    // пункты выезжают от источника: меню под ним — сверху, над ним — снизу
    '--bloom-dy': up ? '8px' : '-8px',
    '--bloom-origin': `${up ? 'bottom' : 'top'} ${anchor === 'end' ? 'right' : 'left'}`,
  }).forEach(([k, v]) => el.style.setProperty(k, v));
  el._bloomButton = button;
  void el.offsetWidth;   // стартовый кадр — клип по кнопке или точке
  el.classList.remove('is-instant');
  el.classList.add('is-open');
  button?.classList.add('is-bloom-src');
  // открыли долгим нажатием — то же касание ведёт по пунктам; подсветка —
  // со сдвига больше SCRUB_SLOP, пункт под пальцем в момент открытия не горит
  if (held != null) startScrub(el, held, heldAt);
}

/** Свернуть обратно в источник: в кнопку или в точку. */
export function closeCtxMenu(el) {
  if (!el) return;
  if (scrub?.el === el) scrub.stop();
  el.classList.remove('is-open');
  const b = el._bloomButton;
  el._bloomButton = null;
  if (!b) return;
  // иконка проявляется обратно тем же переходом, пока плашка сворачивается
  b.classList.add('is-bloom-back');
  b.classList.remove('is-bloom-src');
  setTimeout(() => b.classList.remove('is-bloom-back'), 200);
}

/* ── Скольжение пальцем ── */

/** Ближайший доступный пункт к точке; дальше SCRUB_SLACK от меню — нет. */
function rowAt(el, x, y) {
  const m = el.getBoundingClientRect();
  if (x < m.left - SCRUB_SLACK || x > m.right + SCRUB_SLACK
    || y < m.top - SCRUB_SLACK || y > m.bottom + SCRUB_SLACK) return null;
  let best = null;
  let dist = Infinity;
  for (const b of menuList(el).querySelectorAll('button:not(:disabled)')) {
    const r = b.getBoundingClientRect();
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < dist) { dist = d; best = b; }
  }
  return best;
}

/* Плашка подсветки: первая встаёт на место сразу и проявляется, дальше
   скользит за пальцем (styles.css, .ctxmenu__hl) со щелчком на каждый пункт */
function highlight(row) {
  if (!scrub || row === scrub.row) return;
  const had = scrub.row;
  scrub.row = row;
  // плашка — в самом списке: при раскрытии едет и масштабируется вместе с
  // пунктами; пункты списка вызывающий перезаписывает — ставим её заново
  const list = menuList(scrub.el);
  let hl = list.querySelector(':scope > .ctxmenu__hl');
  if (!hl) {
    hl = document.createElement('i');
    hl.className = 'ctxmenu__hl';
    list.prepend(hl);
  }
  if (!row) { hl.classList.remove('is-on'); return; }
  if (!had) hl.classList.add('is-instant');
  hl.style.transform = `translateY(${row.offsetTop}px)`;
  hl.style.height = `${row.offsetHeight}px`;
  if (!had) {
    void hl.offsetWidth;
    hl.classList.remove('is-instant');
  } else tick();
  hl.classList.add('is-on');
}

/* from — точка касания, если меню открыли им же: до сдвига больше
   SCRUB_SLOP палец не ведёт; без from (касание по меню) — ведёт сразу */
function startScrub(el, id, from = null) {
  scrub?.stop();
  const s = { el, id, row: null };
  let armed = !from;
  const move = (e) => {
    if (e.pointerId !== id) return;
    if (!armed && Math.hypot(e.clientX - from.x, e.clientY - from.y) <= SCRUB_SLOP) return;
    armed = true;
    highlight(rowAt(el, e.clientX, e.clientY));
  };
  const up = (e) => {
    if (e.pointerId !== id) return;
    const row = s.row;
    stop();
    if (!row) return;
    row.click();
    eatNextClick();   // родной click того же отпускания — уже не нужен
  };
  const cancel = (e) => { if (e.pointerId === id) stop(); };
  // палец ведёт по меню — страница под ним не прокручивается
  const still = (e) => { if (e.cancelable) e.preventDefault(); };
  function stop() {
    if (scrub !== s) return;
    highlight(null);
    scrub = null;
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true);
    window.removeEventListener('touchmove', still, { capture: true });
  }
  s.stop = stop;
  scrub = s;
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true);
  window.addEventListener('touchmove', still, { capture: true, passive: false });
}

function eatNextClick() {
  const eat = (e) => { e.stopPropagation(); e.preventDefault(); done(); };
  const done = () => { window.removeEventListener('click', eat, true); clearTimeout(t); };
  window.addEventListener('click', eat, true);
  const t = setTimeout(done, 400);
}
