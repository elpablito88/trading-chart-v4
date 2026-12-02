/**
 * SlideNav — горизонтальный ролл-пикер, как в iOS.
 *
 * Элементы стоят в ленте с равным шагом, текущий — по центру. Лента тянется
 * пальцем; на краях — резиновое сопротивление, по кругу не листается.
 * После броска лента гасит скорость и всегда останавливается так, что
 * какой-то элемент оказывается ровно в центре: точку остановки считаем
 * заранее по скорости (как UIScrollView с decelerationRate .normal) и
 * округляем до ближайшего элемента. Сильный бросок проматывает несколько.
 *
 * На каждом новом элементе — короткий щелчок (src/haptics.js).
 *
 * onChange(index) вызывается каждый раз, когда через центр проходит новый
 * элемент, — выделение на графике переключается вместе с лентой.
 *
 * Вертикальный жест лента не забирает: на пороге TAP_SLOP палец ушёл больше
 * вверх-вниз, чем вбок, — касание брошено, его ведёт шторка настроек
 * (src/adv-sheet.js), за карусель её тоже тянут.
 */

import { tick } from './haptics.js';

const PITCH = 150;        // px пальца на один элемент
/* Раскладка по Figma SlideNav (361): слоты 72 | 217 | 72. Подпись в центре —
   до 185 (слот − px 16), у соседей — до 64, прижата к центральному слоту
   (отступ 8 от него) и обрезается многоточием. Ширина и положение подписи
   плавно меняются между этими состояниями, пока лента едет. */
const SIDE_SLOT = 72;
const SIDE_TEXT = 64;
const CUR_PAD = 16;
const RUBBER = 0.35;      // сопротивление за краями ленты
/* Затухание за 1 мс. У UIScrollView .normal — 0.998, но для пикера это
   слишком скользко: бросок уезжал на полэкрана. 0.993 — проекция ≈ 142 × v,
   в 3.5 раза короче системной; сильный бросок проматывает 3–5 элементов. */
const DECEL = 0.993;
const TAP_SLOP = 6;       // px — смещение, после которого касание уже не тап
const VELOCITY_WINDOW = 50; // мс — скорость по последним точкам: шире окно
                            // захватывает медленный старт и гасит бросок
const MIN_FLING = 0.08;   // px/мс — медленнее считаем, что палец просто отпустили
const SIDE_SCALE = 14 / 15; // Figma: соседи 14, текущий 15

// время докатки ограничено: при длинном броске хвост не тянется секундами
const T_MIN = 260;
const T_MAX = 700;
const T_TAP = 360;        // тап по соседу
// Удаление текущего — 400 в сумме, в две фазы: сначала удалённый сжимается
// в ноль и гаснет (T_DEL_OUT), потом сосед подъезжает (T_DEL_IN) — не
// наслаиваясь на него. Те же 160 + 240 у содержимого шторки (styles.css,
// .advbody.is-leaving / .is-swap): в конце карусель и шторка сходятся
const T_DEL_OUT = 160;
const T_DEL_IN = 240;

/** Подпись элемента; sub — вторая строка (заявки: цена под названием,
 *  FTD-31941 v.4 «Chart toolbar»). */
function fillItem(node, x) {
  node.classList.toggle('has-sub', !!x.sub);
  if (!x.sub) { node.textContent = x.label; return; }
  node.innerHTML = `<span class="slidenav__t tnum"></span><span class="slidenav__s"></span>`;
  node.firstChild.textContent = x.label;
  node.lastChild.textContent = x.sub;
  node.lastChild.style.color = x.subColor || '';
}

export class Carousel {
  constructor(el, { onChange, onTapCurrent }) {
    this.el = el;
    this.onChange = onChange;
    this.onTapCurrent = onTapCurrent;   // тап по элементу в центре
    this.items = [];          // [{ id, label, node }]
    this.offset = 0;          // px: index × PITCH у покоящейся ленты
    this.index = -1;          // элемент, ближайший к центру
    this.anim = null;
    this.drag = null;

    el.addEventListener('pointerdown', this._down);
    el.addEventListener('pointermove', this._move);
    el.addEventListener('pointerup', this._up);
    el.addEventListener('pointercancel', this._up);
  }

