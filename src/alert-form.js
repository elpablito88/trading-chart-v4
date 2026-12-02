/**
 * Содержимое расширенных настроек алерта (Figma «Alert - Setting mid»,
 * 4078:35456, и «Alert - Setting full», 4286:38640). Шторка та же, что у
 * индикатора (src/adv-sheet.js), меняется только тело.
 *
 * Frame 7: блоки через 16 — условие цены (Price select, как в тулбаре), цена
 * (Price, 4346:44859), срок и оповещение (List, 4346:44874) и комментарий
 * (Text.Input L ghost). «Начало» и «Конец» — кнопки даты и времени, по тапу
 * поповер: календарь или колесо (src/term-picker.js).
 *
 * «Оповестить» (Б; Figma «Условие подтверждения», 5419:114809) — условие
 * подтверждения, a.notify = { mode, minutes, deals }: меню из значения со
 * стрелками — «Немедленно», «В течение времени», «Количество сделок».
 * У двух последних второй строкой — «Часы и минуты» (кнопка и колесо без
 * секунд, по умолчанию 00:05) или «Совершенные сделки» (Indicator.Settings
 * со степперами, без режима точности, от 1). Подпись под списком
 * дописывает условие к сроку.
 *
 * Срок (a.term): { start, end }. Новый алерт — newTerm(): начало через
 * минуту с округлением вверх до целой, конец через неделю. Дальше начало
 * и конец меняются независимо: конец за начало не держится.
 *
 * Предупреждение (кнопка времени Button Negative и «Время активации
 * наступило» в поповере; Time's arrived, 5415:26178) — только про правку:
 * начало в текущем или прошлом времени, если его выбрали руками в этот
 * раз или на открытии настроек оно ещё было впереди и таймер истёк. Алерт,
 * который уже действовал, когда настройки открыли, — не ошибка: кнопка
 * обычная, в поповере нейтральное «Алерт уже действует». Сеанс правки —
 * от открытия шторки до следующего (close()).
 *
 * Цена — Slider-Input без диапазона со степперами − / +. Слева от значения
 * кнопка режима (Price States, 4346:44624), тап — следующий по кругу:
 *   =  — сама цена алерта («Равно этому значению»);
 *   ±  — расстояние от текущей цены, ₽ («Дистанция от уровня цены»);
 *   %  — отклонение от текущей цены в процентах («Процентов от текущей цены»).
 * Хранится всегда цена (a.price) — режим меняет только то, в чём её задают;
 * a.priceMode помнит выбор у каждого алерта.
 *
 * Комментарий — до 50 символов (a.comment); он же тегом над тулбаром
 * (src/app.js, syncAlertTag).
 */

import { SliderInput } from './slider-input.js';
import { steppers, stopRepeat } from './adv-form.js';
import { ICONS } from './icons.js';
import { tick } from './haptics.js';
import { initTermPicker, countdown } from './term-picker.js';
import { ctxMenu, menuList, openCtxMenu, closeCtxMenu } from './menu.js';

export const COMMENT_MAX = 50;

// icon — кнопка у значения (А), cicon — иконка в кружке слева в ячейке (Б),
// title — подпись ячейки Б (Price States, 4775:107071)
// порядок переключателя: =, %, ± (в единицах цены — после процентов)
const MODES = [
  { id: 'eq', icon: 'math-equal', cicon: 'math-equal-circle', unit: '₽', name: 'равно значению', helper: 'Равно этому значению', title: 'Уровень цены' },
  { id: 'pct', icon: 'sign-percent', cicon: 'percent-circle', unit: '%', name: 'проценты', helper: 'Процентов от текущей цены', title: 'От текущей цены' },
  { id: 'dist', icon: 'math-plusminus', cicon: 'math-plusminus-circle', unit: '₽', name: 'дистанция', helper: 'Дистанция от уровня цены', title: 'От текущей цены' },
];
const STEP = 0.01;           // шаг цены инструмента — и рубля, и процента
// Протяжка цены — по масштабу графика: палец прошёл по X столько же, сколько
// линия алерта по Y, умноженное на k. Масштаб (руб на pt высоты цен) берётся
// на касание — сам подстраивается под таймфрейм и зум: на дневках быстро, на
// минутках точно. Точный режим, где виден весь график, — вчетверо медленнее.
const LINE_K = 1;
const FINE_K = 0.25;
// Ускорение от скорости пальца (проверено на телефоне 13.11.2026: при
// ровных 1 : 1 на дневках терялся контроль): ведут медленно — шаг цены не
// чаще чем на 2 pt и не реже чем на 20 pt пальца, быстро (от 0,5 pt/мс =
// 500 pt/с) — 1 : 1 к графику; с 50 pt/с — плавный переход, в разах. Точный
// режим — не быстрее 6 pt и не медленнее 24 pt на шаг (на D, W четверть
// масштаба графика была быстрее медленной протяжки)
const ACCEL = { slowMinPx: 2, slowMaxPx: 20, vSlow: 0.05, vFast: 0.5, fineMinPx: 6, fineMaxPx: 24 };
const PRICE_PX = 2;   // запасной ход, если масштаба нет — 2 pt на шаг

