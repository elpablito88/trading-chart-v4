/**
 * Расширенные настройки индикатора — шторка (Figma «Indicator Advanced
 * Settings», 3189:121055: Settings: closed / mid open / max open).
 *
 * Шторка — это сам тулбар выделения (вариант Б). Grabber и карусель
 * остаются её шапкой, тулбар растёт вверх, панель быстрых настроек внизу
 * гаснет, на её месте проявляется Action bar настроек. Элементы шапки не
 * подменяются — нет морганий, и кажется, что настройки были спрятаны ниже
 * экрана.
 *
 * Высоты: closed — тулбар как есть (142 в макете), mid — 420 (Figma
 * Update, 3848:33957, на любом экране, но не выше max), max — до 54 от
 * верха экрана (в макете шторка 798 при экране 852).
 *
 * Тянут за grabber и карусель (в макете — карусель и 16 над ней); карусель
 * вертикаль не забирает (src/carousel.js). В открытой шторке тянется и
 * содержимое: в mid любой вертикальный жест ведёт шторку — так «прокрутка»
 * разворачивает её на всю высоту, — в max это обычная прокрутка, и только
 * вниз от верха списка жест снова у шторки.
 *
 * Отпустили — точку остановки проецируем по скорости (как у карусели и
 * UIScrollView) и встаём на ближайшую высоту: обычный свайп из closed
 * приходит в mid, сильный бросок вниз из max минует mid и закрывает.
 * Свободную высоту между mid и max пробовали — на iPhone при фокусе поля
 * шторка и экран под ней прыгали (iOS сдвигает видимую область к полю), а
 * прокрутка ощущалась хуже. Вернули две высоты.
 *
 * Свайп вверх по содержимому ниже max сначала поднимает шторку, а дойдя до
 * max, тем же жестом прокручивает содержимое — без второго свайпа, как в
 * нативных шторках; после отпускания прокрутка докатывается по инерции.
 *
 * Горизонтальный режим (Figma FullScreen.Landscape, 6133:403910;
 * landscape = true): тулбар — колонка справа, настройки — панель 400 у
 * правого края во всю высоту. Открывается смахиванием влево по колонке
 * (или тапом по заголовку в карусели), закрывается смахиванием вправо по
 * панели или тапом мимо. Промежуточных высот нет — только сдвиг по x
 * (--adv-x); прокручивается панель целиком, футер едет вместе с
 * содержимым (styles.css, .is-landscape).
 */