  get maxOffset() { return Math.max(0, (this.items.length - 1) * PITCH); }

  /**
   * Список и выбранный элемент. Если состав и порядок не поменялись —
   * обновляем подписи на месте и, если выбран другой элемент, докатываемся
   * до него. Иначе пересобираем ленту и сразу ставим её на место.
   */
  /** fromId — при новом списке не встать сразу, а приехать к index от
   *  этого элемента (новый алерт: лента едет в конец от текущего).
   *  collapse — из списка удалили текущий: его подпись гаснет на месте, а
   *  сосед подъезжает в центр — справа (dir 1) или слева, если удалённый
   *  был последним (dir −1). */
  setItems(list, index, { animate = true, fromId = null, collapse = null } = {}) {
    const same = list.length === this.items.length
      && list.every((x, i) => x.id === this.items[i].id);
    if (same) {
      list.forEach((x, i) => {
        const it = this.items[i];
        if (it.label !== x.label || it.sub !== x.sub || it.subColor !== x.subColor) {
          it.label = x.label; it.sub = x.sub; it.subColor = x.subColor;
          fillItem(it.node, x);
          it.natural = 0;   // перемерить
        }
        it.node.style.color = x.color || '';
      });
      if (index !== this.index && !this.drag) {
        if (animate) this._animateTo(index, T_TAP, 0, { silent: true });
        else this._jump(index);
      }
      return;
    }

    this._stop();
    this.drag = null;
    // удалённый — призраком поверх новой ленты, пока гаснет
    const gone = collapse ? this.items.find((it) => !list.some((x) => x.id === it.id)) : null;
    this.el.textContent = '';
    this.items = list.map((x, i) => {
      // div, а не button: у кнопки WebKit по-своему центрирует текст по
      // вертикали, и на iPhone подписи стояли выше, чем в макете
      const node = document.createElement('div');
      node.setAttribute('role', 'button');
      node.className = 'slidenav__item';
      fillItem(node, x);
      node.style.color = x.color || '';   // индикаторы подписаны своим цветом
      node.dataset.i = String(i);
      this.el.appendChild(node);
      return { id: x.id, label: x.label, sub: x.sub, subColor: x.subColor, node, natural: 0 };
    });
    const from = fromId == null ? -1 : list.findIndex((x) => x.id === fromId);
    if (collapse && list.length) {
      this._jump(index);
      this._collapse(index, collapse.dir, T_DEL_OUT, T_DEL_IN);
      if (gone) {
        gone.node.classList.remove('is-current');
        gone.node.classList.add('is-leaving');
        this.el.appendChild(gone.node);
        requestAnimationFrame(() => gone.node.classList.add('is-gone'));
        setTimeout(() => gone.node.remove(), T_DEL_OUT + 40);
      }
    } else if (from >= 0 && from !== index) {
      this._jump(from);
      this._animateTo(index, T_TAP, 0, { silent: true });
    } else this._jump(index);
    this._watchFonts();
  }

  /** Inter может догрузиться позже — тогда ширины подписей поменяются. */
  _watchFonts() {
    if (this._fontsWatched || !document.fonts) return;
    this._fontsWatched = true;
    const remeasure = () => this.layout({ remeasure: true });
    document.fonts.ready.then(remeasure);
    document.fonts.addEventListener?.('loadingdone', remeasure);
  }

  /** Сосед удалённого подъезжает в центр: элементы по одну сторону от
   *  index стоят на шаг дальше, ждут delay (удалённый гаснет) и съезжаются
   *  за duration (ease-out cubic). */
  _collapse(index, dir, delay, duration) {
    const t0 = performance.now() + delay;
    const step = (now) => {
      const t = Math.max(0, Math.min(1, (now - t0) / duration));
      const k = (1 - t) ** 3;
      this.shift = { index, dir, k };
      this._render();
      if (t < 1) this.shiftRaf = requestAnimationFrame(step);
      else { this.shift = null; this._render(); }
    };
    cancelAnimationFrame(this.shiftRaf);
    this.shift = { index, dir, k: 1 };
    this._render();
    this.shiftRaf = requestAnimationFrame(step);
  }