const round2 = (v) => Math.round(v * 100) / 100;
const modeOf = (a) => MODES.find((m) => m.id === a.priceMode) ?? MODES[0];
// минус — типографский, как в остальных ценах
const fmt = (v) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2).replace('.', ',')}`;
// ± и % — смещение от текущей цены: знак в обе стороны, как у изменения
// цены в шапке («+3,41 ₽»), — сразу видно, выше алерт или ниже; ноль без знака
const fmtSigned = (v) => `${Math.round(v * 100) > 0 ? '+' : ''}${fmt(v)}`;
// цвет смещения по знаку — по тому же округлению, что и знак в тексте
const toneOf = (v) => { const k = Math.round(v * 100); return k > 0 ? 'pos' : k < 0 ? 'neg' : ''; };

/** Значение поля в режиме m для цены price при текущей last. */
function toValue(m, price, last) {
  if (m.id === 'dist') return round2(price - last);
  if (m.id === 'pct') return round2((price / last - 1) * 100);
  return price;
}
/** Цена алерта из значения поля — не ниже шага. */
function toPrice(m, v, last) {
  const p = m.id === 'dist' ? last + v : m.id === 'pct' ? last * (1 + v / 100) : v;
  return Math.max(STEP, round2(p));
}

// «26 окт. 2026г.» — как в макете; месяц — в родительном падеже
const MONTHS = ['янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.', 'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'];
const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}г.`;
const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
// Б: секунды 00 не показываем — время обрезаем до минут
const fmtHm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}${d.getSeconds() ? `:${pad(d.getSeconds())}` : ''}`;
const MONTHS_FULL = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const fmtUntil = (d) => `Алерт действует до ${d.getDate()} ${MONTHS_FULL[d.getMonth()]}, ${fmtHm(d)}`;
const TICK_MS = 1000;   // обратный отсчёт и проверка «время наступило»

// Условие подтверждения (Indiacator template, 5419:110463)
const NOTIFY = [
  { id: 'now', label: 'Немедленно' },
  { id: 'time', label: 'В течение времени' },
  { id: 'deals', label: 'Количество сделок' },
];
const HOLD_MIN = 5;   // «В течение времени» по умолчанию — 00:05, как в макете
const notifyOf = (a) => (a.notify ??= { mode: 'now', minutes: HOLD_MIN, deals: 1 });
// «в течение 1 минуты / 2 минут / 21 минуты» — родительный падеж после числа
const gen = (n, one, many) => (n % 10 === 1 && n % 100 !== 11 ? one : many);
const fmtDur = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
function durWords(m) {
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  const out = [];
  if (hh) out.push(`${hh} ${gen(hh, 'часа', 'часов')}`);
  if (mm || !hh) out.push(`${mm} ${gen(mm, 'минуты', 'минут')}`);
  return out.join(' ');
}
const durShort = (m) => [Math.floor(m / 60) && `${Math.floor(m / 60)} ч`, m % 60 && `${m % 60} мин`].filter(Boolean).join(' ');
/** Хвост подписи под «Оповестить»: условие подтверждения. */
function notifyTail(n) {
  if (n.mode === 'time') return `. Оповестить, если условие сохраняется в течение ${durWords(n.minutes)}.`;
  if (n.mode === 'deals') return `. Оповестить, если условие сохраняется в течение ${n.deals} ${gen(n.deals, 'сделки', 'сделок')}.`;
  return '';
}
const MIN = 60e3;
const DAY = 24 * 3600e3;
const TERM_DAYS = 7;   // срок нового алерта — неделя

/** Срок нового алерта: начало через минуту, секунды округляем вверх до 00
 *  (14:32:40 → 14:34:00 — не меньше минуты в запасе); конец — через неделю. */
export function newTerm(now = new Date()) {
  const start = new Date(Math.ceil((now.getTime() + MIN) / MIN) * MIN);
  return { start, end: new Date(start.getTime() + TERM_DAYS * DAY) };
}

/** Срок у алерта без него (созданного до сроков) — как у нового. */
function termOf(a) {
  if (!a.term) a.term = newTerm();
  return a.term;
}

const h = (tag, cls, html = '') => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html) el.innerHTML = html;
  return el;
};

/**
 * bodyEl — тело шторки; conditions — [{ id, label, wide, icon }];
 * lastPrice() — текущая цена; pricePerPt() — руб на pt по высоте графика
 * (масштаб для протяжки цены); onPrice(price) — цену двигает поле;
 * onCond(id); onComment(); onScrub(on); onEdit(on, field); variant() — 'a' | 'b'.
 *
 * Вариант Б (Figma Alert - Setting full, 4790:22777): блоки через 24, цена —
 * ячейка Indicator.Settings «Уровень цены» с иконкой режима слева и полем по
 * содержимому, без подсказки; дата и время — кнопками, время без секунд;
 * «Оповестить» и под ним срок действия. Вариант А — прежняя форма.
 */
export function initAlertForm({ bodyEl, popHost, menuHost, conditions, lastPrice, pricePerPt = () => 0, onPrice, onCond, onComment, onScrub, onEdit, variant = () => 'a' }) {
  let cur = null;   // { a, root, cond, price: { s, mode }, helper, text, b }
  const picker = initTermPicker({ host: popHost });
  let timer = 0;
  let keepEdit = false;   // смена режима цены у черновика: поле пересобирается в фокусе
  // сеанс правки: у каких алертов начало выбрали руками и у каких оно на
  // открытии настроек было ещё впереди
  const touched = new Set();
  const pending = new Map();
  /** Отметить алерт в сеансе: впереди ли его начало сейчас — один раз. */
  function enter(a) {
    if (!pending.has(a.id)) pending.set(a.id, termOf(a).start.getTime() > Date.now());
  }

  function build(a) {
    if (cur?.a.id !== a.id) bodyEl.scrollTop = 0;
    bodyEl.textContent = '';
    const b = variant() === 'b';
    const root = h('div', `advform alertform${b ? ' is-b' : ''}`);

    // ── условие цены: те же пункты, что в тулбаре (Price select, 4346:44828) ──
    const cond = h('div', 'advcond');
    cond.setAttribute('role', 'listbox');
    cond.setAttribute('aria-label', 'Условие цены');
    for (const c of conditions) {
      const item = h('button', `pricesel__item${c.wide ? ' is-wide' : ''}`,
        `<span class="pricesel__icon"><span>${c.icon}</span></span><span class="pricesel__label">${c.label}</span>`);
      item.type = 'button';
      item.dataset.cond = c.id;
      item.setAttribute('role', 'option');
      cond.append(item);
    }
    cond.addEventListener('click', (e) => {
      const it = e.target.closest('.pricesel__item');
      if (!it || !cur || cur.a.cond === it.dataset.cond) return;
      tick();
      onCond(it.dataset.cond);
    });

    // ── цена: поле, степперы и подсказка режима (Price, 4346:44859);
    //    Б — ячейка в списке, без подсказки ──
    const price = h('div', b ? 'advlist2' : 'advprice');
    const row = h('div', b ? 'advrow' : 'advparam');
    const helper = h('div', 'advhelper');
    price.append(row);
    if (!b) price.append(helper);

    // ── комментарий: Text.Input L ghost (Input States, 4349:45080) ──
    // класс не «advtext»: так в фильтрах блокировщиков рекламы (EasyList)
    // помечен рекламный текст — в Arc поле пропадало (display: none)
    const text = h('input', 'alertnote');
    Object.assign(text, {
      type: 'text', maxLength: COMMENT_MAX, placeholder: 'Добавить комментарий',
      enterKeyHint: 'done', autocomplete: 'off', spellcheck: false,
    });
    text.setAttribute('aria-label', 'Комментарий');
    // в фокусе — подсказка ввода (State Focus/active)
    text.addEventListener('focus', () => {
      text.placeholder = 'Введите текст';
      text.classList.add('is-editing');
      onEdit?.(true, { el: text });
    });
    text.addEventListener('blur', () => {
      text.placeholder = 'Добавить комментарий';
      text.classList.remove('is-editing');
      onEdit?.(false, { el: text });
    });
    text.addEventListener('input', () => {
      if (!cur) return;
      cur.a.comment = text.value;
      onComment();
    });
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') text.blur(); });
    // Тап ловит обёртка, а не само поле (у него в покое pointer-events: none):
    // фокус ставим из click с preventScroll — как у полей индикатора
    // (SliderInput.startEdit). Тогда iOS не крутит экран к полю, а поднимает
    // его шторка (onEdit). Если палец попадает в само поле, фокус ставит iOS
    // и всегда прокручивает экран — отсюда были прыжки. Фокус из touchend с
    // preventDefault пробовали — клавиатура выезжала через раз.
    const note = h('div', 'alertnote-wrap');
    note.append(text);
    note.addEventListener('click', () => {
      if (document.activeElement === text) return;
      text.focus({ preventScroll: true });
      const end = text.value.length;
      text.setSelectionRange(end, end);   // курсор в конце, как у полей индикатора
    });

    // ── срок и оповещение (List, 4346:44874): пока только значения ──
    const list = h('div', 'advlist');
    // Б: дата и время — кнопки Button XS secondary (пока без действия)
    const chip = b ? 'advlist__btn' : 'advlist__input';
    const when = (label, key) => {
      const cell = h('div', 'advlist__cell',
        `<span class="advlist__label">${label}</span><span class="advlist__inputs">`
        + `<button type="button" class="${chip} tnum" data-term="${key}-date" aria-haspopup="dialog" aria-expanded="false" aria-label="${label}: дата"></button>`
        + `<button type="button" class="${chip} tnum" data-term="${key}-time" aria-haspopup="dialog" aria-expanded="false" aria-label="${label}: время"></button></span>`);
      list.append(cell);
      return cell.querySelectorAll(`.${chip}`);
    };
    const start = when('Начало', 'start');
    const end = when('Конец', 'end');
    list.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-term]');
      if (btn) openTerm(btn);
    });
    let until = null;
    let notifyB = null;
    if (b) {
      // Б: «Оповестить» — отдельным списком (условие и его вторая строка),
      // под ним срок и условие (Message). Меню открывает вся ячейка, как у
      // селекторов индикатора (тип цены): цель больше, чем значение справа
      const box = h('div', 'advnotify');
      const one = h('div', 'advlist2');
      const cell = h('button', 'advlist__cell is-btn',
        `<span class="advlist__label">Оповестить</span><span class="advlist__pick">`
        + `<span class="advlist__value"></span>${ICONS['chevron-up-down']}</span>`);
      cell.type = 'button';
      cell.setAttribute('aria-haspopup', 'menu');
      const pick = cell.querySelector('.advlist__pick');
      cell.addEventListener('click', () => openNotifyMenu(pick, cell));
      one.append(cell);
      one.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-term]');
        if (btn) openTerm(btn);
      });
      until = h('div', 'advnotify__msg');
      box.append(one, until);
      root.append(cond, price, list, box, note);
      notifyB = { list: one, cell, value: pick.firstChild, extra: null, mode: null, id: null, s: null };
    } else {
      const notify = h('div', 'advlist__cell',
        `<span class="advlist__label">Оповещение</span><span class="advlist__value">Немедленно</span>${ICONS['chevron-up-down']}`);
      list.append(notify);
      root.append(cond, price, list, note);
    }
    bodyEl.append(root);
    picker.close();
    closeMenu();
    cur = { a, root, cond, row, helper, text, start, end, until, b, price: null, notify: notifyB };
    startTimer();
    buildPrice(a);
    sync(a);
  }

  /** Поле цены — заново при смене режима: у режимов свои пределы и единица. */
  function buildPrice(a) {
    const m = modeOf(a);
    const last = lastPrice();
    const btn = h('button', cur.b ? 'sinput__mode is-circle' : 'sinput__mode', ICONS[cur.b ? m.cicon : m.icon]);
    btn.type = 'button';
    btn.setAttribute('aria-label', `Режим цены: ${m.name}. Сменить`);
    // мышью клик по иконке не забирает фокус у поля — как тап на iPhone:
    // у нового алерта поле остаётся в фокусе (ниже)
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      const ps = cur.price?.s;
      const editing = ps?.el.classList.contains('is-editing');
      // Новый алерт (черновик, цену не ввели): режим меняется, поле остаётся
      // в фокусе и пустым. Старое поле уходит из DOM в фокусе — его конец
      // ввода не считается потерей фокуса (keepEdit)
      const draft = editing && cur.a.draft && ps.isEmptyEdit();
      // Б: иконка видна и во время ввода — набранное сначала дописываем
      // (blur → _endEdit), иначе поле пересобралось бы посреди ввода
      if (editing && !draft) ps.inputEl.blur();
      const i = MODES.indexOf(modeOf(cur.a));
      cur.a.priceMode = MODES[(i + 1) % MODES.length].id;
      tick();
      keepEdit = draft;
      buildPrice(cur.a);
      if (draft) {
        cur.price.s.startEdit();
        cur.price.s.clearEdit();
      }
      keepEdit = false;
    });
    // нижний предел — цена не ниже шага; верхнего по сути нет
    const min = m.id === 'eq' ? STEP : toValue(m, STEP, last);
    const s = new SliderInput({
      label: cur.b ? m.title : 'Цена', min: m.id === 'pct' ? Math.ceil(min * 100) / 100 : min, max: 1e6, step: STEP,
      value: toValue(m, a.price, last), free: true,
      // значение на pt пальца: в ₽ — масштаб графика · k, в % — то же от цены
      pxStep: PRICE_PX, fineRatio: FINE_K, accel: ACCEL,
      valuePerPx: () => {
        const rub = pricePerPt() * LINE_K;
        return m.id === 'pct' ? (rub / lastPrice()) * 100 : rub;
      },
      unit: m.unit, format: m.id === 'eq' ? fmt : fmtSigned,
      // Б: смещение (± и %) — плюс text/positive, минус text/negative,
      // ноль и сам уровень — обычным цветом (Price States, 4775:107071)
      tone: cur.b && m.id !== 'eq' ? toneOf : null,
      // Б — ячейка: кнопка режима слева, поле по содержимому; А — кнопка у значения
      ...(cur.b ? { cell: true, icon: btn, fit: true } : { prefix: btn }),
      // у ± и % значение со знаком: клавиатура цифровая, знак в поле перед
      // числом, тап по полю меняет «+» на «−» (на цифровой минуса нет)
      signed: m.id !== 'eq',
      onScrub,
      onEdit(on, f) { if (!(keepEdit && !on)) onEdit?.(on, f); },
      onChange(v) { onPrice(toPrice(m, v, lastPrice())); },
    });
    if (!cur.b) s.el.classList.add('is-price');
    stopRepeat();
    cur.row.textContent = '';
    if (cur.b) cur.row.append(s.el);
    else cur.row.append(s.el, steppers(s, 'цену'));
    cur.helper.textContent = m.helper;
    cur.price = { s, mode: m };
    cur.row.classList.toggle('is-draft', !!a.draft);
  }

  /** Значения без пересборки: условие, цена (если её двигали не здесь), комментарий. */
  function sync(a) {
    cur.a = a;
    cur.row.classList.toggle('is-draft', !!a.draft);   // цену ввели — поле не пустое
    for (const it of cur.cond.children) it.setAttribute('aria-selected', String(it.dataset.cond === (a.cond || 'get')));
    const { s, mode } = cur.price;
    if (mode !== modeOf(a)) buildPrice(a);
    else if (!s.drag && !s.el.classList.contains('is-editing')) {
      // поле само двигало цену — его значение не трогаем: в процентах
      // обратный пересчёт из округлённой цены дал бы другое число
      const v = toValue(mode, a.price, lastPrice());
      if (toPrice(mode, s.value, lastPrice()) !== a.price) s.setValue(v);
    }
    if (document.activeElement !== cur.text) cur.text.value = a.comment ?? '';
    syncTerm();
  }

  /** Даты и время срока в кнопках и предупреждения по ним. */
  function syncTerm() {
    enter(cur.a);
    const t = termOf(cur.a);
    const time = cur.b ? fmtHm : fmtTime;
    [cur.start[0].textContent, cur.start[1].textContent] = [fmtDate(t.start), time(t.start)];
    [cur.end[0].textContent, cur.end[1].textContent] = [fmtDate(t.end), time(t.end)];
    if (cur.notify) syncNotify();
    if (cur.until) cur.until.textContent = fmtUntil(t.end) + (cur.notify ? notifyTail(notifyOf(cur.a)) : '');
    const w = warnOf(t);
    cur.start[1].classList.toggle('is-negative', w.start);
    cur.end[1].classList.toggle('is-negative', w.end);
  }

  /** Начало наступило, а в этом сеансе его ждали: выбрали руками или оно было впереди. */
  function startWarn(a, now = Date.now()) {
    return termOf(a).start.getTime() <= now && (touched.has(a.id) || pending.get(a.id) === true);
  }

  /** start — см. startWarn; end — конец не позже начала или прошёл. */
  function warnOf(t, now = Date.now()) {
    return {
      start: startWarn(cur.a, now),
      end: t.end.getTime() <= t.start.getTime() || t.end.getTime() <= now,
    };
  }

  /** Подпись поповера: обратный отсчёт или предупреждение (Time's arrived). */
  function termMessage(key) {
    const t = termOf(cur.a);
    const now = Date.now();
    if (key === 'start') {
      if (t.start.getTime() > now) return { text: `До активации ${countdown(t.start.getTime() - now)}` };
      return startWarn(cur.a, now)
        ? { text: 'Время активации наступило', warn: true }
        : { text: 'Алерт уже действует' };
    }
    if (t.end.getTime() <= t.start.getTime()) return { text: 'Конец раньше начала', warn: true };
    if (t.end.getTime() <= now) return { text: 'Время действия истекло', warn: true };
    return { text: `До окончания ${countdown(t.end.getTime() - now)}` };
  }

  /** «Оповестить»: значение и вторая строка — пересобирается при смене режима или алерта. */
  function syncNotify() {
    const nb = cur.notify;
    const n = notifyOf(cur.a);
    nb.value.textContent = NOTIFY.find((x) => x.id === n.mode).label;
    if (nb.mode !== n.mode || nb.id !== cur.a.id) {
      nb.extra?.remove();
      nb.extra = null;
      nb.s = null;
      if (n.mode === 'time') {
        nb.extra = h('div', 'advlist__cell',
          '<span class="advlist__label">Часы и минуты</span><span class="advlist__inputs">'
          + '<button type="button" class="advlist__btn tnum" data-term="hold-duration" aria-haspopup="dialog" aria-expanded="false" aria-label="Часы и минуты"></button></span>');
      } else if (n.mode === 'deals') {
        // Indicator.Settings: степперы, поле, протяжка; режим точности не
        // нужен — шаг 1, а удержание только замедлило бы
        const s = new SliderInput({
          label: 'Совершенные сделки', min: 1, max: 9999, smax: 100, step: 1, value: n.deals,
          cell: true, fine: false, onScrub, onEdit,
          onChange(v) { notifyOf(cur.a).deals = v; syncTerm(); },
        });
        nb.extra = h('div', 'advrow');
        nb.extra.append(s.el);
        nb.s = s;
      }
      if (nb.extra) nb.list.append(nb.extra);
      nb.mode = n.mode;
      nb.id = cur.a.id;
    }
    if (n.mode === 'time') {
      const btn = nb.extra.querySelector('[data-term]');
      btn.textContent = fmtDur(n.minutes);
      btn.classList.toggle('is-negative', n.minutes === 0);
    }
  }

  /* Меню условия (Context menu → selectable, как селекторы индикатора):
     вырастает из значения со стрелками на всю высоту ячейки, по её правому
     краю; вниз, не влезает — вверх */
  let menuEl = null;
  function openNotifyMenu(pick, cell) {
    closeMenu();
    picker.close();
    const n = notifyOf(cur.a);
    menuEl = ctxMenu('advmenu');
    const list = menuList(menuEl);
    for (const o of NOTIFY) {
      const on = n.mode === o.id;
      const it = h('button', '', `<i class="menu__check">${on ? ICONS.check : ''}</i><span>${o.label}</span>`);
      it.type = 'button';
      it.setAttribute('role', 'menuitemradio');
      it.setAttribute('aria-checked', String(on));
      it.addEventListener('click', () => {
        if (n.mode !== o.id) { n.mode = o.id; tick(); syncTerm(); }
        closeMenu();
      });
      list.append(it);
    }
    menuHost.append(menuEl);
    const cr = cell.getBoundingClientRect();
    const pr = pick.getBoundingClientRect();
    openCtxMenu(menuEl, {
      button: pick, from: new DOMRect(pr.left, cr.top, pr.width, cr.height),
      inset: cr.right - pr.right, direction: 'bottom', anchor: 'end', margin: 8,
    });
    document.addEventListener('pointerdown', outsideMenu, true);
  }
  function outsideMenu(e) {
    if (menuEl && !menuEl.contains(e.target)) {
      closeMenu();
      e.stopPropagation();
    }
  }
  function closeMenu() {
    document.removeEventListener('pointerdown', outsideMenu, true);
    if (!menuEl) return;
    const el = menuEl;   // сворачивается в ячейку и уходит из DOM (--bloom-out 200)
    menuEl = null;
    closeCtxMenu(el);
    setTimeout(() => el.remove(), 200);
  }

  /** Тап по дате, времени или длительности: открыть поповер, по той же кнопке — закрыть, по другой — переключить. */
  function openTerm(btn) {
    if (!cur) return;
    if (picker.anchor === btn) { picker.close(); return; }
    const [key, kind] = btn.dataset.term.split('-');
    if (key === 'hold') {
      const n = notifyOf(cur.a);
      tick();
      picker.open({
        kind,
        anchor: btn,
        cell: btn.closest('.advlist__cell'),
        value: n.minutes,
        message: () => (notifyOf(cur.a).minutes
          ? { text: `Условие должно сохраняться ${durShort(notifyOf(cur.a).minutes)}` }
          : { text: 'Укажите хотя бы 1 минуту', warn: true }),
        onChange(v) { notifyOf(cur.a).minutes = v; syncTerm(); picker.refresh(); },
      });
      return;
    }
    const t = termOf(cur.a);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    tick();
    picker.open({
      kind,
      anchor: btn,
      cell: btn.closest('.advlist__cell'),
      value: t[key],
      // начало — не раньше сегодняшнего дня, конец — не раньше дня начала
      min: key === 'start' ? today : t.start,
      message: () => termMessage(key),
      onChange(v) { setTerm(key, v); },
    });
  }

  function setTerm(key, v) {
    const t = termOf(cur.a);
    // начало и конец независимы: неделя от начала — только у нового алерта
    if (key === 'start') {
      t.start = v;
      touched.add(cur.a.id);
    } else t.end = v;
    syncTerm();
    picker.refresh();
  }

  // раз в секунду: отсчёт в поповере и «время наступило» на кнопках;
  // форма ушла из шторки или шторку закрыли — поповер закрываем
  function startTimer() {
    clearInterval(timer);
    timer = setInterval(() => {
      if (!cur || !bodyEl.contains(cur.root)) { clearInterval(timer); picker.close(); return; }
      if (picker.anchor && !picker.anchor.getClientRects().length) picker.close();
      syncTerm();
      picker.refresh();
    }, TICK_MS);
  }

  /** Перестроить под алерт или только обновить значения. */
  function render(a) {
    if (!cur || !bodyEl.contains(cur.root) || cur.b !== (variant() === 'b')) build(a);
    else if (cur.a.id !== a.id) {
      bodyEl.scrollTop = 0;
      picker.close();
      closeMenu();
      cur.a = a;
      buildPrice(a);
      sync(a);
    } else sync(a);
  }

  return {
    render,
    /** Ввод цены с клавиатуры — у нового алерта сразу (вызывать из жеста);
     *  у черновика поле пустое. */
    focusPrice() {
      const s = cur?.price?.s;
      if (!s) return;
      s.startEdit();
      if (cur.a.draft) s.clearEdit();
    },
    // шторка открылась заново — новый сеанс правки
    close() { stopRepeat(); picker.close(); closeMenu(); touched.clear(); pending.clear(); },
  };
}