const MID = 420;          // Settings: mid open, px (Update, 3848:33957)
const MAX_TOP = 62;       // Settings: max open — от верха экрана, вплотную к статус-бару (iPhone 17: 62)
const SAFE_GAP = 0;       // как у шторок на всю высоту — без зазора под статус-баром
const SLOP = 6;           // px — до этого касание ещё может оказаться тапом
const RUBBER = 0.2;       // сопротивление за max и ниже closed
const PROJECT = 250;      // мс инерции: куда шторка доехала бы сама
const SCROLL_DECEL = 0.995; // затухание докатки прокрутки за мс (после передачи жеста)
const FLICK = 0.3;        // px/мс — медленнее считаем, что палец остановился
// Сразу в max из closed — сильный бросок, и палец успел пронести шторку:
// резкий короткий смах (случайный) по-прежнему приходит в mid. Подбирать
// на телефоне: обычный свайп — около 0,5–0,8 px/мс
const FULL_V = 1.2;       // px/мс — бросок от этой скорости (1,0 — пробивало слишком легко)
const FULL_DIST = 200;    // px — шторка поднялась хотя бы на столько от closed (≈ половина mid; 100 — слишком легко)
const VELOCITY_WINDOW = 50;
// докатка: ease-out cubic, начальная скорость совпадает со скоростью пальца
const T_MIN = 240;
const T_MAX = 480;
const T_SNAP = 360;       // без броска — и выезд снизу из шторки индикаторов
// бросок на закрытие — равномерно, со скоростью пальца (не медленнее
// CLOSE_SPEED): замедление в конце выглядело как торможение перед ударом
const CLOSE_SPEED = 1.5;  // px/мс
const T_CLOSE_MIN = 120;
const T_CLOSE_MAX = 300;
const LAND_W = 400;       // горизонтальный: ширина панели (Indicator.Select.Mobile 400)
const LAND_FLICK = 0.3;   // px/мс — бросок решает, открыть или закрыть, даже до середины

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class AdvSheet {
  /**
   * el — тулбар; scrim — подложка; body — прокручиваемое содержимое.
   * enabled() — можно ли сейчас тянуть (вариант Б, выделен индикатор).
   * onEnter() — тулбар становится шторкой (закрыть палитру и т. п.);
   * onExit() — шторка закрылась (тулбар снова тулбар).
   */
  constructor({ el, scrim, body, screen, navbar, enabled, onEnter, onExit }) {
    this.el = el;
    this.scrim = scrim;
    this.body = body;
    this.screen = screen;
    this.navbar = navbar;
    this.enabled = enabled;
    this.onEnter = onEnter;
    this.onExit = onExit;
    this.h = null;          // высота шторки; null — тулбар в обычном виде
    this.hc = 0;            // высота закрытого тулбара
    this.shift = 0;         // сдвиг вниз: выезд снизу и уход за край
    this.anim = null;
    this.drag = null;
    this.landscape = false;
    this.x = 0;             // горизонтальный: сдвиг панели вправо, 0 — открыта

    scrim.addEventListener('click', () => this.snapTo('closed'));
    this._bindGestures();
  }

  get active() { return this.h != null; }

  /** max open: до 63 от верха, но не выше статус-бара в установленном PWA. */
  get hmax() {
    const top = Math.max(MAX_TOP, (parseFloat(getComputedStyle(this.navbar).paddingTop) || 0) + SAFE_GAP);
    return Math.round(this.screen.getBoundingClientRect().height - top);
  }

  get state() {
    if (!this.active) return 'closed';
    if (this.landscape) return this.x < LAND_W / 2 ? 'max' : 'closed';
    if (this.h >= this.hmax - 1) return 'max';
    return this.h > this.hc + 1 ? 'mid' : 'closed';
  }

  heightOf(state) {
    const max = this.hmax;
    if (state === 'max') return max;
    if (state === 'mid') return Math.min(MID, max);
    return this.hc;
  }

  /* ── Состояние ─────────────────────────────────────────── */

  _enter() {
    if (this.active) return;
    if (this.landscape) {
      this.h = 0;
      this.el.classList.add('is-sheet', 'is-expanded', 'is-max');
      this.el.style.setProperty('--adv-p', '1');
      this.scrim.classList.add('is-active');
      this.el.scrollTop = 0;
      this.onEnter?.();
      this._setX(LAND_W);
      return;
    }
    this.hc = this.el.offsetHeight;
    this.el.style.setProperty('--adv-hc', `${this.hc}px`);
    this.el.classList.add('is-sheet');
    this.scrim.classList.add('is-active');
    this.body.scrollTop = 0;
    this.onEnter?.();
    this._set(this.hc, 0);
  }

  _exit() {
    this._stop();
    this.h = null;
    this.shift = 0;
    this.el.classList.remove('is-sheet', 'is-expanded', 'is-max');
    for (const p of ['height', '--adv-p', '--adv-shift', '--adv-hc', '--adv-x']) this.el.style.removeProperty(p);
    this.x = 0;
    this.scrim.classList.remove('is-active');
    this.scrim.style.opacity = '';
    this.onExit?.();
  }

  /** Горизонтальный: сдвиг панели вправо (0 — открыта, LAND_W — за краем). */
  _setX(x) {
    this.x = x;
    this.el.style.setProperty('--adv-x', `${x.toFixed(1)}px`);
  }

  /** Горизонтальный: докатка до x; v — скорость пальца, px/мс (+ — вправо). */
  _animateX(x, v = 0, done) {
    this._stop();
    const x0 = this.x;
    const D = x - x0;
    let T = T_SNAP;
    if (v && Math.sign(v) === Math.sign(D) && Math.abs(D) > 0.5) T = clamp((3 * Math.abs(D)) / Math.abs(v), T_MIN, T_MAX);
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / T);
      this._setX(x0 + D * (1 - (1 - t) ** 3));
      if (t < 1) this.anim.raf = requestAnimationFrame(step);
      else { this.anim = null; done?.(); }
    };
    this.anim = { raf: requestAnimationFrame(step) };
  }

  /** Высота и сдвиг шторки; от них — прозрачности панелей и подложки. */
  _set(h, shift = 0) {
    this.h = h;
    this.shift = shift;
    const mid = this.heightOf('mid');
    const p = clamp((h - this.hc) / Math.max(1, mid - this.hc), 0, 1);
    this.el.style.height = `${h.toFixed(1)}px`;
    this.el.style.setProperty('--adv-p', p.toFixed(3));
    this.el.style.setProperty('--adv-shift', `${shift.toFixed(1)}px`);
    // Подложка темнеет только на пути от mid к max: в mid график над
    // шторкой виден без затемнения — на нём видно, что меняют настройки.
    // Тап по ней в mid по-прежнему закрывает шторку.
    const q = clamp((h - mid) / Math.max(1, this.hmax - mid), 0, 1);
    this.scrim.style.opacity = (q * (1 - clamp(shift / h, 0, 1))).toFixed(3);
    // панель быстрых настроек и Action bar на одном месте: кликабельна та,
    // что видна больше
    this.el.classList.toggle('is-expanded', p >= 0.5);
    this.el.classList.toggle('is-max', h >= this.hmax - 1);
  }

  /* ── Анимация ──────────────────────────────────────────── */

  _stop() {
    if (this.anim) cancelAnimationFrame(this.anim.raf);
    this.anim = null;
  }

  /**
   * x(t) = from + D·(1 − (1 − t/T)³); T подбираем под скорость пальца v.
   * linear — без замедления, со скоростью пальца (бросок на закрытие).
   */
  _animate({ h, shift = 0, v = 0, done, linear = false }) {
    this._stop();
    const h0 = this.h;
    const s0 = this.shift;
    const D = h - h0;
    let T = T_SNAP;
    if (linear) {
      T = clamp(Math.abs(D) / Math.max(Math.abs(v), CLOSE_SPEED), T_CLOSE_MIN, T_CLOSE_MAX);
    } else if (v && Math.sign(v) === Math.sign(D) && Math.abs(D) > 0.5) {
      T = clamp((3 * Math.abs(D)) / Math.abs(v), T_MIN, T_MAX);
    }
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / T);
      const k = linear ? t : 1 - (1 - t) ** 3;
      this._set(h0 + D * k, s0 + (shift - s0) * k);
      if (t < 1) this.anim.raf = requestAnimationFrame(step);
      else { this.anim = null; done?.(); }
    };
    this.anim = { raf: requestAnimationFrame(step) };
  }

  /** Встать на высоту state ('closed' | 'mid' | 'max'); v — скорость, px/мс. */
  snapTo(state, v = 0) {
    if (!this.active) return;
    if (this.landscape) {
      if (state === 'closed') this._animateX(LAND_W, v, () => this._exit());
      else this._animateX(0, v);
      return;
    }
    const h = this.heightOf(state);
    const close = state === 'closed';
    this._animate({ h, v, linear: close && v < -FLICK, done: close ? () => this._exit() : null });
  }

  /**
   * Открыть настройки. fromBelow — шторка выезжает из-за нижнего края
   * сразу на нужной высоте (вход из шторки индикаторов), иначе тулбар
   * вырастает в неё.
   */
  open(state = 'mid', { fromBelow = false } = {}) {
    this._enter();
    if (this.landscape) { this._animateX(0); return; }
    const h = this.heightOf(state);
    if (fromBelow) {
      this._set(h, h);
      this._animate({ h, shift: 0 });
    } else {
      this._animate({ h });
    }
  }

  /** Тулбар закрывается целиком (удалили индикатор) — шторка уходит вниз. */
  dismiss() {
    if (!this.active) return;
    if (this.landscape) { this._animateX(LAND_W, 0, () => this._exit()); return; }
    this._animate({ h: this.h, shift: this.h, done: () => this._exit() });
  }

  /** Докатка прокрутки содержимого: скорость v (px/мс) гаснет по SCROLL_DECEL. */
  _fling(v) {
    this._stopScroll();
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(32, now - last);
      last = now;
      const before = this.body.scrollTop;
      this.body.scrollTop += v * dt;
      v *= SCROLL_DECEL ** dt;
      // упёрлись в конец или почти остановились
      if (Math.abs(v) < 0.02 || this.body.scrollTop === before) { this.scrollRaf = 0; return; }
      this.scrollRaf = requestAnimationFrame(step);
    };
    this.scrollRaf = requestAnimationFrame(step);
  }

  _stopScroll() {
    if (this.scrollRaf) cancelAnimationFrame(this.scrollRaf);
    this.scrollRaf = 0;
  }

  /** Сразу вернуть тулбар в обычный вид (смена варианта). */
  reset() { if (this.active) this._exit(); }

  /** Экран поменял высоту — max open держится у верха. */
  relayout() {
    // открыта клавиатура — шторка стоит как стояла, двигается только
    // содержимое (iOS может на миг поменять размеры окна)
    if (this.landscape || !this.active || this.anim || this.drag?.active || this.el.classList.contains('is-editing')) return;
    if (this.state === 'max' || this.h > this.hmax) this._set(this.hmax, this.shift);
  }

  /* ── Жесты ─────────────────────────────────────────────── */

  _start(x, y, target, mouse = false) {
    this._stopScroll();   // касание останавливает докатку прокрутки
    if (this.landscape) { this._startX(x, y, target, mouse); return; }
    const head = target.closest?.('.charttb__grabber, .slidenav');
    const body = this.active && target.closest?.('.advbody');
    if (!head && !body) return;
    if (!this.active && !this.enabled()) return;
    this.drag = { x0: x, y0: y, head: !!head, mouse, active: false, samples: [] };
  }

  _move(x, y, e) {
    const g = this.drag;
    if (!g) return;
    if (g.land) { this._moveX(x, y, e); return; }
    if (!g.active) {
      const dx = x - g.x0;
      const dy = y - g.y0;
      if (Math.hypot(dx, dy) < SLOP) return;
      // вбок — это карусель или кнопки, не шторка; полоса в скрабе — тоже не шторка
      if (Math.abs(dx) >= Math.abs(dy) || this.el.classList.contains('is-scrubbing')) { this.drag = null; return; }
      // В max содержимое прокручивается само; шторка — только вниз от верха.
      // Мышью браузер содержимое не таскает — прокручиваем сами (atMax).
      g.atMax = !g.head && this.state === 'max';
      if (g.atMax && !g.mouse && (dy < 0 || this.body.scrollTop > 0)) { this.drag = null; return; }
      this._stop();
      this._enter();
      g.active = true;
      g.y0 = y;
      // выезд снизу оборван — тянем от видимой высоты, верх шторки на месте
      g.h0 = this.h - this.shift;
      g.from = this.h - this.shift <= this.hc + 1 ? 'closed' : 'open';
      g.st0 = this.body.scrollTop;
      this._stopScroll();
    }
    e?.preventDefault();
    const now = performance.now();
    const max = this.hmax;
    // мышью из max: ход пальца сначала прокручивает содержимое, а от его
    // начала — тянет шторку вниз, одним жестом
    const raw = g.h0 + (g.y0 - y) + (g.atMax ? g.st0 : 0);
    let h = raw;
    let shift = 0;
    if (g.atMax && raw >= max) {
      h = max;
      this.body.scrollTop = raw - max;
      g.scrolled = true;
    } else if (g.atMax && raw > this.hc) {
      this.body.scrollTop = 0;
    } else if (raw > max) {
      // за содержимое: шторка дошла до max — дальше палец прокручивает его
      if (g.head) h = max + (raw - max) * RUBBER;
      else { h = max; this.body.scrollTop = g.st0 + (raw - max); g.scrolled = true; }
    } else if (raw < this.hc) { h = this.hc; shift = (this.hc - raw) * RUBBER; }
    this._set(h, shift);
    g.samples.push({ t: now, h: raw });
    while (g.samples.length > 2 && now - g.samples[0].t > VELOCITY_WINDOW) g.samples.shift();
  }

  _end() {
    const g = this.drag;
    if (g?.land) { this._endX(); return; }
    this.drag = null;
    if (!g?.active) return;
    // click от этого же касания (палец начал на кнопке) не должен её нажать
    const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
    this.el.addEventListener('click', swallow, true);
    setTimeout(() => this.el.removeEventListener('click', swallow, true), 400);

    // скорость по последним точкам, px/мс (+ — вверх, шторка растёт)
    const now = performance.now();
    const first = g.samples[0];
    const last = g.samples[g.samples.length - 1];
    const stale = !last || now - last.t > 50;   // палец остановился перед отпусканием
    const v = stale || !first ? 0 : (last.h - first.h) / Math.max(1, last.t - first.t);

    // жест ушёл в прокрутку содержимого — докатить её по инерции
    if (g.scrolled && this.h >= this.hmax - 1) {
      this._set(this.hmax, 0);
      if (v) this._fling(v);
      return;
    }
    // Палец остановился — ближайшая высота. Ещё двигался — следующая в его
    // сторону, а сильный бросок по проекции может проскочить через одну.
    // Вверх из closed — остановка в mid, кроме сильного броска с
    // дистанцией (FULL_V и FULL_DIST): тогда сразу max. В max — и если палец
    // сам довёл шторку выше mid. Вниз из max бросок по-прежнему закрывает сразу.
    const h = this.h - this.shift;
    const projected = h + v * PROJECT;
    let list = ['closed', 'mid', 'max'];
    const full = v >= FULL_V && h - this.hc >= FULL_DIST;
    if (v > FLICK && g.from === 'closed' && h < this.heightOf('mid')) list = [full ? 'max' : 'mid'];
    else if (v > FLICK) list = list.filter((s) => this.heightOf(s) > h + 1);
    else if (v < -FLICK) list = list.filter((s) => this.heightOf(s) < h - 1);
    if (!list.length) list = [v > 0 ? 'max' : 'closed'];
    let best = list[0];
    for (const s of list) {
      if (Math.abs(this.heightOf(s) - projected) < Math.abs(this.heightOf(best) - projected)) best = s;
    }
    if (this.shift) {
      const close = best === 'closed';
      this._animate({ h: this.heightOf(best), shift: 0, v, linear: close && v < -FLICK, done: close ? () => this._exit() : null });
    }
    else this.snapTo(best, v);
  }

  /* ── Жесты горизонтального режима ──────────────────────────
     Закрытая колонка: смахивание влево — панель едет за пальцем от правого
     края. Открытая панель: вправо — уезжает. Вертикаль — прокрутка панели,
     её не трогаем; карусель, поля и ползунки тянутся сами. */
  _startX(x, y, target, mouse) {
    if (!this.active && !this.enabled()) return;
    if (this.active ? target.closest?.('.slidenav, input, textarea, .sinput, [role="slider"], .palette') : !target.closest?.('.tbb, .charttb__grabber')) return;
    this.drag = { land: true, x0: x, y0: y, mouse, active: false, samples: [] };
  }

  _moveX(x, y, e) {
    const g = this.drag;
    if (!g.active) {
      const dx = x - g.x0;
      const dy = y - g.y0;
      if (Math.hypot(dx, dy) < SLOP) return;
      // вертикаль — прокрутка; в открытой панели — только вправо, в колонке — влево
      if (Math.abs(dy) >= Math.abs(dx) || (this.active ? dx < 0 : dx > 0)) { this.drag = null; return; }
      this._stop();
      const wasOpen = this.active;
      this._enter();
      g.active = true;
      g.x0 = x;
      g.p0 = wasOpen ? this.x : LAND_W;
    }
    e?.preventDefault();
    let px = g.p0 + (x - g.x0);
    if (px < 0) px *= RUBBER;   // левее открытой — с резиной
    this._setX(Math.min(LAND_W, px));
    const now = performance.now();
    g.samples.push({ t: now, x });
    while (g.samples.length > 2 && now - g.samples[0].t > VELOCITY_WINDOW) g.samples.shift();
  }

  _endX() {
    const g = this.drag;
    this.drag = null;
    if (!g?.active) return;
    const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
    this.el.addEventListener('click', swallow, true);
    setTimeout(() => this.el.removeEventListener('click', swallow, true), 400);
    const now = performance.now();
    const a = g.samples[0];
    const b = g.samples[g.samples.length - 1];
    const v = !b || now - b.t > 50 || !a || b.t === a.t ? 0 : (b.x - a.x) / (b.t - a.t);
    const open = Math.abs(v) > LAND_FLICK ? v < 0 : this.x < LAND_W / 2;
    this.snapTo(open ? 'max' : 'closed', v);
  }

  _bindGestures() {
    const el = this.el;
    // touch-события, а не pointer: только touchmove с preventDefault
    // отбирает жест у прокрутки содержимого на iOS (как у шторок)
    el.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) this._start(e.touches[0].clientX, e.touches[0].clientY, e.target);
      else this.drag = null;
    }, { passive: true });
    el.addEventListener('touchmove', (e) => this._move(e.touches[0].clientX, e.touches[0].clientY, e), { passive: false });
    el.addEventListener('touchend', () => this._end());
    el.addEventListener('touchcancel', () => this._end());
    // мышь — для проверки в браузере. В захвате: карусель свой pointerdown
    // дальше не пускает.
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button === 0) this._start(e.clientX, e.clientY, e.target, true);
    }, true);
    window.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') this._move(e.clientX, e.clientY, e); });
    window.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') this._end(); });
    // Колесо и тачпад (десктоп): ниже max содержимое не прокручивается —
    // вниз по нему разворачивает шторку на max, дальше обычная прокрутка;
    // вверх от начала содержимого в max — обратно в mid
    this.body.addEventListener('wheel', (e) => {
      if (this.landscape || !this.active || this.drag?.active || this.shift) return;
      const max = this.state === 'max';
      if (e.deltaY > 0 && !max) {
        e.preventDefault();
        if (!this.anim) this.snapTo('max');
      } else if (e.deltaY < 0 && max && this.body.scrollTop <= 0) {
        e.preventDefault();
        if (!this.anim) this.snapTo('mid');
      }
    }, { passive: false });
  }
}