  _jump(index) {
    this._stop();
    this.index = index;
    this.offset = index * PITCH;
    this._render();
  }

  /** Расставляет элементы по текущему смещению ленты. */
  _render() {
    if (!this.items.length) return;   // пустая лента: выбирать нечего
    const w = this.el.clientWidth;
    const cx = w / 2;
    // за краями лента идёт с сопротивлением
    const max = this.maxOffset;
    let off = this.offset;
    if (off < 0) off *= RUBBER;
    else if (off > max) off = max + (off - max) * RUBBER;

    const curW = w - 2 * SIDE_SLOT - 2 * CUR_PAD;   // 185 при 361
    const sideGap = cx - SIDE_TEXT;                  // от центра до внутреннего края соседа

    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const node = it.node;
      if (!it.natural) {
        // ширина подписи без ограничений, в кегле 15
        node.style.transform = 'none';
        node.style.width = 'max-content';
        it.natural = node.getBoundingClientRect().width;
      }
      let t = (i * PITCH - off) / PITCH;    // 0 — по центру, ±1 — сосед
      // после удаления: сторона соседа ещё на шаг дальше (_collapse)
      const sh = this.shift;
      if (sh && (sh.dir > 0 ? i >= sh.index : i <= sh.index)) t += sh.dir * sh.k;
      const a = Math.abs(t);
      const k = Math.min(1, a);
      const s = 1 - (1 - SIDE_SCALE) * k;
      // видимая ширина: от 185 у центра до 64 у соседа, не шире самого текста
      // доступное место: 185 у центра, 64 у соседа (Figma: «185 Fill»)
      const room = curW + (SIDE_TEXT - curW) * k;
      // сколько занимает сам текст — по нему соседа прижимаем к центру
      const vw = Math.min(room, it.natural * s);
      // центр подписи: у соседа внутренний край текста — на sideGap от центра
      const pos = a <= 1
        ? t * (sideGap + vw / 2)
        : Math.sign(t) * (sideGap + vw / 2 + (a - 1) * PITCH);
      // Рамка — во всё доступное место, текст в ней по центру. Совпадает
      // с центром текста, поэтому на раскладку не влияет, а Safari не
      // ставит многоточие от долей пикселя при ширине «впритык».
      const lw = room / s;                     // ширина до масштабирования
      node.style.width = `${lw.toFixed(2)}px`;
      node.style.transform = `translate3d(${(cx + pos - lw / 2).toFixed(2)}px, 0, 0) scale(${s.toFixed(4)})`;
      node.classList.toggle('is-current', i === this.index);
    }

    const next = Math.max(0, Math.min(this.items.length - 1, Math.round(this.offset / PITCH)));
    if (next !== this.index) {
      this.index = next;
      for (let i = 0; i < this.items.length; i++) {
        this.items[i].node.classList.toggle('is-current', i === next);
      }
      // программная докатка (выбор на графике) не переключает выделение
      // на элементы, мимо которых проезжает
      if (!this.anim?.silent) {
        tick();
        this.onChange(next);
      }
    }
  }

  /* ── Анимация ──────────────────────────────────────────── */

  _stop() {
    if (this.anim) cancelAnimationFrame(this.anim.raf);
    this.anim = null;
  }

  /**
   * Докатка до элемента по кривой ease-out cubic: x(t) = D·(1 − (1 − t/T)³).
   * Её начальная скорость 3D/T — подбираем T так, чтобы она совпала со
   * скоростью пальца, тогда отпускание не даёт рывка.
   */
  _animateTo(index, duration, v0 = 0, { silent = false } = {}) {
    this._stop();
    const from = this.offset;
    const to = index * PITCH;
    const D = to - from;
    if (Math.abs(D) < 0.5) {
      this.offset = to;
      this.anim = { raf: 0, silent };
      this._render();
      this.anim = null;
      return;
    }
    let T = duration;
    if (v0 && Math.sign(v0) === Math.sign(D)) {
      T = Math.max(T_MIN, Math.min(T_MAX, (3 * Math.abs(D)) / Math.abs(v0)));
    }
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / T);
      const k = 1 - (1 - t) ** 3;
      this.offset = from + D * k;
      this._render();
      if (t < 1) this.anim.raf = requestAnimationFrame(step);
      else this.anim = null;
    };
    this.anim = { raf: requestAnimationFrame(step), silent };
  }

  /* ── Жесты ─────────────────────────────────────────────── */

  _down = (e) => {
    if (e.button != null && e.button !== 0) return;
    e.stopPropagation();
    try { this.el.setPointerCapture(e.pointerId); } catch { /* синтетические события */ }
    this._stop();
    // если лента была за краем, продолжаем с видимой позиции
    const max = this.maxOffset;
    if (this.offset < 0) this.offset *= RUBBER;
    else if (this.offset > max) this.offset = max + (this.offset - max) * RUBBER;
    this.drag = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      lastX: e.clientX,
      moved: false,
      samples: [{ t: performance.now(), off: this.offset }],
      target: e.target.closest('.slidenav__item'),
    };
  };

  _move = (e) => {
    const g = this.drag;
    if (!g || e.pointerId !== g.id) return;
    if (!g.moved) {
      const dx = Math.abs(e.clientX - g.x0);
      const dy = Math.abs(e.clientY - g.y0);
      // вертикаль — не наша: ни прокрутки, ни тапа
      if (dy > dx && Math.hypot(dx, dy) > TAP_SLOP) {
        this.drag = null;
        try { this.el.releasePointerCapture(e.pointerId); } catch { /* уже отпущен */ }
        return;
      }
      if (dx <= TAP_SLOP) return;
      // порог пройден — лента сразу догоняет палец на всё пройденное
      // расстояние, иначе первые 6 px терялись и старт казался вязким
      g.moved = true;
      g.lastX = g.x0;
    }
    const dx = e.clientX - g.lastX;
    g.lastX = e.clientX;

    // за краем палец двигает «сырое» смещение, видимое считает _render
    this.offset -= dx;
    const now = performance.now();
    g.samples.push({ t: now, off: this.offset });
    while (g.samples.length > 2 && now - g.samples[0].t > VELOCITY_WINDOW) g.samples.shift();
    this._render();
  };

  _up = (e) => {
    const g = this.drag;
    if (!g || e.pointerId !== g.id) return;
    this.drag = null;

    if (!g.moved) {
      // тап по соседу — докатываемся до него, по центральному — onTapCurrent
      const i = g.target ? Number(g.target.dataset.i) : this.index;
      if (i !== this.index) this._animateTo(i, T_TAP);
      else if (g.target && !this.anim) this.onTapCurrent?.(i);
      return;
    }

    // скорость ленты по последним точкам, px/мс
    const now = performance.now();
    const first = g.samples[0];
    const last = g.samples[g.samples.length - 1];
    const stale = now - last.t > 50; // палец остановился перед отпусканием
    let v = stale ? 0 : (last.off - first.off) / Math.max(1, last.t - first.t);
    if (Math.abs(v) < MIN_FLING) v = 0;

    // видимая позиция (с учётом резины) — от неё и докатываемся
    const max = this.maxOffset;
    const outside = this.offset < 0 || this.offset > max;
    if (this.offset < 0) this.offset *= RUBBER;
    else if (this.offset > max) this.offset = max + (this.offset - max) * RUBBER;

    // куда лента докатилась бы сама: v·rate/(1 − rate) — проекция Apple
    const projected = this.offset + v * (DECEL / (1 - DECEL));
    const target = Math.max(0, Math.min(this.items.length - 1, Math.round(projected / PITCH)));
    this._animateTo(target, outside ? T_TAP : T_MIN, outside ? 0 : v);
  };

  /** Пересчитать раскладку (например, после открытия тулбара или ресайза). */
  layout({ remeasure = false } = {}) {
    if (remeasure) for (const it of this.items) it.natural = 0;
    this._render();
  }
}
