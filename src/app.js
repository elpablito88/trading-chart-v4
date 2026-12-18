/**
 * Сборка экрана и жестовая машина состояний.
 *
 * Состояния (по макетам Figma):
 *   DEFAULT   — график двигается пальцем по горизонтали,
 *               вертикаль автомасштабируется;
 *   AIM_DRAG  — палец на экране, перекрестие движется вместе с ним,
 *               график заблокирован;
 *   AIM_IDLE  — палец отпущен, над перекрестием — баббл действий;
 *   ALERT     — выделен алерт (тап по колокольчику), снизу тулбар алерта;
 *   INDICATOR — выделен индикатор (тап по линии или бейджу легенды),
 *               снизу тулбар индикатора.
 *
 * Переходы:
 *   DEFAULT  --long-press 300 мс-->  AIM_DRAG (перекрестие на 48 pt выше пальца)
 *   AIM_DRAG --отпустили пальец-->   AIM_IDLE
 *   AIM_IDLE --коснулись-->          AIM_DRAG (баббл прячется)
 *   AIM_IDLE/AIM_DRAG --обычный тап--> DEFAULT
 *   ALERT/INDICATOR --тап мимо объектов--> DEFAULT
 *
 * Перекрестие двигается ОТНОСИТЕЛЬНО: к точке касания оно привязывается
 * один раз — в момент long-press (на AIM_OFFSET_Y выше пальца). Дальше
 * любое перетаскивание смещает его на дельту пальца от своей прошлой
 * позиции, поэтому повторное касание в другом месте экрана не телепортирует
 * перекрестие под палец.
 */

import { mountIcons, ICONS } from './icons.js';
import { Chart, M } from './chart.js';
import { initIndicatorsUI } from './indicators-ui.js';
import { Carousel } from './carousel.js';
import { AdvSheet } from './adv-sheet.js';
import { initAdvForm, settingsChanged, LINE_TYPES } from './adv-form.js';
import { initAlertForm, newTerm } from './alert-form.js';
import { initKeypad, KEYPAD_H } from './keypad.js';
import { initStyleSheet, spreadSet } from './style-sheet.js';
import { applyPanelRadius } from './screen-corner.js';
import { SliderInput } from './slider-input.js';
import { lineStyles, fillStyles, defaultFillStyle, defaultLineStyle, isLevelLine, spreadForIndicator, applyLineColors } from './chart.js';
import { SETTINGS } from './indicators.js';
import { colorIcon, styleIcon } from './icons.js';
import { isMenuScrubbing, ctxMenu, menuList, openCtxMenu, closeCtxMenu } from './menu.js';
import { tick } from './haptics.js';
import { initFsBar } from './fs-bar.js';
import { initAccounts } from './accounts.js';
import { initChartSettings } from './chart-settings.js';
import { PRICE_ICONS } from './icons-price.js';
import { CATALOG } from './catalog.js';
import { initTrade, POS_ID, ACCS, accIndex } from './trade.js';
import { initTradeForm, POS_VIEWS, getPosView, setPosView } from './trade-form.js';
import {
  getSeries, TIMEFRAMES, TF_ORDER, RANGES, rangeStart, indexFrom, fmtPrice, fmtPct, fmtVolume, timeAt,
} from './series.js';

/* ── Константы жестов ─────────────────────────────────────── */
const LONG_PRESS_MS = 300;
const MOVE_SLOP = 8;      // px — столько можно сместиться, не отменив long-press
const TAP_MS = 260;       // максимум для «обычного тапа»
const SCALE_DRAG_PX = 160; // шкала цен: на столько px пальца диапазон меняется в e раз
const AIM_OFFSET_Y = -48; // pt — центр перекрестия выше точки касания (палец не перекрывает)
const RUBBER = 0.35;
// знак валюты — через тонкий пробел (U+2009), правило всего интерфейса
const RUB = '\u2009₽';
const RETURN_AFTER = 0.5;  // кнопка возврата — когда увели в прошлое дальше половины ширины
const RETURN_MS = 360;     // докатка к последним свечам — как тап по соседу в карусели (T_TAP)
const FRICTION = 0.0027;  // затухание инерции, px/мс²

const MODE = {
  DEFAULT: 'default', AIM_DRAG: 'aim-drag', AIM_IDLE: 'aim-idle',
  ALERT: 'alert', INDICATOR: 'indicator',
  // торговля: TP / SL, ордера, новая заявка — тот же тулбар выделения (src/trade.js)
  TRADE: 'trade',
};
const ALERT_STEP = 0.01;   // шаг степпера — минимальный шаг цены инструмента
/* Ввод цены с системной клавиатуры временно отключён: на устройстве она
   ведёт себя не так, как в макете. Обработчики и разметка сохранены —
   чтобы вернуть, поставить true и снять readonly с #alertPrice. */
const ALERT_KEYBOARD = false;

/* ── DOM ──────────────────────────────────────────────────── */
const $ = (sel) => document.querySelector(sel);
const screenEl = $('#screen');
// шторка стилей линии, вариант Б (src/style-sheet.js, styleTarget ниже)
const styleSheet = initStyleSheet({ root: screenEl });
const chartEl = $('#chart');
const canvas = $('#canvas');
const bubbleEl = $('#bubble');
const toolbarEl = $('#chartToolbar');
const alertPriceEl = $('#alertPrice');

mountIcons();

const chart = new Chart(canvas);
window.__finamChart = chart; // для отладки в консоли

// торговля на графике: позиция, TP / SL, ордера, новая заявка (src/trade.js);
// выделенный объект открывает тулбар выделения — как алерт (режим TRADE)
const trade = initTrade({ chart, getSwingSeries: () => getSeries('H1') });
window.__trade = trade;
// для проверок: выделить объект торговли, перерисовать тулбар, подтвердить
window.__ui = { select: (id) => selectTrade(id), sync: () => syncToolbar({ animate: false }), confirm: () => confirmTrade(), account: (i) => switchAccount(i) };

// Inter грузится с font-display: swap — первый кадр канвы может уйти
// системным шрифтом. После загрузки сбрасываем кэш ширины цифр и
// перерисовываем.
document.fonts?.ready.then(() => {
  chart._digits = null;
  chart.invalidate();
});

/* ── Состояние приложения ─────────────────────────────────── */
const state = {
  tf: 'H1',
  range: null,              // активная кнопка Chart.RangeSpan; ручной выбор таймфрейма её снимает
  mode: MODE.DEFAULT,
};

function loadSeries() {
  chart.setSeries(getSeries(state.tf));
  // шапка — по сессии, от таймфрейма графика не зависит
  renderQuote(getSeries('M10'));
}

/* ── Шапка ────────────────────────────────────────────────── */
function renderQuote(s) {
  const n = s.length;
  const last = s.c[n - 1];

  // сессия = последние сутки данных
  const dayStart = (() => {
    const d = new Date(s.t[n - 1] * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
  })();
  let i0 = n - 1;
  while (i0 > 0 && s.t[i0 - 1] >= dayStart) i0--;
  let open = s.o[i0];
  let high = -Infinity;
  let low = Infinity;
  for (let i = i0; i < n; i++) {
    if (s.h[i] > high) high = s.h[i];
    if (s.l[i] < low) low = s.l[i];
  }
  if (!Number.isFinite(high)) { high = s.h[n - 1]; low = s.l[n - 1]; open = s.o[n - 1]; }

  const abs = last - open;
  const pct = (abs / open) * 100;

  $('#qPrice').textContent = fmtPrice(last, 2);
  $('#qChSign').textContent = abs >= 0 ? '+' : '−';
  $('#qChAbs').textContent = fmtPrice(Math.abs(abs), 2);
  $('#qChPct').textContent = fmtPct(pct).replace(/^[+−]/, '');
  $('#qChange').classList.toggle('is-negative', abs < 0);
  // шапка fullscreen (Chart head → Price): «339,57 ₽ +12,20 ₽ (0,34%)»
  const sign = abs >= 0 ? '+' : '−';
  $('#fsPrice').textContent = `${fmtPrice(last, 2)}\u2009₽`;
  $('#fsChAbs').textContent = `${sign}${fmtPrice(Math.abs(abs), 2)}\u2009₽`;
  $('#fsChPct').textContent = `(${fmtPct(pct).replace(/^[+−]/, '')}%)`;
  $('#fsChAbs').parentElement.classList.toggle('is-negative', abs < 0);
  $('#qOpen').textContent = fmtPrice(open, 2);
  $('#qHigh').textContent = fmtPrice(high, 2);
  $('#qLow').textContent = fmtPrice(low, 2);
}

/* ── Баббл ────────────────────────────────────────────────── */
const BW = 168;
const BOX_H = 48;
/* Откреплённый баббл: его утащили пальцем — стоит там, куда поставили,
   без хвостика, пока не вышли из Tracking mode (toDefault, clearAim).
   Перекрестие двигают — прячется, как обычно, и встаёт обратно на своё
   место (src/app.js, bubbleDrag ниже).
   Настройка «Закрепить меню у перекрестия» выключена (src/chart-settings.js)
   — баббл откреплён сразу: по центру области графика и над шкалой времени
   в BUBBLE_FREE_GAP, без хвостика, и так же тянется. Куда его поставили,
   помним и после выхода из Tracking mode — пока не ушли с экрана графика
   (в прототипе экран один: до перезагрузки) или не переключили настройку. */
let bubblePos = null;   // { left, top } в координатах графика
let bubblePinned = true;
let bubbleMemo = null;  // место откреплённого по настройке баббла
const BUBBLE_FREE_GAP = 16;

/** Откреплённый баббл — внутри графика с полем 4, как прикреплённый. */
function clampBubble(left, top) {
  return {
    left: Math.round(Math.max(4, Math.min(chart.w - BW - 4, left))),
    top: Math.round(Math.max(4, Math.min(chart.h - BOX_H - 4, top))),
  };
}

/** Место откреплённого баббла: утащили сейчас, запомнили или по умолчанию. */
function bubbleSpot() {
  if (bubblePos) return bubblePos;
  if (bubblePinned) return null;
  return bubbleMemo ?? {
    left: (chart.plotW - BW) / 2,
    top: chart.panesBottom - BUBBLE_FREE_GAP - BOX_H,
  };
}

function positionBubble() {
  if (!chart.aim) return;
  const spot = bubbleSpot();
  if (spot) {
    const { left, top } = clampBubble(spot.left, spot.top);
    bubbleEl.classList.add('is-detached');
    bubbleEl.classList.remove('is-below');
    bubbleEl.style.left = `${left}px`;
    bubbleEl.style.top = `${top}px`;
    return;
  }
  const { x, y } = chart.aim;
  const GAP = 20;       // от линии перекрестия до низа баббла (Figma: 326→94 при y=114)

  let left = Math.round(x - BW / 2);
  left = Math.max(4, Math.min(chart.w - BW - 4, left));

  const below = y - GAP - BOX_H < 4;
  const top = below ? Math.round(y + GAP) : Math.round(y - GAP - BOX_H);

  bubbleEl.classList.toggle('is-below', below);
  bubbleEl.style.left = `${left}px`;
  bubbleEl.style.top = `${top}px`;
  bubbleEl.style.setProperty('--corner-x', `${Math.round(Math.max(14, Math.min(BW - 14, x - left)))}px`);
}

function showBubble() {
  positionBubble();
  bubbleEl.classList.add('is-open');
  bubbleEl.setAttribute('aria-hidden', 'false');
}

function hideBubble() {
  bubbleEl.classList.remove('is-open');
  bubbleEl.setAttribute('aria-hidden', 'true');
}

/** Выход из Tracking mode — баббл снова прикреплён к перекрестию
    (при выключенной настройке место остаётся в bubbleMemo). */
function attachBubble() {
  bubblePos = null;
  bubbleEl.classList.remove('is-detached');
}

/** «Закрепить меню у перекрестия»: переключили — место забываем. */
function setBubblePinned(on) {
  bubblePinned = on;
  bubbleMemo = null;
  attachBubble();
  if (state.mode === MODE.AIM_IDLE && !chart.aimPane) positionBubble();
}

/* ── Короткие уведомления — Snackbar дизайн-системы (src/indicators-ui.js).
   Своего тоста больше нет: и заглушки, и результат действия — снекбаром. */
function toast(text, opts) {
  indUI.snackbar(text, null, opts);
}

/* ── Переходы между состояниями ───────────────────────────── */
function toDefault() {
  state.mode = MODE.DEFAULT;
  hideBubble();
  attachBubble();
  aimPos = null;
  aimAnchor = null;
  chart.setAim(null);
  syncOhlcBar();
}

function toAimDrag() {
  state.mode = MODE.AIM_DRAG;
  // пока палец на графике — только перекрестие и OHLC: баббл не мешает
  // вести палец и смотреть свечи; он появляется, когда палец отпустили
  // (toAimIdle), как на finam-chart.expo.app
  hideBubble();
}

function toAimIdle() {
  state.mode = MODE.AIM_IDLE;
  // в секции отдельной панели баббла нет: купить или поставить алерт по
  // значению осциллятора нельзя
  if (chart.aimPane) hideBubble();
  else showBubble();
}

/* ── Выделение: алерт или индикатор ───────────────────────── */
let alertSeq = 0;
let alertDragDy = 0;        // смещение пальца от линии в момент захвата

const round2 = (v) => Math.round(v * 100) / 100;
const selectedAlert = () => chart.selectedAlert();
const selectedIndicator = () => chart.selectedIndicator();
const isSelecting = () => state.mode === MODE.ALERT || state.mode === MODE.INDICATOR || state.mode === MODE.TRADE;

function renderAlertPrice({ editing = false } = {}) {
  const a = selectedAlert();
  if (!a) return;
  alertPriceEl.value = editing
    ? fmtPrice(a.price, 2)
    : `${fmtPrice(a.price, 2, true)}${RUB}`;
}

/* Новый алерт (Figma «Новый алерт», 5582:260245) — сначала черновик
   (draft): поле цены пустое и в фокусе, на графике линии нет, в карусели
   «Новый алерт» на месте текущей цены (лента в конец не едет). Алертом
   становится, когда задали цену (ввели число, степпер, протяжка) или поле
   потеряло фокус — тогда на текущей цене (onEdit ниже): пустым поле не
   остаётся. Смена режима =, %, ± фокус и пустое поле не трогает. Ушли на
   другой алерт или закрыли тулбар, пока поле ещё в фокусе, — черновик
   пропадает. */
let draftId = null;
// Цена подставилась сама (потеря фокуса с пустым полем) — алерт ещё не
// подтверждён: задали цену, условие или комментарий — подтверждён; закрыли
// шторку, тулбар или ушли на другой алерт, ничего не задав, — его нет
let autoId = null;
const touchAuto = (a) => { if (a && a.id === autoId) autoId = null; };

/** Неподтверждённый алерт с подставленной ценой — убрать. */
function dropAuto() {
  const i = chart.alerts.findIndex((x) => x.id === autoId);
  autoId = null;
  if (i >= 0) chart.alerts.splice(i, 1);
}

/** Черновик получил цену — теперь это обычный алерт. */
function commitDraft() {
  const a = chart.alerts.find((x) => x.id === draftId);
  draftId = null;
  if (a) delete a.draft;
}

/** Черновик без цены — убрать, будто его не было. */
function dropDraft() {
  const i = chart.alerts.findIndex((x) => x.id === draftId && x.draft);
  draftId = null;
  if (i >= 0) chart.alerts.splice(i, 1);
}

/** Объекты карусели: алерты — по убыванию цены, как на графике сверху вниз. */
function slides() {
  if (state.mode === MODE.TRADE) return trade.list();
  if (state.mode === MODE.ALERT) {
    return [...chart.alerts]
      // черновик нового — последним; цену задали — встаёт по ней
      .sort((a, b) => (a.id === draftId) - (b.id === draftId) || b.price - a.price)
      // в карусели цифры табличные (моноширинные) — тут обычный пробел
      .map((a) => ({ id: a.id, label: a.id === draftId ? 'Новый алерт' : `${fmtPrice(a.price, 2, true)} ₽` }));
  }
  // у разноцветных линий подпись — цвета текста (Figma «3 colors»)
  return chart.indicators.map((d) => ({
    id: d.id, label: chart.indicatorTitle(d), color: chart.indicatorTextColor(d) ?? 'var(--text-base-default)',
  }));
}

function currentId() {
  if (state.mode === MODE.TRADE) return trade.selected;
  return state.mode === MODE.ALERT ? chart.selectedAlertId : chart.selectedIndicatorId;
}
const modeKind = () => (state.mode === MODE.TRADE ? 'trade' : state.mode === MODE.ALERT ? 'alert' : 'indicator');

const carousel = new Carousel($('#slideNav'), {
  // через центр прошёл новый элемент — выделяем его на графике
  onChange(i) {
    if (!isSelecting()) return;   // тулбар закрыт — лента ничего не выделяет
    const item = slides()[i];
    if (item && item.id !== currentId()) select(modeKind(), item.id);
  },
  // тап по заголовку индикатора в центре — расширенные настройки в mid
  onTapCurrent() {
    if (advSheet.enabled() && advSheet.state === 'closed') advSheet.open('mid');
  },
});

/* Расширенные настройки индикатора: тулбар вырастает в шторку (только Б —
   у А нет grabber), см. src/adv-sheet.js. Внутри пока заголовок и
   описание из каталога, контролы — следующей задачей. */
const CATALOG_BY_ID = new Map(CATALOG.map((x) => [x.id, x]));
const advBodyEl = $('#advBody');
const advFavEl = toolbarEl.querySelector('.advfoot [data-act="fav"]');
const advResetEl = toolbarEl.querySelector('.advfoot [data-act="reset"]');
const advSheet = new AdvSheet({
  el: toolbarEl,
  scrim: $('#advScrim'),
  body: advBodyEl,
  screen: screenEl,
  navbar: $('.navbar-base'),
  enabled: () => toolbarEl.dataset.variant === 'b' && isSelecting()
    && !toolbarEl.classList.contains('is-pricesel'),
  // шторку закрыли — черновик нового алерта без цены пропадает вместе с ней
  // и неподтверждённый (цена подставилась сама, ничего не задали)
  onExit() { if ((draftId != null && selectedAlert()?.draft) || autoId != null) closeToolbar(); },
  onEnter() {
    stopGrabberHint();   // подсказка сработала — шторку уже тянут
    stopRepeat();
    closePalette();
    advForm.closeMenu();   // выбор типа линии и меню цены с прошлого раза
    alertForm.close();
    renderAdv();
    // в горизонтальном режиме карусель до входа скрыта и ширины не знает
    if (landscape) carousel.layout();
  },
});

/* Поля настроек (src/adv-form.js): правка сразу пересчитывает индикатор */
const advForm = initAdvForm({
  bodyEl: advBodyEl,
  frameEl: toolbarEl,
  catalog: CATALOG_BY_ID,
  hasSignals: (cat) => WITH_SIGNALS.has(cat),
  onChange(d, what) {
    if (what === 'params') chart.computeIndicator(d);
    syncToolbar({ animate: false });
    // подпись в карусели поменяла ширину — перемерить
    if (what === 'params') carousel.layout({ remeasure: true });
  },
  onScrub: (on) => onScrub(on),
  onEdit: (on, s) => onFieldEdit(on, s),
  // А (deprecated): палитра поверх содержимого шторки
  openColor(d, k, btn) {
    // у одной линии цвет — тот же, что в тулбаре
    const line = lineStyles(d).length > 1 ? k : null;
    if (paletteOpen() && paletteAnchor === btn) closePalette();
    else openPalette({ line, anchor: btn });
  },
  // Б: ячейка стиля — шторка стилей этой линии
  openStyle(d, k, cell, label, kind) {
    if (kind === 'fill') styleSheet.open(fillTarget(d, k, label));
    // k — номера линий строки (группа стилей Финама); все линии индикатора —
    // как «целиком» (null), чтобы у одной линии цвет шёл и в тулбар
    else styleSheet.open(styleTarget(d, k.length === lineStyles(d).length ? null : k, label));
  },
  variant: () => toolbarEl.dataset.variant,
});

/* Поле ввода под клавиатурой. iOS сама прокручивает к полю весь экран, если
   оно окажется под клавиатурой, — а мы потом возвращали экран на место и
   докручивали шторку: контент прыгал туда-обратно (видео с iPhone). Поэтому
   поле поднимаем заранее, в момент фокуса, — до того как клавиатура выехала
   и iOS решила, куда крутить: шторку — на всю высоту, содержимое — так,
   чтобы поле встало в 24 над клавиатурой. Высоту клавиатуры знаем по
   прошлому разу (visualViewport), в первый раз — прикидкой. Когда
   клавиатура выехала, сверяемся с настоящей высотой и докручиваем плавно.
   Ушла — содержимое опускается вместе с ней, а не падает разом. На
   десктопе экранной клавиатуры нет — ничего не двигаем. */
// v2: прежний замер вычитал сдвиг экрана, который iOS успевала сделать, —
// высота выходила меньше настоящей, поле не дотягивало и iOS крутила снова
const KB_KEY = 'finam-chart:kb-h2';
const KB_GAP = 24;          // поле над клавиатурой — с запасом, чтобы iOS не сочла его закрытым
const KB_GUESS = 0.44;      // клавиатура с подсказками и панелью ✓ на iPhone 16 — ≈ 375 из 852
const KB_OUT_MS = 280;      // содержимое опускается за время ухода клавиатуры
const touchKeyboard = matchMedia('(hover: none) and (pointer: coarse)').matches;
// На компьютере вместо системной — своя цифровая клавиатура (src/keypad.js):
// прототип смотрят как телефон. Поля поднимаются над ней так же
const keypad = initKeypad({
  host: screenEl,
  enabled: () => !screenEl.classList.contains('is-device'),
  onToggle(open) {
    document.documentElement.style.setProperty('--kb-inset', open ? `${KEYPAD_H}px` : '0px');
    if (open) setTimeout(revealEditField, 260);   // выехала — проверить, видно ли поле
  },
});
let kbH = 0;
try { kbH = +localStorage.getItem(KB_KEY) || 0; } catch { /* без хранилища — прикидка */ }
let editField = null;
let kbOutRaf = 0;

function onFieldEdit(on, s) {
  cancelAnimationFrame(kbOutRaf);
  if (on) {
    toolbarEl.classList.add('is-editing');
    editField = s;
    liftForKeyboard(s.el);
    // клавиатура выехала (resize у visualViewport, ниже) — сверяемся; таймер —
    // если resize не пришёл
    setTimeout(revealEditField, 400);
    return;
  }
  editField = null;
  lowerAfterKeyboard();
}

/** Поднять поле над будущей клавиатурой — до того, как она выехала. */
function liftForKeyboard(el) {
  const pad = keypad.enabled();
  if (!(touchKeyboard || pad) || !advSheet.active) return;
  const kb = pad ? KEYPAD_H : kbH || Math.round(innerHeight * KB_GUESS);
  toolbarEl.style.setProperty('--kb-est', `${kb}px`);
  // и если шторка ещё едет в mid — перенаправляем её на max
  if (advSheet.state !== 'max') advSheet.open('max');
  // верх содержимого, когда шторка встанет на max; поле — в координатах содержимого
  const top = screenEl.getBoundingClientRect().bottom - advSheet.heightOf('max') + advBodyEl.offsetTop;
  const bottom = el.getBoundingClientRect().bottom - advBodyEl.getBoundingClientRect().top + advBodyEl.scrollTop;
  const want = bottom - (innerHeight - kb - KB_GAP - top);
  if (want > advBodyEl.scrollTop) advBodyEl.scrollTop = want;
}

/** Клавиатура уходит: содержимое плавно к месту, потом снимаем запас под неё. */
function lowerAfterKeyboard() {
  const done = () => {
    toolbarEl.classList.remove('is-editing');
    toolbarEl.style.removeProperty('--kb-est');
  };
  const pad = Math.max(
    parseFloat(document.documentElement.style.getPropertyValue('--kb-inset')) || 0,
    parseFloat(toolbarEl.style.getPropertyValue('--kb-est')) || 0,
  );
  const from = advBodyEl.scrollTop;
  const to = Math.max(0, Math.min(from, advBodyEl.scrollHeight - pad - advBodyEl.clientHeight));
  if (!toolbarEl.classList.contains('is-editing') || to >= from - 0.5) { done(); return; }
  const t0 = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - t0) / KB_OUT_MS);
    advBodyEl.scrollTop = from + (to - from) * (1 - (1 - t) ** 3);
    if (t < 1) kbOutRaf = requestAnimationFrame(step);
    else done();
  };
  kbOutRaf = requestAnimationFrame(step);
}

function revealEditField() {
  if (!editField?.el.classList.contains('is-editing')) return;
  const vb = window.visualViewport;
  const bottom = (keypad.isOpen()
    ? screenEl.getBoundingClientRect().bottom - KEYPAD_H
    : vb ? vb.offsetTop + vb.height : innerHeight) - KB_GAP;
  const r = editField.el.getBoundingClientRect();
  if (r.bottom <= bottom) return;
  if (advSheet.state !== 'max') {
    if (advSheet.anim) return;   // уже едет — resize от клавиатуры приходит пачкой
    advSheet.open('max');
    setTimeout(revealEditField, 400);   // шторка доехала — проверить ещё раз
    return;
  }
  // поправка к прикидке — плавно, а не скачком
  advBodyEl.scrollTo({ top: advBodyEl.scrollTop + r.bottom - bottom, behavior: 'smooth' });
}
window.visualViewport?.addEventListener('resize', () => {
  if (!editField) return;
  // настоящая высота клавиатуры — на следующий раз поднимем поле точно
  const vb = window.visualViewport;
  // без offsetTop: сдвиг видимой области к полю — не часть клавиатуры
  const kb = Math.round(innerHeight - vb.height);
  if (kb > 120 && kb !== kbH) {
    kbH = kb;
    try { localStorage.setItem(KB_KEY, String(kb)); } catch { /* не запомнили — не страшно */ }
  }
  revealEditField();
});

function renderAdv() {
  if (state.mode === MODE.TRADE) {
    tradeForm.render(trade.get());
    return;
  }
  if (state.mode === MODE.ALERT) {
    const a = selectedAlert();
    if (a) alertForm.render(a);
    return;
  }
  const d = selectedIndicator();
  if (!d) return;
  advForm.render(d);
  // сбрасывать нечего — кнопка неактивна
  advResetEl.disabled = !settingsChanged(d);
  const fav = indUI.isFav(d.cat);
  advFavEl.innerHTML = ICONS[fav ? 'star-filled' : 'star'];
  advFavEl.setAttribute('aria-pressed', String(fav));
  advFavEl.setAttribute('aria-label', fav ? 'Убрать из избранного' : 'В избранное');
}

/** Из вкладки «На графике» (Б) и шторки «Индикаторы» (А) — сразу на всю высоту. */
function openSettings(id) {
  selectIndicator(id);
  advSheet.open('max', { fromBelow: true });
  return true;
}

// откуда лента едет к новому алерту (startNewAlert) — один раз;
// slideCollapse — удалили текущий, сосед подъезжает (deleteSelected)
let slideFrom = null;
let slideCollapse = null;

function renderSlides({ animate = true } = {}) {
  const list = slides();
  const fromId = slideFrom;
  const collapse = slideCollapse;
  slideFrom = null;
  slideCollapse = null;
  carousel.setItems(list, Math.max(0, list.findIndex((x) => x.id === currentId())), { animate, fromId, collapse });
}

/** Пауза алерта / видимость индикатора — кнопки обоих вариантов тулбара. */
function syncToggles(active, label, icon) {
  for (const b of toolbarEl.querySelectorAll('[data-act="toggle"]')) {
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-label', label);
    b.innerHTML = ICONS[icon];
  }
}

/* Кнопка сигналов — только у индикаторов с сигналами (в вебе
   SeriesType.supportsSignals, в каталоге — signals); у остальных её нет */
const WITH_SIGNALS = new Set(CATALOG.filter((x) => x.signals).map((x) => x.id));
const signalEls = toolbarEl.querySelectorAll('[data-signals]');

/* Сигналы на графике — по кнопке, у каждого индикатора свои; по умолчанию
   выключены (в макете кнопка — signal.slash). В А выключенная приглушена. */
function syncSignals(d) {
  for (const el of signalEls) {
    el.hidden = !WITH_SIGNALS.has(d.cat);
    el.innerHTML = ICONS[d.signals ? 'signal' : 'signal-slash'];
    el.setAttribute('aria-label', d.signals ? 'Скрыть сигналы' : 'Показать сигналы');
    el.setAttribute('aria-pressed', String(!!d.signals));
    if (el.classList.contains('tb-btn')) el.classList.toggle('is-muted', !d.signals);
  }
}

function toggleSignals() {
  const d = selectedIndicator();
  if (!d) return;
  d.signals = !d.signals;
  syncSignals(d);
  chart.invalidate();
}

function syncToolbar({ animate = true } = {}) {
  toolbarEl.dataset.mode = modeKind();
  if (state.mode !== MODE.TRADE) toolbarEl.classList.remove('is-pos', 'is-lv');
  if (state.mode === MODE.TRADE) {
    const o = trade.get();
    if (!o) return;
    syncTradeBar(o);
    if (advSheet.active) renderAdv();
  } else if (state.mode === MODE.ALERT) {
    const a = selectedAlert();
    if (!a) return;
    syncToggles(a.paused, a.paused ? 'Снять с паузы' : 'Поставить на паузу', a.paused ? 'play-circle' : 'pause-circle');
    syncCondition(a);
    syncAlertTag(a);
    if (document.activeElement !== alertPriceEl) renderAlertPrice();
    if (advSheet.active) renderAdv();
  } else {
    const d = selectedIndicator();
    if (!d) return;
    syncToggles(d.hidden, d.hidden ? 'Показать' : 'Скрыть', d.hidden ? 'eye-slash' : 'eye');
    syncSignals(d);
    toolbarEl.style.setProperty('--ind-color', d.color);
    // Ic_Color: заливка — цвета линий (градиент у разных); тип линии — своей
    // кнопкой, иконкой текущего (у разных — по первой линии)
    const styles = lineStyles(d);
    // Б: цвет и прозрачность пополам (Figma Color w. opacity, 4789:32230);
    // без линий — цвета значков и заливок
    const swatch = SETTINGS[d.cat]?.noLines ? fillStyles(d) : styles;
    const icon = styleIcon(swatch.map((st) => st.color), d.opacity ?? 1);
    for (const b of toolbarEl.querySelectorAll('.tbb [data-act="color"]')) b.innerHTML = icon;
    const type = LINE_TYPES.find((t) => t.id === styles[0].type) ?? LINE_TYPES[0];
    for (const b of toolbarEl.querySelectorAll('[data-act="linetype"]')) {
      // у фракталов линий нет, у точек SAR нет типа — менять нечего
      b.hidden = !!(SETTINGS[d.cat]?.noLines || SETTINGS[d.cat]?.noType);
      b.innerHTML = ICONS[type.icon];
      b.setAttribute('aria-label', `Тип линии: ${type.label.toLowerCase()}`);
    }
    syncPalette();
    if (advSheet.active) renderAdv();
  }
  renderSlides({ animate });
  chart.invalidate();
}

function openToolbar() {
  // только что открытый тулбар ставит ленту на место без прокрутки
  const wasOpen = toolbarEl.classList.contains('is-open');
  toolbarEl.classList.add('is-open');
  screenEl.classList.add('is-selecting');   // гасим период и кнопки заявки
  toolbarEl.setAttribute('aria-hidden', 'false');
  syncToolbar({ animate: wasOpen });
  // при открытии тулбара шрифт уже точно применён — перемеряем подписи
  if (!wasOpen) carousel.layout({ remeasure: true });
}

/* Подсказка, что тулбар Б тянется в шторку настроек: ручка качается
   (styles.css, grabber-hint). Зовёт каталог, когда на пустой график
   добавили первый индикатор. Гасят её расширенные настройки (тап по
   заголовку или свайп вверх — advSheet.onEnter) и закрытие тулбара. */
function hintGrabber() {
  if (toolbarEl.dataset.variant !== 'b') return;
  toolbarEl.classList.remove('is-grabber-hint');
  void toolbarEl.offsetWidth;   // перезапуск анимации
  toolbarEl.classList.add('is-grabber-hint');
}
const stopGrabberHint = () => toolbarEl.classList.remove('is-grabber-hint');
toolbarEl.addEventListener('animationend', (e) => { if (e.animationName === 'grabber-hint') stopGrabberHint(); });

function closeToolbar() {
  if (draftId != null) dropDraft();
  if (autoId != null) { dropAuto(); chart.invalidate(); }
  stopGrabberHint();
  stopRepeat();
  closePalette();
  closePriceSelect();
  alertPriceEl.blur();
  tradeForm.close();
  advSheet.dismiss();   // настройки уходят вниз вместе с тулбаром
  toolbarEl.classList.remove('is-open', 'is-keyboard');
  screenEl.classList.remove('is-selecting');
  toolbarEl.setAttribute('aria-hidden', 'true');
}

function clearAim() {
  hideBubble();
  attachBubble();
  chart.setAim(null);
  syncOhlcBar();
  aimPos = null;
  aimAnchor = null;
}

/** Выделить алерт и открыть его тулбар. */
function selectAlert(id) {
  leaveTrade();
  if (draftId != null && id !== draftId) dropDraft();   // ушли с нового без цены — его нет
  if (autoId != null && id !== autoId) dropAuto();      // и с неподтверждённого тоже
  closePalette();
  if (id !== chart.selectedAlertId) closePriceSelect();
  chart.selectedIndicatorId = null;
  chart.selectedAlertId = id;
  state.mode = MODE.ALERT;
  clearAim();
  openToolbar();
}

/** Выделить индикатор и открыть его тулбар. */
function selectIndicator(id) {
  leaveTrade();
  chart.selectedAlertId = null;
  chart.pressedAlertId = null;
  chart.selectedIndicatorId = id;
  state.mode = MODE.INDICATOR;
  clearAim();
  openToolbar();
}

/** Выделить объект торговли (TP / SL, ордер, новая заявка) и открыть тулбар. */
function selectTrade(id) {
  if (draftId != null) dropDraft();
  if (autoId != null) dropAuto();
  closePalette();
  closePriceSelect();
  chart.selectedAlertId = null;
  chart.pressedAlertId = null;
  chart.selectedIndicatorId = null;
  trade.select(id);
  state.mode = MODE.TRADE;
  clearAim();
  openToolbar();
}

/** Ушли из торговли: черновые правки отброшены, новая заявка убрана. */
function leaveTrade() {
  if (trade.leave()) indUI.snackbar('Изменения не применены');
}

/** Снять выделение и вернуться в default (тап мимо объектов). */
function deselect() {
  leaveTrade();
  chart.selectedAlertId = null;
  chart.pressedAlertId = null;
  chart.selectedIndicatorId = null;
  state.mode = MODE.DEFAULT;
  closeToolbar();
  chart.invalidate();
}

/** Выбор тапом по графику — с тем же щелчком, что и в карусели. */
function selectByTap(hit) {
  const same = hit.kind === 'trade' ? hit.id === trade.selected
    : hit.kind === 'alert' ? hit.id === chart.selectedAlertId : hit.id === chart.selectedIndicatorId;
  if (!same) tick();
  select(hit.kind, hit.id);
}

function select(kind, id) {
  if (kind === 'trade') selectTrade(id);
  else if (kind === 'alert') selectAlert(id);
  else selectIndicator(id);
}

/** fromForm — цену двигает поле в шторке: его значение не пересчитываем. */
function setAlertPrice(price, { fromForm = false } = {}) {
  const a = selectedAlert();
  if (!a) return;
  if (!fromForm) touchAuto(a);   // тянули линию, степперы тулбара — цену задали сами
  a.price = round2(Math.max(ALERT_STEP, price));
  if (document.activeElement !== alertPriceEl) renderAlertPrice();
  if (!fromForm && advSheet.active) renderAdv();
  renderSlides();
  chart.invalidate();
}

/**
 * Что под тапом, по приоритету: колокольчик алерта → бейдж легенды →
 * линия алерта (только вариант Б, полоса 4 pt) → линия индикатора. В
 * варианте А линия алерта сама по себе не выделяет — только тянет уже
 * выделенный (п. 8 постановки).
 */
function hitObject(p) {
  const bell = chart.alertBellAt(p.x, p.y);
  if (bell) return { kind: 'alert', id: bell.id };
  const legend = chart.legendAt(p.x, p.y) ?? chart.paneLegendAt(p.x, p.y);
  if (legend) return { kind: 'indicator', id: legend.id };
  const alertLine = chart.variant === 'b' && chart.alertLineAt(p.x, p.y);
  if (alertLine) return { kind: 'alert', id: alertLine.id };
  const line = chart.indicatorAt(p.x, p.y);
  if (line) return { kind: 'indicator', id: line.id };
  return null;
}

/** Объект под тапом: алерт по колокольчику и бейдж легенды — первыми, затем
 *  линии торговли (TP / SL, ордера, новая заявка), затем остальные линии. */
function hitAny(p) {
  const bell = chart.alertBellAt(p.x, p.y);
  if (bell) return { kind: 'alert', id: bell.id };
  if (!chart.legendAt(p.x, p.y) && !chart.paneLegendAt(p.x, p.y)) {
    const t = trade.objectAt(p);
    if (t) return { kind: 'trade', id: t };
  }
  return hitObject(p);
}

/* ── Жесты ────────────────────────────────────────────────── */
const pointers = new Map();
let lp = 0;                 // таймер long-press
let panning = false;
let camePressedFromIdle = false;
let startX = 0;
let startY = 0;
let startTime = 0;
let lastX = 0;
let lastY = 0;
let lastMoveTime = 0;
let velocity = 0;
let pinch = null;
// масштаб по высоте: палец на шкале цен, снимок диапазона на касании;
// moved — потянули дальше MOVE_SLOP (иначе это обычный тап)
let scaleDrag = null;
// касание забрал слой торговли (тянут TP / SL или полосу заявки)
let tradeTouch = false;
// разделитель секции отдельной панели под пальцем: снимок высот (src/chart.js)
let dividerDrag = null;
// пан начат в секции с ручной шкалой — по вертикали двигается она
let panPane = null;
// вертикальный свайп по графику скроллит экран, когда график выше стандартного
let vscroll = false;
let startClientY = 0;
/** Сдвиг пальца вертикальный и экран есть куда скроллить — отдать жест экрану. */
function wantsVScroll(p) {
  const dx = Math.abs(p.x - startX);
  const dy = Math.abs(p.y - startY);
  return dy > dx * 1.2 && settings.canScroll();
}

// Позиция перекрестия до примагничивания к свече: aimPos — текущая,
// aimAnchor — снимок на момент касания, от него считается дельта.
let aimPos = null;
let aimAnchor = null;

function moveAim(x, y) {
  aimPos = {
    x: Math.max(0, Math.min(chart.plotW, x)),
    y: Math.max(2, Math.min(chart.panesBottom - 2, y)),
  };
  chart.setAim(aimPos.x, aimPos.y);
  syncOhlcBar();
  // баббл едет над перекрестием; ушло в секцию отдельной панели — прячем
  if (state.mode === MODE.AIM_IDLE) {
    if (chart.aimPane) hideBubble();
    else if (bubbleEl.classList.contains('is-open')) positionBubble();
    else showBubble();
  }
}

let animRaf = 0;
let animKind = null;        // 'inertia' | 'spring'
let springFrom = 0;
let springTo = 0;
let springStart = 0;
let springMs = 260;

function stopAnim() {
  if (animRaf) cancelAnimationFrame(animRaf);
  animRaf = 0;
  animKind = null;
}

// dy — только в ручном масштабе: тогда график свободно двигается и по
// вертикали, как в боевом приложении; в «Авто» высоту ведёт автомасштаб
function applyPan(delta, dy = 0) {
  if (dy && panPane) { if (panPane.manualScale) panPane.panBy(dy); }
  else if (dy && chart.manualScale) chart.panPrice(dy);
  let p = chart.pan + delta;
  const { min, max } = chart.panBounds();
  if (p < min) p = min + (p - min) * RUBBER;
  else if (p > max) p = max + (p - max) * RUBBER;
  chart.pan = p;
  chart.invalidate();
}

function settle() {
  const { min, max } = chart.panBounds();
  if (chart.pan < min || chart.pan > max) {
    springFrom = chart.pan;
    springTo = chart.pan < min ? min : max;
    springStart = performance.now();
    springMs = 260;
    animKind = 'spring';
    animRaf = requestAnimationFrame(animStep);
    return;
  }
  if (Math.abs(velocity) > 0.05) {
    animKind = 'inertia';
    lastMoveTime = performance.now();
    animRaf = requestAnimationFrame(animStep);
  }
}

function animStep(now) {
  animRaf = 0;
  if (animKind === 'spring') {
    const t = Math.min(1, (now - springStart) / springMs);
    const e = 1 - Math.pow(1 - t, 3);
    chart.pan = springFrom + (springTo - springFrom) * e;
    chart.invalidate();
    if (t < 1) animRaf = requestAnimationFrame(animStep);
    else animKind = null;
    return;
  }
  if (animKind === 'inertia') {
    const dt = Math.min(48, now - lastMoveTime);
    lastMoveTime = now;
    const dir = Math.sign(velocity);
    const speed = Math.max(0, Math.abs(velocity) - FRICTION * dt);
    velocity = dir * speed;
    const { min, max } = chart.panBounds();
    let p = chart.pan + velocity * dt;
    if (p <= min || p >= max) {
      chart.pan = Math.min(max, Math.max(min, p));
      chart.invalidate();
      animKind = null;
      return;
    }
    chart.pan = p;
    chart.invalidate();
    if (speed > 0.02) animRaf = requestAnimationFrame(animStep);
    else animKind = null;
  }
}

/* Кнопка возврата (Chart.Easy.ReturnButton): видна, пока график уведён в
   прошлое дальше RETURN_AFTER ширины; тап докатывает к виду по умолчанию
   той же кривой, что и карусель, — ease-out cubic за RETURN_MS. */
const returnBtnEl = $('#chartReturn');
const autoBtnEl = $('#chartAuto');
// «Авто» у секций отдельной панели — копии кнопки графика у низа их шкалы
const paneAutoEls = new Map();
const watermarkEl = document.querySelector('.watermark');
let watermarkLift = 0;
let panesOffset = -1;
chart.onDraw = () => {
  const show = chart.pan > chart.w * RETURN_AFTER;
  if (show !== returnBtnEl.classList.contains('is-shown')) returnBtnEl.classList.toggle('is-shown', show);
  if (chart.manualScale !== autoBtnEl.classList.contains('is-shown')) autoBtnEl.classList.toggle('is-shown', chart.manualScale);
  // под графиком цены — секции: кнопки и водяной знак поднимаются над ними
  const below = chart.h - chart.priceH;
  if (below !== panesOffset) {
    panesOffset = below;
    autoBtnEl.style.bottom = `${below}px`;
    returnBtnEl.style.bottom = `${below + 7}px`;
  }
  // водяной знак — над секциями (у каждого варианта свой отступ в
  // styles.css, сюда только добавка); теги скрытых индикаторов занимают
  // его угол — тогда знак прячем, а не поднимаем
  const wmLift = below - M.timelineH;
  if (watermarkEl && wmLift !== watermarkLift) {
    watermarkLift = wmLift;
    watermarkEl.style.setProperty('--lift', `${wmLift}px`);
  }
  const wmHide = chart.hiddenTagsH > 0;
  if (watermarkEl && wmHide !== watermarkEl.hidden) watermarkEl.hidden = wmHide;
  const panes = chart.panes;
  for (const [id, el] of paneAutoEls) {
    if (!panes.some((sc) => sc.d.id === id)) { el.remove(); paneAutoEls.delete(id); }
  }
  for (const sc of panes) {
    let el = paneAutoEls.get(sc.d.id);
    if (!el) {
      el = autoBtnEl.cloneNode(true);
      el.removeAttribute('id');
      el.classList.remove('is-shown');
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      const id = sc.d.id;
      el.querySelector('button').addEventListener('click', () => {
        tick();
        const pane = chart.subs.get(id);
        if (pane) pane.manualScale = false;   // шкала плавно вернётся к экстремумам
        chart.invalidate();
      });
      autoBtnEl.after(el);
      paneAutoEls.set(sc.d.id, el);
    }
    const bottom = `${chart.h - sc.bottom}px`;
    if (el.style.bottom !== bottom) el.style.bottom = bottom;
    // ниже кнопки места мало — прячем, пока секцию не растянут
    const on = sc.manualScale && sc.hh >= 80;
    if (on !== el.classList.contains('is-shown')) el.classList.toggle('is-shown', on);
  }
};
autoBtnEl.addEventListener('pointerdown', (e) => e.stopPropagation());
autoBtnEl.querySelector('button').addEventListener('click', () => { tick(); chart.autoScale(); });
returnBtnEl.addEventListener('pointerdown', (e) => e.stopPropagation());
returnBtnEl.addEventListener('click', () => {
  stopAnim();
  velocity = 0;
  springFrom = chart.pan;
  springTo = 0;
  springStart = performance.now();
  springMs = RETURN_MS;
  animKind = 'spring';
  animRaf = requestAnimationFrame(animStep);
});

function localPoint(ev) {
  const r = canvas.getBoundingClientRect();
  return { x: ev.clientX - r.left, y: ev.clientY - r.top };
}

function cancelLongPress() {
  if (lp) { clearTimeout(lp); lp = 0; }
}

chartEl.addEventListener('pointerdown', (ev) => {
  if (ev.button != null && ev.button !== 0) return;
  try { chartEl.setPointerCapture(ev.pointerId); } catch { /* синтетические события */ }
  // первый палец нового касания: всё, что осталось в pointers, — касания,
  // чьё отпускание до графика не дошло (iOS отдаёт его меню, открывшемуся
  // под пальцем). Иначе следующий тап считался бы вторым пальцем — щипком
  if (ev.isPrimary) { pointers.clear(); pinch = null; scaleDrag = null; tradeTouch = false; vscroll = false; dividerDrag = null; }
  const p = localPoint(ev);
  pointers.set(ev.pointerId, p);
  startClientY = ev.clientY;

  // выделенный объект торговли тянется за линию — как выделенный алерт
  if (pointers.size === 1 && state.mode === MODE.TRADE && trade.down(p)) {
    tradeTouch = true;
    stopAnim();
    startX = lastX = p.x; startY = lastY = p.y; startTime = performance.now();
    return;
  }

  if (pointers.size === 2) {
    // масштабирование двумя пальцами
    cancelLongPress();
    stopAnim();
    panning = false;
    if (dividerDrag) { dividerDrag = null; chart.pressedDivider = null; }
    const [a, b] = [...pointers.values()];
    const midX = (a.x + b.x) / 2;
    pinch = {
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      pitch0: chart.pitch,
      index: chart.indexAt(midX),
    };
    return;
  }
  if (pointers.size > 2) return;

  stopAnim();
  velocity = 0;
  panning = false;
  startX = lastX = p.x;
  lastY = p.y;
  startY = p.y;
  startTime = performance.now();
  lastMoveTime = startTime;

  panPane = chart.paneAt(p.y);
  const aiming = state.mode === MODE.AIM_IDLE || state.mode === MODE.AIM_DRAG;

  // разделитель секции отдельной панели: зона 13 (6 + линия + 6) — тянут
  // сразу, без удержания; полосы над и под линией подсвечиваются
  const div = aiming ? null : chart.dividerAt(p.y);
  if (div != null) {
    cancelLongPress();
    dividerDrag = chart.dividerSnapshot(div);
    chart.pressedDivider = div;
    tick();
    chart.invalidate();
    return;
  }

  // шкала цен справа: тянут вверх-вниз — масштаб по высоте (колокольчик
  // алерта заходит на шкалу — его не перехватываем); у секции — её шкала
  if (p.x > chart.plotW && !aiming) {
    if (panPane) {
      scaleDrag = { pane: panPane, lo: panPane.lo, hi: panPane.hi, moved: false };
      return;
    }
    if (p.y < chart.priceH && !chart.alertBellAt(p.x, p.y)) {
      scaleDrag = { lo: chart.lo, hi: chart.hi, moved: false };
      return;
    }
  }

  // долгое нажатие на легенду — меню «Скрыть все / Удалить все» вместо
  // перекрестия; при выделенном индикаторе тоже. У отдельной панели — на
  // её легенде или на тегах скрытых внизу графика: окно затемнения вокруг
  // своей группы (легенда секции — одна, теги скрытых — все вместе)
  const legendOn = state.mode === MODE.DEFAULT || state.mode === MODE.INDICATOR;
  const paneTag = legendOn && !chart.legendAt(p.x, p.y) && chart.paneLegendAt(p.x, p.y);
  if (legendOn && (chart.legendAt(p.x, p.y) || paneTag)) {
    lp = setTimeout(() => {
      lp = 0;
      if (panning || pinch) return;
      // касание отдано меню: график его больше не ведёт, и отпускание —
      // дойдёт оно сюда или нет — уже не тап
      pointers.clear();
      tick();
      const r = canvas.getBoundingClientRect();
      const byId = new Map(chart.indicators.map((d) => [d.id, d]));
      const hits = !paneTag ? chart.legendHits
        : paneTag.hidden ? chart.paneLegendHits.filter((h) => byId.get(h.id)?.hidden)
          : chart.paneLegendHits.filter((h) => h.id === paneTag.id);
      const left = Math.min(...hits.map((h) => h.x));
      const top = Math.min(...hits.map((h) => h.y));
      indUI.openLegendMenu(new DOMRect(r.left + left, r.top + top,
        Math.max(...hits.map((h) => h.x + h.w)) - left, Math.max(...hits.map((h) => h.y + h.h)) - top),
      paneTag?.hidden ? 'top' : 'bottom');
    }, LONG_PRESS_MS);
    return;
  }

  if (state.mode === MODE.ALERT) {
    // выделенный алерт тянется за линию, пока палец на ней — drag handle
    // при этом прячется (состояние pressed)
    const a = selectedAlert();
    if (a && chart.alertAt(p.y)?.id === a.id && p.x < chart.plotW) {
      chart.pressedAlertId = a.id;
      alertDragDy = chart.yOf(a.price) - p.y;
      chart.invalidate();
    } else aimLongPress();
  } else if (state.mode === MODE.INDICATOR || state.mode === MODE.TRADE) {
    aimLongPress();
  } else if (state.mode === MODE.AIM_IDLE) {
    camePressedFromIdle = true;
    aimAnchor = aimPos ? { ...aimPos } : null;
    toAimDrag();
  } else if (state.mode === MODE.DEFAULT) {
    aimLongPress();
  }
});

/* Долгое нажатие на графике — Tracking mode. Из выделения алерта или
   индикатора тоже — короткий путь, без тапа мимо: выделение снимается,
   тулбар уходит, перекрестие встаёт под пальцем. Не мешает остальным
   долгим нажатиям: легенда (меню) и линия выделенного алерта (перетаскивание)
   разбираются раньше, сдвиг пальца отменяет. */
function aimLongPress() {
  camePressedFromIdle = false;
  const from = state.mode;
  lp = setTimeout(() => {
    lp = 0;
    if (panning || pinch || vscroll || state.mode !== from) return;
    if (from !== MODE.DEFAULT) deselect();
    toAimDrag();
    moveAim(startX, startY + AIM_OFFSET_Y);
    aimAnchor = { ...aimPos };
    navigator.vibrate?.(8);
  }, LONG_PRESS_MS);
}

chartEl.addEventListener('pointermove', (ev) => {
  if (!pointers.has(ev.pointerId)) return;
  const p = localPoint(ev);
  pointers.set(ev.pointerId, p);

  if (tradeTouch) { trade.move(p); return; }
  if (vscroll) { settings.vscrollMove(ev.clientY); return; }
  if (dividerDrag && pointers.size === 1) {
    chart.dragDivider(dividerDrag, p.y - startY);
    return;
  }

  if (scaleDrag && pointers.size === 1) {
    const dy = p.y - startY;
    if (!scaleDrag.moved && Math.abs(dy) < MOVE_SLOP) return;
    scaleDrag.moved = true;
    // вниз — сжать (диапазон шире), вверх — растянуть; ×e на 160 px
    if (scaleDrag.pane) {
      scaleDrag.pane.scaleBy(Math.exp(dy / SCALE_DRAG_PX), scaleDrag);
      chart.invalidate();
    } else chart.scaleBy(Math.exp(dy / SCALE_DRAG_PX), scaleDrag);
    return;
  }

  if (pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const midX = (a.x + b.x) / 2;
    const next = Math.max(M.minPitch, Math.min(M.maxPitch, pinch.pitch0 * (dist / pinch.dist)));
    chart.pitch = next;
    const n = chart.series.length;
    chart.pan = midX - chart.plotW + chart.rightGap + (n - 1 - pinch.index) * next;
    chart.pan = chart.clampPan(chart.pan);
    chart.invalidate();
    return;
  }

  const dx = p.x - lastX;
  const dist = Math.hypot(p.x - startX, p.y - startY);
  const now = performance.now();

  if (chart.pressedAlertId != null) {
    setAlertPrice(chart.priceAt(p.y + alertDragDy));
    lastX = p.x;
    lastY = p.y;
    lastMoveTime = now;
    return;
  }

  if (isSelecting()) {
    if (!panning && dist > MOVE_SLOP) {
      cancelLongPress();
      if (wantsVScroll(p)) { vscroll = true; settings.vscrollStart(startClientY); settings.vscrollMove(ev.clientY); return; }
      panning = true;
    }
    if (panning) {
      applyPan(dx, p.y - lastY);
      const dt = Math.max(1, now - lastMoveTime);
      velocity = 0.7 * (dx / dt) + 0.3 * velocity;
    }
  } else if (state.mode === MODE.DEFAULT) {
    if (!panning && dist > MOVE_SLOP) {
      cancelLongPress();
      if (pointers.size === 1 && wantsVScroll(p)) { vscroll = true; settings.vscrollStart(startClientY); settings.vscrollMove(ev.clientY); return; }
      panning = true;
    }
    if (panning) {
      applyPan(dx, p.y - lastY);
      const dt = Math.max(1, now - lastMoveTime);
      velocity = 0.7 * (dx / dt) + 0.3 * velocity;
    }
  } else if (state.mode === MODE.AIM_DRAG) {
    // из баббла перекрестие «подхватывается» только после смещения,
    // чтобы обычный тап не дёргал его перед возвратом в DEFAULT
    if (aimAnchor && (!camePressedFromIdle || dist > MOVE_SLOP)) {
      camePressedFromIdle = false;
      moveAim(aimAnchor.x + (p.x - startX), aimAnchor.y + (p.y - startY));
    }
  }

  lastX = p.x;
  lastY = p.y;
  lastMoveTime = now;
});

function endPointer(ev) {
  if (!pointers.has(ev.pointerId)) return;
  pointers.delete(ev.pointerId);

  if (pinch) {
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 1) {
      const [only] = [...pointers.values()];
      startX = lastX = only.x;
      lastY = only.y;
      startY = only.y;
      startTime = performance.now();
      velocity = 0;
    }
    return;
  }
  if (pointers.size > 0) return;

  if (tradeTouch) { tradeTouch = false; trade.up(); return; }
  if (vscroll) { vscroll = false; panning = false; cancelLongPress(); settings.vscrollEnd(); return; }
  if (dividerDrag) {
    dividerDrag = null;
    chart.pressedDivider = null;
    chart.invalidate();
    return;
  }

  // потянули шкалу — это не тап; просто коснулись её — обычный тап ниже
  if (scaleDrag) {
    const moved = scaleDrag.moved;
    scaleDrag = null;
    if (moved) return;
  }

  cancelLongPress();
  const elapsed = performance.now() - startTime;
  const moved = Math.hypot(lastX - startX, 0) > MOVE_SLOP;

  if (chart.pressedAlertId != null) {
    chart.pressedAlertId = null;
    chart.invalidate();
    return;
  }

  const isTap = !panning && elapsed < TAP_MS && !moved;

  if (isSelecting()) {
    if (panning) settle();
    else if (isTap) {
      // тап по другому объекту переключает на него, мимо — снимает выделение
      const hit = hitAny({ x: startX, y: startY });
      if (hit) selectByTap(hit);
      else deselect();
    }
    panning = false;
    return;
  }

  if (state.mode === MODE.DEFAULT) {
    if (panning) settle();
    else if (isTap) {
      const hit = hitAny({ x: startX, y: startY });
      if (hit) selectByTap(hit);
    }
    panning = false;
    return;
  }

  if (state.mode === MODE.AIM_DRAG) {
    const isTap = camePressedFromIdle && elapsed < TAP_MS && !moved;
    camePressedFromIdle = false;
    if (isTap) toDefault();
    else toAimIdle();
  }
}

chartEl.addEventListener('pointerup', endPointer);
chartEl.addEventListener('pointercancel', endPointer);
chartEl.addEventListener('contextmenu', (e) => e.preventDefault());

/* ── Баббл: открепление и перетаскивание ──────────────────────
   Палец лёг на баббл (на кнопку тоже) и сдвинулся дальше BUBBLE_SLOP —
   это перетаскивание: баббл открепляется от перекрестия (хвостик
   пропадает) и идёт за пальцем, кнопка под пальцем не срабатывает. Без
   сдвига — обычный тап по кнопке. Захват указателя — только с начала
   перетаскивания: взятый сразу, он увёл бы click с кнопки на баббл. */
const BUBBLE_SLOP = 6;
let bubbleDrag = null;
let bubbleSwallow = false;
bubbleEl.addEventListener('pointerdown', (e) => {
  e.stopPropagation();   // график касание не видит: перекрестие стоит
  if (!e.isPrimary || !bubbleEl.classList.contains('is-open')) return;
  bubbleDrag = {
    id: e.pointerId, x0: e.clientX, y0: e.clientY, active: false,
    left: bubbleEl.offsetLeft, top: bubbleEl.offsetTop + (bubbleEl.classList.contains('is-below') ? 8 : 0),
  };
});
window.addEventListener('pointermove', (e) => {
  const d = bubbleDrag;
  if (!d || e.pointerId !== d.id) return;
  const dx = e.clientX - d.x0;
  const dy = e.clientY - d.y0;
  if (!d.active) {
    if (Math.hypot(dx, dy) < BUBBLE_SLOP) return;
    d.active = true;
    try { bubbleEl.setPointerCapture(d.id); } catch { /* синтетические события */ }
    if (!bubbleEl.classList.contains('is-detached')) tick();   // открепился
    bubbleEl.classList.add('is-detached', 'is-dragging');
  }
  bubblePos = clampBubble(d.left + dx, d.top + dy);
  if (!bubblePinned) bubbleMemo = bubblePos;
  positionBubble();
});
const endBubbleDrag = (e) => {
  const d = bubbleDrag;
  if (!d || e.pointerId !== d.id) return;
  bubbleDrag = null;
  if (!d.active) return;
  bubbleEl.classList.remove('is-dragging');
  // click от этого касания не должен нажать кнопку, над которой отпустили
  bubbleSwallow = true;
  setTimeout(() => { bubbleSwallow = false; }, 0);
};
window.addEventListener('pointerup', endBubbleDrag);
window.addEventListener('pointercancel', endBubbleDrag);

/* ── Баббл: действия ──────────────────────────────────────── */
bubbleEl.addEventListener('click', (ev) => {
  if (bubbleSwallow) { bubbleSwallow = false; return; }
  const btn = ev.target.closest('.bubble__btn');
  if (!btn) return;
  if (!chart.aim) return;
  bubbleAction(btn.getAttribute('aria-label'), chart.priceAt(chart.aim.y));
});

/** Действие баббла (любого варианта) по цене: заявка или алерт. */
function bubbleAction(label, price) {
  // Алерт встаёт ровно на горизонтальную линию перекрестия (п. 1 постановки)
  if (label === 'Алерт') {
    const alert = { id: ++alertSeq, price: round2(price), paused: false, term: newTerm() };
    chart.alerts.push(alert);
    selectAlert(alert.id);
    return;
  }
  // ↑ / ↓ — новая заявка в тулбаре выделения, как новый алерт из баббла:
  // тулбар закрытый, полоса заявки на графике видна и тянется (FTD-31941,
  // 3.2); лоты, тип, TP / SL и счёт — в шторке драгом вверх
  if (label === 'Купить' || label === 'Продать') {
    leaveTrade();
    trade.createDraft(label === 'Купить' ? 'buy' : 'sell', price);
    selectTrade('draft');
    return;
  }
  toast(`${label} по ${fmtPrice(price, 2)}${RUB}`);
}



/* ── Chart toolbar: карусель и действия ───────────────────── */
const stepAlert = (dir) => {
  if (state.mode === MODE.TRADE) {
    const o = trade.get();
    if (!o || o.kind === 'position' || o.kind === 'draft' && o.type === 'market') return;
    const p = o.price ?? chart.lastPrice();
    trade.setPrice(o.id, p + dir * ALERT_STEP, { clamp: o.kind === 'tp' || o.kind === 'sl' });
    syncToolbar({ animate: false });
    return;
  }
  const a = selectedAlert();
  if (a) setAlertPrice(a.price + dir * ALERT_STEP);
};

/* Удержание − / +: первый шаг на касании, через REPEAT_DELAY цена начинает
   меняться сама, интервал сокращается с REPEAT_SLOW до REPEAT_FAST за
   REPEAT_RAMP — как у степперов iOS. Палец ушёл с кнопки — стоп. */
const REPEAT_DELAY = 400;   // мс до начала автоповтора
const REPEAT_SLOW = 120;    // мс между шагами в начале
const REPEAT_FAST = 40;     // мс между шагами после разгона
const REPEAT_RAMP = 2000;   // мс разгона
let repeat = null;

function stopRepeat() {
  if (!repeat) return;
  clearTimeout(repeat.timer);
  repeat = null;
}

function startRepeat(dir, pointerId) {
  stopRepeat();
  stepAlert(dir);
  tick();
  const t0 = performance.now();
  const next = () => {
    stepAlert(dir);
    tick();
    const k = Math.min(1, (performance.now() - t0 - REPEAT_DELAY) / REPEAT_RAMP);
    repeat.timer = setTimeout(next, REPEAT_SLOW + (REPEAT_FAST - REPEAT_SLOW) * k);
  };
  repeat = { pointerId, timer: setTimeout(next, REPEAT_DELAY) };
}

toolbarEl.addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('button[data-act="minus"], button[data-act="plus"]');
  if (!btn || (e.button != null && e.button !== 0)) return;
  e.preventDefault();   // без выделения текста и контекстного меню при удержании
  startRepeat(btn.dataset.act === 'plus' ? 1 : -1, e.pointerId);
});
for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
  toolbarEl.addEventListener(type, (e) => {
    if (repeat && (type !== 'pointerleave' || e.target.closest?.('[data-act]'))) stopRepeat();
  }, true);
}
window.addEventListener('blur', stopRepeat);

// пауза алерта / видимость индикатора
function toggleSelected() {
  if (state.mode === MODE.ALERT) {
    const a = selectedAlert();
    if (a) a.paused = !a.paused;
  } else {
    const d = selectedIndicator();
    if (d) d.hidden = !d.hidden;
  }
  syncToolbar();
}

/* Тип линии с тулбара — по кругу: сплошная → длинный пунктир → короткий,
   всем линиям сразу (следующий — от типа первой); иконка кнопки — текущий.
   Каждой линии отдельно тип задаётся в расширенных настройках. */
function cycleLineType() {
  const d = selectedIndicator();
  if (!d) return;
  const styles = lineStyles(d);
  const i = LINE_TYPES.findIndex((t) => t.id === styles[0].type);
  const next = LINE_TYPES[(i + 1) % LINE_TYPES.length].id;
  for (const st of styles) st.type = next;
  tick();
  syncToolbar({ animate: false });
}

// удаление без подтверждения — и для алертов, и для индикаторов
/**
 * Удалить выделенный — и перейти к соседу по карусели (справа, у
 * последнего — слева), на той же высоте шторки; один был — тулбар
 * закрывается. Чтобы было видно, что текущий удалён, а не просто
 * переключились: его подпись в ленте гаснет на месте, сосед подъезжает в
 * центр, содержимое шторки въезжает с его стороны, внизу — снекбар с
 * «Вернуть» (возвращает и выделяет удалённый).
 */
function deleteSelected() {
  const alerts = state.mode === MODE.ALERT;
  const items = slides();
  const at = items.findIndex((x) => x.id === currentId());
  const arr = alerts ? chart.alerts : chart.indicators;
  const i = arr.findIndex((x) => x.id === currentId());
  if (i < 0) return;
  const [obj] = arr.splice(i, 1);
  const wasDraft = alerts && !!obj.draft;
  if (alerts && obj.id === draftId) draftId = null;
  if (alerts && obj.id === autoId) autoId = null;
  const next = items[at + 1] ?? items[at - 1];
  if (!next) deselect();
  else {
    const dir = items[at + 1] ? 1 : -1;
    slideCollapse = { dir };
    if (advSheet.active) {
      // копия содержимого удалённого — под новым, гаснет с уменьшением
      const ghost = advBodyEl.cloneNode(true);
      ghost.removeAttribute('id');
      ghost.classList.remove('is-swap');
      ghost.classList.add('is-leaving');
      ghost.setAttribute('aria-hidden', 'true');
      advBodyEl.before(ghost);
      ghost.scrollTop = advBodyEl.scrollTop;
      ghost.addEventListener('animationend', () => ghost.remove(), { once: true });
      setTimeout(() => ghost.remove(), 600);   // анимация не пришла (фон, reduced motion)
      advBodyEl.style.setProperty('--swap-x', `${dir * 40}px`);
      advBodyEl.classList.remove('is-swap');
      void advBodyEl.offsetWidth;   // перезапуск анимации
      advBodyEl.classList.add('is-swap');
    }
    if (alerts) selectAlert(next.id);
    else selectIndicator(next.id);
    chart.invalidate();
  }
  // черновик нового алерта не создавался — и возвращать нечего
  if (wasDraft) return;
  // как «Индикатор добавлен»: касание тулбара (настройки, сосед) его убирает
  indUI.snackbar(alerts ? 'Алерт удалён' : 'Индикатор удалён', {
    label: 'Вернуть',
    run: () => {
      tick();
      arr.splice(Math.min(i, arr.length), 0, obj);
      if (alerts) selectAlert(obj.id);
      else selectIndicator(obj.id);
      chart.invalidate();
    },
  }, { dismissible: true });
}
advBodyEl.addEventListener('animationend', (e) => { if (e.animationName === 'adv-swap-in') advBodyEl.classList.remove('is-swap'); });

/* Все алерты разом — из меню корзины; вернуть можно кнопкой в снекбаре */
function clearAlerts() {
  const saved = chart.alerts.splice(0);
  deselect();
  indUI.snackbar('Алерты удалены', {
    label: 'Вернуть',
    run: () => { tick(); chart.alerts.push(...saved); chart.invalidate(); },
  });
}

/** «Удалить все» в торговле: заявки, TP / SL, новая заявка; снекбар «Вернуть». */
function clearTrade() {
  const r = trade.clearAll();
  deselect();
  if (!r.text) return;
  indUI.snackbar(r.text, { label: 'Вернуть', run: () => { tick(); r.undo(); } });
}

/* Долгое нажатие на корзину при выделенном алерте или индикаторе — меню
   «Удалить все» над кнопкой (src/indicators-ui.js); тап удаляет только
   выделенный. Время — как у легенды (LONG_PRESS_MS); сдвиг пальца больше 8
   отменяет. */
let delPress = null;
let delMenuShown = false;   // меню открылось — click от этого касания не срабатывает
toolbarEl.addEventListener('pointerdown', (e) => {
  delMenuShown = false;
  const btn = e.target.closest('button[data-act="delete"], button[data-act="toggle"]');
  const alerts = state.mode === MODE.ALERT;
  const trading = state.mode === MODE.TRADE;
  // глаз у выделенного индикатора — «Скрыть все» / «Показать все»
  const hide = btn?.dataset.act === 'toggle';
  if (!btn || (hide ? state.mode !== MODE.INDICATOR : !alerts && !trading && state.mode !== MODE.INDICATOR)
    || (e.button != null && e.button !== 0)) return;
  delPress = {
    x: e.clientX, y: e.clientY,
    timer: setTimeout(() => {
      delPress = null;
      delMenuShown = true;
      tick();
      // в шторке настроек под корзиной круг футера — меню вырастает из него
      // (глаз в футере не живёт — у него плашки нет)
      const plate = !hide && toolbarEl.classList.contains('is-expanded') ? 'var(--bg-base-default)' : 'transparent';
      if (hide) indUI.openHideMenu(btn, plate);
      else indUI.openDeleteMenu(btn, alerts ? clearAlerts : trading ? clearTrade : null, plate);
    }, LONG_PRESS_MS),
  };
});
toolbarEl.addEventListener('pointermove', (e) => {
  if (delPress && Math.hypot(e.clientX - delPress.x, e.clientY - delPress.y) > MOVE_SLOP) {
    clearTimeout(delPress.timer);
    delPress = null;
  }
});
for (const type of ['pointerup', 'pointercancel']) {
  toolbarEl.addEventListener(type, () => {
    if (delPress) { clearTimeout(delPress.timer); delPress = null; }
  });
}

/**
 * Новый алерт — «+» в шторке алерта и колокольчик в шапке, если алертов
 * нет (Figma «Новый алерт», 5582:260245). Встаёт на текущую цену с
 * условием «Цена достигнет» и сроком нового (через минуту, на неделю),
 * шторка — на всю высоту, фокус на цене: поднимается клавиатура. Фокус —
 * в том же жесте (тап), иначе iOS клавиатуру не покажет.
 */
function startNewAlert() {
  // уже на черновике — второй не плодим, только снова клавиатура
  if (draftId != null && selectedAlert()?.draft) { alertForm.focusPrice(); return; }
  // лента едет в конец, к «Новому алерту», от алерта, где нажали «+»;
  // цену задали — новый встаёт на своё место по цене без анимации
  if (state.mode === MODE.ALERT) slideFrom = chart.selectedAlertId;
  // цена — заглушка (текущая): поле пустое
  const alert = { id: ++alertSeq, price: round2(chart.lastPrice()), paused: false, cond: 'get', term: newTerm(), draft: true };
  chart.alerts.push(alert);
  draftId = alert.id;
  selectAlert(alert.id);
  syncCondition(alert);
  if (advSheet.state !== 'max') advSheet.open('max', { fromBelow: !advSheet.active });
  renderAdv();
  alertForm.focusPrice();
  chart.invalidate();
}

// колокольчик в шапке (bell.24) — шторка алертов: на алерте, ближайшем к
// текущей цене, в mid; алертов нет — сразу новый
$('#headerBell').addEventListener('click', () => {
  if (!chart.alerts.length) { startNewAlert(); return; }
  const last = chart.lastPrice();
  const near = chart.alerts.reduce((a, b) => (Math.abs(b.price - last) < Math.abs(a.price - last) ? b : a));
  tick();
  selectAlert(near.id);
  if (advSheet.enabled() && advSheet.state === 'closed') advSheet.open('mid', { fromBelow: true });
});

// кнопки обоих вариантов размечены data-act — обработчик один
toolbarEl.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  switch (btn.dataset.act) {
    case 'new-alert': tick(); startNewAlert(); break;
    // − / + с касания обслуживает автоповтор ниже; сюда доходит только
    // клавиатура (click без касания, detail 0)
    case 'minus': if (e.detail === 0) stepAlert(-1); break;
    case 'plus': if (e.detail === 0) stepAlert(1); break;
    case 'toggle': if (!delMenuShown) toggleSelected(); break;
    case 'signals': toggleSignals(); break;
    case 'delete':
      if (state.mode === MODE.TRADE) deleteTrade();
      else if (!delMenuShown) deleteSelected();
      break;
    case 'revert': tick(); trade.revert(trade.selected); syncToolbar({ animate: false }); break;
    // у позиции: новый TP / SL на ROI 1 % — сразу выделен, тянется, ✓ ставит
    case 'pos-tp': case 'pos-sl': tick(); selectTrade(trade.addLevel(btn.dataset.act === 'pos-tp' ? 'tp' : 'sl')); break;
    case 'trade-ok': confirmTrade(); break;
    case 'color':
      // Б — шторка стилей индикатора целиком; А — прежняя палитра (deprecated)
      if (toolbarEl.dataset.variant === 'b') {
        const d = selectedIndicator();
        // без линий (фракталы, паттерны, профиль объёма) — те же стили, что
        // в основной шторке: значки и заливки, без типа линии
        // с нулевой линией (отдельная панель) — только основная: уровень
        // остаётся своего цвета
        const lvl = d && lineStyles(d).some((_, k) => isLevelLine(d, k));
        const target = d && (SETTINGS[d.cat]?.noLines ? marksTarget(d)
          : lvl ? styleTarget(d, [0], SETTINGS[d.cat]?.lineLabels?.[0] ?? 'Линия') : styleTarget(d, null, 'Линия'));
        if (d) styleSheet.isOpen() ? styleSheet.close() : styleSheet.open(target);
      } else (paletteOpen() ? closePalette() : openPalette());
      break;
    case 'cond': openPriceSelect(); break;
    case 'linetype': cycleLineType(); break;
    // А: шторку настроек открывает кнопка, а не свайп (у тулбара А нет grabber)
    case 'settings':
      if (isSelecting() && advSheet.state === 'closed') advSheet.open('mid');
      break;
    // Action bar расширенных настроек
    // сброс к умолчаниям: параметры, тип цены, толщина, цвет и тип линий,
    // прозрачность, сигналы; цвет индикатора остаётся. Когда сбрасывать
    // нечего, кнопка неактивна (renderAdv)
    case 'reset': {
      const d = selectedIndicator();
      if (!d) break;
      indUI.resetIndicator(d);
      tick();
      syncToolbar({ animate: false });
      carousel.layout({ remeasure: true });
      indUI.snackbar('Настройки сброшены');
      break;
    }
    case 'copy': {
      const d = selectedIndicator();
      if (d) { tick(); selectIndicator(indUI.duplicate(d).id); indUI.snackbar('Индикатор продублирован'); }
      break;
    }
    case 'fav': {
      const d = selectedIndicator();
      if (d) { indUI.toggleFav(d.cat); tick(); renderAdv(); }
      break;
    }
    default:
  }
});

$('#alertDone').addEventListener('click', () => alertPriceEl.blur());

/* ── Условие цены алерта (вариант Б, Figma Price select) ───── */
/* По умолчанию — «Цена достигнет». Широкие пункты (60) — те, чья подпись
   в две строки шире 50 (в макете Frame 60 у первых двух). */
const CONDITIONS = [
  { id: 'get', label: 'Цена достигнет', wide: true },
  { id: 'cross', label: 'Цена пересечёт', wide: true },
  { id: 'cross-down', label: 'Пересечёт вниз' },
  { id: 'cross-up', label: 'Пересечёт вверх' },
  { id: 'drop', label: 'Упадёт до' },
  { id: 'grow', label: 'Вырастет до' },
];
const priceSelectEl = $('#priceSelect');
const condBtnEl = $('#condBtn');

for (const c of CONDITIONS) {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = `pricesel__item${c.wide ? ' is-wide' : ''}`;
  item.dataset.cond = c.id;
  item.setAttribute('role', 'option');
  item.innerHTML = `<span class="pricesel__icon"><span>${PRICE_ICONS[c.id]}</span></span>`
    + `<span class="pricesel__label">${c.label}</span>`;
  priceSelectEl.appendChild(item);
}

function syncCondition(a) {
  const cond = a.cond || 'get';
  condBtnEl.innerHTML = PRICE_ICONS[cond];
  condBtnEl.setAttribute('aria-label', CONDITIONS.find((c) => c.id === cond).label);
  for (const it of priceSelectEl.children) it.setAttribute('aria-selected', String(it.dataset.cond === cond));
}

/* Расширенные настройки алерта (src/alert-form.js) — в той же шторке, что
   у индикатора: условие цены, цена с режимами =, ±, %, комментарий */
/* ── Торговля в тулбаре выделения (режим TRADE) ───────────── */
/* Быстрая панель: слева снять (уровень, ордер, новую заявку), по центру − /
   «Вернуть» / +, справа — подтвердить правку (✓) или у новой заявки
   выставить (↑ / ↓ цвета стороны). В шторке — форма src/trade-form.js и в
   футере широкая кнопка с тем же действием. Правки TP / SL и ордеров —
   черновые, пока их не подтвердили. */
const tradeForm = initTradeForm({
  bodyEl: advBodyEl,
  menuHost: toolbarEl,
  trade,
  lastPrice: () => chart.lastPrice(),
  pricePerPt: () => chart.priceAt(0) - chart.priceAt(1),
  onModel: () => syncToolbar({ animate: false }),
  // карусель счетов в шторке: тот же счёт выбирается и в fullscreen
  // (src/accounts.js) — оттуда вернётся в switchAccount
  onAccount(i) { accounts.select(ACCS[i].id); switchAccount(i); },
  onScrub: (on) => onScrub(on),
  onEdit: (on, f) => onFieldEdit(on, f),
});
// линию тянут на графике — карусель, панель и форма за ней
trade.onChange = () => syncToolbar({ animate: false });
// биржа ответила на заявку: статус сменился — обновить выделенную;
// отклонила — заявка пропала с графика, снекбар с причиной
trade.onEvent = (e) => {
  if (e.kind === 'reject') {
    if (state.mode === MODE.TRADE && !trade.get()) deselect();
    indUI.snackbar(e.text, null, { danger: true });
    return;
  }
  if (state.mode === MODE.TRADE) syncToolbar({ animate: false });
};

/** Можно ли применить: что-то поменяли и уровни со своей стороны от цены. */
function tradeReady(o) {
  // у позиции и её уровней — ещё и сумма лотов по TP и по SL не больше позиции
  const lotsOk = trade.lotsOk('tp') && trade.lotsOk('sl');
  if (o.kind === 'position') {
    return o.dirty && lotsOk && o.levels.every((l) => trade.validLevel(POS_ID, l.kind, l.price))
      && ['tp', 'sl'].every((k) => trade.validLevel(POS_ID, k, o[k].price));
  }
  // заявки — ещё и проверки счёта (деньги, шорт); в отправке — ждём биржу
  if (o.kind === 'draft') {
    return o.lots >= 1 && !o.check && ['tp', 'sl'].every((k) => trade.validLevel('draft', k, o[k]));
  }
  if (!o.dirty) return false;
  if (o.kind === 'order') return o.lots >= 1 && !o.check && o.status !== 'sending';
  return lotsOk && trade.validLevel(o.id, o.kind, o.price) && trade.validLevel(o.id, o.pair.kind, o.pair.price) && o.lots >= 1;
}

function syncTradeBar(o) {
  const draft = o.kind === 'draft';
  // позиция: вместо − / + — «+TP» и «+SL», снять нечего
  const pos = o.kind === 'position';
  const brand = () => pos && !posTone;   // у позиции без вида — жёлтая
  toolbarEl.classList.toggle('is-pos', pos);
  // у позиции корзина — только когда активна линия её TP / SL: снимает её
  toolbarEl.classList.toggle('is-lv', pos && !!trade.activeLevel);
  const ready = tradeReady(o);
  const buy = o.side === 'buy';
  for (const b of toolbarEl.querySelectorAll('[data-act="revert"]')) {
    b.hidden = draft || pos;
    b.disabled = !o.dirty;
  }
  for (const b of toolbarEl.querySelectorAll('.tbb [data-act="minus"], .tbb [data-act="plus"]')) {
    b.disabled = draft && o.type === 'market';
  }
  // цвет кнопки — сторона: у заявки — её, у TP зелёный, у SL красный.
  // У позиции — по тому, что правят: только TP — зелёная, только SL —
  // красная, оба — по активной линии; ничего не выбрано — жёлтая
  let green = o.kind === 'tp' || (o.kind !== 'sl' && buy);
  let posTone = null;
  if (o.kind === 'position') {
    const ks = trade.posDirtyKinds();
    posTone = ks.size === 1 ? [...ks][0] : ['tp', 'sl'].includes(trade.activeKind) ? trade.activeKind : null;
    green = posTone === 'tp';
  }
  const ok = toolbarEl.querySelector('.tbb [data-act="trade-ok"]');
  ok.innerHTML = ICONS[draft ? (buy ? 'arrow-up' : 'arrow-down') : 'check'];
  ok.classList.toggle('is-buy', !brand() && green);
  ok.classList.toggle('is-sell', !brand() && !green);
  ok.disabled = !ready;
  ok.setAttribute('aria-label', draft ? (buy ? 'Купить' : 'Продать') : 'Подтвердить');
  const wide = toolbarEl.querySelector('.advfoot [data-act="trade-ok"]');
  // как кнопка отправки в FinamTrade: «Купить» / «Продать» и объём
  wide.textContent = draft ? `${buy ? 'Купить' : 'Продать'} ${o.lots} лот` : 'Подтвердить';
  // широкая кнопка в шторке: «Подтвердить» — брендовая жёлтая (не зелёная
  // и не красная во всю ширину); цвет стороны — только у «Заявка на …»
  wide.classList.toggle('is-buy', draft && buy);
  wide.classList.toggle('is-sell', draft && !buy);
  wide.disabled = !ready;
}

/* Лонг-тап по ↑ / ↓ новой заявки — смена стороны (FTD-31941 v.4,
   «лонг тап — смена директории»): кнопка, полоса и шторка перекрашиваются,
   отпускание после смены не выставляет заявку. */
{
  let lpTimer = 0; let lpDone = false;
  const okBtn = toolbarEl.querySelector('.tbb [data-act="trade-ok"]');
  okBtn.addEventListener('pointerdown', () => {
    lpDone = false;
    clearTimeout(lpTimer);
    const o = trade.get();
    if (!o || o.kind !== 'draft') return;
    lpTimer = setTimeout(() => {
      lpDone = true;
      const d = trade.get();
      if (!d || d.kind !== 'draft') return;
      tick();
      trade.setDraft({ side: d.side === 'buy' ? 'sell' : 'buy', tp: null, sl: null });
      syncToolbar({ animate: false });
      okBtn.classList.add('is-flip');
      setTimeout(() => okBtn.classList.remove('is-flip'), 260);
    }, 450);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) okBtn.addEventListener(ev, () => clearTimeout(lpTimer));
  okBtn.addEventListener('click', (e) => { if (lpDone) { lpDone = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  okBtn.addEventListener('contextmenu', (e) => e.preventDefault());
}

/** ✓ — применить правку; ↑ / ↓ у новой заявки — выставить её. */
function confirmTrade() {
  const o = trade.get();
  if (!o || !tradeReady(o)) return;
  tick();
  if (o.kind === 'draft') {
    const r = trade.place();
    toast(r.text);
    deselect();
    return;
  }
  toast(trade.commit(o.id));
  if (!trade.get()) { deselect(); return; }
  advSheet.snapTo('closed');
  syncToolbar({ animate: false });
}

/** Снять выделенный: TP / SL, ордер; новая заявка — просто пропадает.
 *  Как у алертов: сосед подъезжает, снекбар с «Вернуть». */
function deleteTrade() {
  const items = slides();
  const id = trade.selected;
  const at = items.findIndex((x) => x.id === id);
  const r = trade.remove(id);
  // TP / SL позиции снят — позиция остаётся выделенной
  if (r.keep) {
    syncToolbar({ animate: false });
    if (r.text) indUI.snackbar(r.text, { label: 'Вернуть', run: () => { tick(); const back = r.undo(); if (back) selectTrade(back); } });
    return;
  }
  const next = items[at + 1] ?? items[at - 1];
  if (!next) deselect();
  else {
    slideCollapse = { dir: items[at + 1] ? 1 : -1 };
    selectTrade(next.id);
  }
  if (!r.text) return;
  indUI.snackbar(r.text, {
    label: 'Вернуть',
    run: () => { tick(); const back = r.undo(); if (back) selectTrade(back); },
  });
}

const alertForm = initAlertForm({
  bodyEl: advBodyEl,
  popHost: screenEl,   // поповеры даты и времени — поверх шторки
  menuHost: toolbarEl,   // меню «Оповестить» — как меню селекторов индикатора
  variant: () => toolbarEl.dataset.variant,
  conditions: CONDITIONS.map((c) => ({ ...c, icon: PRICE_ICONS[c.id] })),
  lastPrice: () => chart.lastPrice(),
  // руб на pt по высоте области цен — масштаб для протяжки цены алерта
  pricePerPt: () => chart.priceAt(0) - chart.priceAt(1),
  onPrice(price) {
    touchAuto(selectedAlert());   // цену задали сами — алерт подтверждён
    // сдвинули степпером, протяжкой или ввели другое число — алерт создан
    const created = draftId != null;
    if (created) commitDraft();
    setAlertPrice(price, { fromForm: true });
    // поле больше не пустое (is-draft снимает sync формы), в карусели — цена
    if (created) { renderAdv(); renderSlides(); }
  },
  onCond(id) {
    const a = selectedAlert();
    if (!a) return;
    touchAuto(a);
    a.cond = id;
    syncCondition(a);
    renderAdv();
    chart.invalidate();
  },
  onComment() { const a = selectedAlert(); if (a) { touchAuto(a); syncAlertTag(a); } },
  onScrub: (on) => onScrub(on),
  onEdit(on, s) {
    onFieldEdit(on, s);
    // Поле потеряло фокус (тап мимо, другая кнопка, свайп шторки) — пустым
    // не остаётся: черновик встаёт на текущую цену и становится алертом
    // (в % и ± это 0,00). Набранное число сюда уже пришло через onPrice.
    if (on || draftId == null || !selectedAlert()?.draft) return;
    autoId = draftId;   // цена подставилась сама — до подтверждения
    commitDraft();
    setAlertPrice(round2(chart.lastPrice()), { fromForm: true });
    renderAdv();
    renderSlides();
    chart.invalidate();
  },

});

/* Комментарий алерта — тегом над тулбаром (Figma «Alert - Message»,
   Frame 2608545): по центру, в 8 над верхним краем тулбара или шторки.
   Карусель его не двигает: прошёл через центр другой алерт — текст сразу
   его, нет комментария — тега нет. */
const alertTagEl = $('#alertTag');
function syncAlertTag(a) {
  const text = (a?.comment ?? '').trim();
  alertTagEl.textContent = text;
  alertTagEl.hidden = !text;
}

function openPriceSelect() {
  if (state.mode !== MODE.ALERT) return;
  toolbarEl.classList.add('is-pricesel');
}

const PRICESEL_HOLD = 50;     // мс — после отпускания пальца отметка ещё видна
const PRICESEL_OUT = 100;     // мс — список гаснет (pricesel-out в styles.css)
const PRICESEL_BACK = 110;    // мс — карусель и панель проявляются (tb-fade-in)
let priceselTimer = 0;

function closePriceSelect() {
  clearTimeout(priceselTimer);
  toolbarEl.classList.remove('is-pricesel', 'is-pricesel-closing');
}

/** Отметить условие — на касании, чтобы анимация выбора шла уже под пальцем. */
function pickCondition(it) {
  const a = selectedAlert();
  if (!it || !a || toolbarEl.classList.contains('is-pricesel-closing')) return false;
  if (a.cond !== it.dataset.cond) tick();
  a.cond = it.dataset.cond;
  syncCondition(a);
  return true;
}

/** Закрыть список после отпускания: пауза, затем список гаснет. */
function finishPriceSelect() {
  clearTimeout(priceselTimer);
  priceselTimer = setTimeout(() => {
    toolbarEl.classList.add('is-pricesel-closing');
    priceselTimer = setTimeout(() => {
      closePriceSelect();
      toolbarEl.classList.add('is-pricesel-back');
      priceselTimer = setTimeout(() => toolbarEl.classList.remove('is-pricesel-back'), PRICESEL_BACK);
      syncToolbar();
    }, PRICESEL_OUT);
  }, PRICESEL_HOLD);
}

let priceselDown = null;      // пункт, на котором палец опустился
priceSelectEl.addEventListener('pointerdown', (e) => {
  const it = e.target.closest('.pricesel__item');
  priceselDown = pickCondition(it) ? it : null;
});
priceSelectEl.addEventListener('pointerup', () => {
  if (!priceselDown) return;
  priceselDown = null;
  finishPriceSelect();
});
priceSelectEl.addEventListener('pointercancel', () => {
  // жест забрала система — выбор уже отмечен, просто закрываем
  if (priceselDown) { priceselDown = null; finishPriceSelect(); }
});
// клавиатура: click без касания (detail 0) — выбор и закрытие сразу
priceSelectEl.addEventListener('click', (e) => {
  if (e.detail !== 0) return;
  if (pickCondition(e.target.closest('.pricesel__item'))) finishPriceSelect();
});

/* ── OHLC над графиком (вариант Б, Figma 1608:84096) ───────── */
const chartPanelEl = $('#chartPanel');
// те же поля — в шапке fullscreen (Chart.FullScreen.Tracking, 6128:245339)
const ohlcEls = {};
for (const n of document.querySelectorAll('.ohlcbar [data-k]')) (ohlcEls[n.dataset.k] ??= []).push(n);
const setOhlc = (k, text) => { for (const n of ohlcEls[k]) n.textContent = text; };
const WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const MONTHS = ['янв.', 'февр.', 'марта', 'апр.', 'мая', 'июня', 'июля', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'];

/** «Чт, 22 окт. 17:00»; на дневных и старше вместо времени — год. */
function fmtOhlcDate(sec, tf) {
  const d = new Date(sec * 1000);
  const head = `${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  if (TIMEFRAMES[tf].stepSec >= 86400) return `${head} ${d.getUTCFullYear()}`;
  return `${head} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/* Одна легенда над графиком — индикаторов (на канве). OHLC свечи — только
   в перекрестии, полосой вместо панели инструментов (как на
   finam-chart.expo.app); постоянную строку OHLC над графиком убрали. */
chart.legendOffset = 0;
function syncOhlcBar() {
  const aim = !!chart.aim;
  const on = aim && document.documentElement.dataset.variant === 'b';
  chartPanelEl.classList.toggle('is-tracking', on);
  // fullscreen: котировку в шапке сменяет OHLC в обоих вариантах
  const fsOn = aim && fullscreen;
  if (fsHeadEl.classList.contains('is-tracking') !== fsOn) {
    fsHeadEl.classList.toggle('is-tracking', fsOn);
    syncLegendTop();
  }
  if (!on && !fsOn) return;
  const s = chart.series;
  if (!s || !s.length) return;
  // в пустой зоне за последней свечой цены — последние, дата — под линией
  const i = chart.aimBar;
  const abs = s.c[i] - s.o[i];
  const pct = (abs / s.o[i]) * 100;
  // знак и цвет — по тому, что видно: изменение, округлённое до 0,00, —
  // нулевое, без знака и серым (text/base/secondary)
  const dir = Math.sign(Math.round(abs * 100));
  const sign = dir > 0 ? '+' : dir < 0 ? '−' : '';
  setOhlc('o', fmtPrice(s.o[i], 2));
  setOhlc('c', fmtPrice(s.c[i], 2));
  setOhlc('h', fmtPrice(s.h[i], 2));
  setOhlc('l', fmtPrice(s.l[i], 2));
  setOhlc('abs', sign + fmtPrice(Math.abs(abs), 2));
  setOhlc('pct', `${sign}${fmtPrice(Math.abs(pct), 2)}%`);
  for (const n of [...ohlcEls.abs, ...ohlcEls.pct]) {
    n.classList.toggle('is-up', dir > 0);
    n.classList.toggle('is-down', dir < 0);
    n.classList.toggle('is-flat', dir === 0);
  }
  setOhlc('v', fmtVolume(s.v[i]).replace('K', 'k'));   // в макете «662k»
  setOhlc('date', fmtOhlcDate(timeAt(s, chart.aimIndex), s.tf));
}

/* ── Fullscreen (Figma секция FullScreen, 4775:112155) ─────────
   Кнопка «Во весь экран» в панели над графиком (А и Б) — график от
   статус-бара до нижнего тулбара, поверх — шапка с тикером, счётом и
   котировкой (styles.css, .is-fullscreen). Выход — ✕ в шапке или Escape. */
const fsHeadEl = $('#fsHead');
let fullscreen = false;
// нижний тулбар: страницы «график» и «торговля» свайпом
const fsBar = initFsBar($('#fsBar'), { onPage: () => tick() });
// смена счёта: бейдж в шапке и плашка на странице «торговля» (src/accounts.js)
const accounts = initAccounts({
  root: screenEl,
  notice: toast,
  onChange: (a, icon) => {
    $('.fsbadge.is-account [data-account-name]').textContent = a.name;
    $('.fsbadge.is-account .fsbadge__icon').innerHTML = ICONS[icon];
    $('.fsacct__icon').innerHTML = ICONS[icon];
    fsBar.setAccountName(a.name);
    // счёт один на весь экран: позиция, заявки и TP / SL на графике — его
    const i = accIndex(a.id);
    if (i >= 0) switchAccount(i);
  },
});
/** Сменить счёт торговли: позиция на графике и карусель счетов в шторке. */
function switchAccount(i) {
  if (i === trade.account) return;
  trade.setAccount(i);
  const P = trade.position;
  toast(`${P.side === 'long' ? 'Лонг' : 'Шорт'} ${P.lots} лот · ${trade.accountName()}`);
  if (state.mode === MODE.TRADE) syncToolbar({ animate: false });
  chart.invalidate();
}
for (const b of document.querySelectorAll('[data-account-btn]')) b.addEventListener('click', () => accounts.open());
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !accounts.isOpen()) return;
  e.preventDefault();   // fullscreen по этому Escape не закрываем
  accounts.close();
});
// настройки графика: шестерёнка в панели над графиком (Б), «Настройки» в
// тулбаре (А) и шестерёнка нижнего тулбара fullscreen (src/chart-settings.js)
const chartSettings = initChartSettings({
  root: screenEl,
  chart,
  styleSheet,
  onType: () => renderType(),
  onPin: (on) => setBubblePinned(on),
  // верх клавиатуры: своя цифровая на компьютере, системная на телефоне
  kbTop() {
    if (keypad.isOpen()) return screenEl.getBoundingClientRect().bottom - KEYPAD_H;
    const vb = window.visualViewport;
    return touchKeyboard && vb ? vb.offsetTop + vb.height : null;
  },
});
for (const b of document.querySelectorAll('[data-settings-btn]')) b.addEventListener('click', () => { tick(); chartSettings.open(); });
// ушли с экрана графика на другую вкладку инструмента — место баббла,
// откреплённого настройкой, забываем (вкладки в прототипе — заглушки)
for (const t of document.querySelectorAll('.tab')) {
  t.addEventListener('click', () => { if (!t.classList.contains('is-active')) bubbleMemo = null; });
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !chartSettings.isOpen()) return;
  e.preventDefault();
  // поверх настроек может быть шторка стилей — сначала она
  if (styleSheet.isOpen()) styleSheet.close();
  else chartSettings.close();
});
// Легенда — под Chart head: Ticker 32 + Price 28 (Body 14, py 4); в
// перекрестии Ticker 32 + OHLC 48 (py 4)
const FS_LEGEND_TOP = 74;   // + ряд точек страниц 14
const FS_LEGEND_TOP_TRACKING = 94;

/** Где начинается легенда на канве (src/chart.js, drawIndicatorLegend). */
function syncLegendTop() {
  // в горизонтальном ряда точек страниц нет — шапка на 14 выше
  chart.legendTop = !fullscreen ? 0 : (fsHeadEl.classList.contains('is-tracking') ? FS_LEGEND_TOP_TRACKING : FS_LEGEND_TOP) - (landscape ? 14 : 0);
  chart.invalidate();
}

function setFullscreen(on) {
  if (fullscreen === on) return;
  fullscreen = on;
  screenEl.classList.toggle('is-fullscreen', on);
  chart.full = on;
  syncOhlcBar();
  syncLegendTop();
  if (on) fsEnter(); else fsLeave();
  // размер графика меняется — ResizeObserver ниже пересчитает канву и
  // перекрестие; до него кадр с прежним размером не рисуем
  chart.resize();
}

for (const b of document.querySelectorAll('[data-fs-btn]')) {
  b.addEventListener('click', () => { tick(); setFullscreen(true); });
}
$('#fsClose').addEventListener('click', () => { tick(); setFullscreen(false); });
// шапка и ✕ лежат внутри графика: касание по ним — не жест графика
for (const el of [fsHeadEl, $('#fsClose')]) el.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.stopPropagation(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !fullscreen || landscape || e.defaultPrevented) return;
  if (document.querySelector('.sheet.is-open') || state.mode !== MODE.DEFAULT) return;
  setFullscreen(false);
});

/* ── Горизонтальный режим (Figma FullScreen.Landscape, 6133:403910) ──────
   Телефон повернули — тот же fullscreen, но перестроенный: график от края до
   края (под Dynamic Island тоже), шапка без заливки и Fade 64 от верха,
   тулбар — колонкой справа, настройки — панелью 400 справа, шторки — справа
   шириной 400 (styles.css, .is-landscape). ✕ нет: выход — повернуть обратно,
   и экран вернётся в тот режим, в котором был до поворота.
   Высота до 500 — это телефон: на компьютере окно тоже шире, чем выше, но
   экран там остаётся портретным макетом. */
const landMQ = window.matchMedia('(orientation: landscape) and (max-height: 500px)');
/* На компьютере повернуть телефон нельзя — корпус поворачивает кнопка
   «Повернуть» рядом с ним (index.html, #rotateBtn): html.is-rotated.
   Выбор помнится до следующего раза, «Новая сессия» его не сбрасывает. */
const ROTATE_KEY = 'finam-chart:rotated';
let rotated = false;
try { rotated = localStorage.getItem(ROTATE_KEY) === '1'; } catch { /* нет хранилища */ }
const isLandscape = () => landMQ.matches || rotated;
let landscape = false;
let landFlip = false;
let fullBeforeLand = false;
/* Какой стороной повернули. safe-area в горизонтали iOS отдаёт одинаковой
   слева и справа, сторону выреза по ней не узнать — берём ориентацию:
   window.orientation 90 (landscape-primary) — верх телефона слева, вырез
   слева, как в макете; −90 (landscape-secondary) — вырез справа. */
function landFlipped() {
  if (rotated) return false;
  if (typeof window.orientation === 'number') return window.orientation === -90;
  return screen.orientation?.type === 'landscape-secondary';
}
function applyLandscape() {
  const on = isLandscape();
  // на Android отступы со всех сторон 16 — сторона поворота не важна
  const flip = on && !screenEl.classList.contains('is-android') && landFlipped();
  if (on === landscape && flip === landFlip) return;
  if (on !== landscape) {
    landscape = on;
    // настройки и тулбар меняют форму — открытую шторку настроек закрываем
    advSheet.reset();
    closePalette();
    if (on) {
      fullBeforeLand = fullscreen;
      setFullscreen(true);
    }
    screenEl.classList.toggle('is-landscape', on);
    chart.land = on;
    advSheet.landscape = on;
    syncLegendTop();
    if (on) setFsPage(1, { instant: true });
    closeFsMenu();
    // колесо периодов — активный по центру
    requestAnimationFrame(revealFsRange);
    fsBar.setLandscape(on);
    indUI.placeFoot();
    if (!on && !fullBeforeLand) setFullscreen(false);
  }
  // вырез справа: отступы 56 / 20 меняются местами (styles.css, .is-land-flip)
  landFlip = flip;
  screenEl.classList.toggle('is-land-flip', flip);
  chart.landFlip = flip;
  chart.resize();
}
landMQ.addEventListener('change', applyLandscape);
// поворот на 180° из одной горизонтали в другую медиазапрос не меняет
addEventListener('orientationchange', applyLandscape);
screen.orientation?.addEventListener?.('change', applyLandscape);
// первый вызов — после того, как модуль дочитан: палитра объявлена ниже
queueMicrotask(applyLandscape);
const rotateBtn = $('#rotateBtn');
function rotateDevice(on) {
  rotated = on;
  try { localStorage.setItem(ROTATE_KEY, on ? '1' : '0'); } catch { /* нет хранилища */ }
  document.documentElement.classList.toggle('is-rotated', on);
  rotateBtn.setAttribute('aria-pressed', String(on));
  rotateBtn.querySelector('.sessbtn__label').textContent = on ? 'Вертикально' : 'Повернуть';
  applyLandscape();
}
rotateBtn.addEventListener('click', () => { tick(); rotateDevice(!rotated); });
// запомненный поворот: корпус и подпись сразу, режим — первым applyLandscape
if (rotated) {
  document.documentElement.classList.add('is-rotated');
  rotateBtn.setAttribute('aria-pressed', 'true');
  rotateBtn.querySelector('.sessbtn__label').textContent = 'Вертикально';
}

/* ── Шторка стилей линии, вариант Б (src/style-sheet.js; создаётся в начале
   файла — closePalette зовут и при запуске) ───── */

/**
 * Что правит шторка стилей: line — линия из расширенных настроек, null —
 * индикатор целиком (из тулбара: цвет и наборы — всем линиям, толщина и
 * тип — всем, прозрачность — общая).
 */
/** Цель шторки стилей для заливки или значков k (облако Ишимоку,
    фракталы): цвет и прозрачность; у значков ещё толщина — размер значка
    (как «Толщина» 1–5 у фракталов в приложении Финама). Типа линии нет. */
function fillTarget(d, k, title) {
  const st = () => fillStyles(d)[k];
  const changed = () => {
    chart.invalidate();
    syncToolbar({ animate: false });
  };
  // пара (столбцы MACD Histogram): наверху одна ячейка — рост / падение по
  // умолчанию; цвет из сетки красит оба знака
  const pair = st().color2 != null;
  if (pair) {
    const def = defaultFillStyle(d, k);
    return {
      title,
      fill: true,
      sets: [[def.color, def.color2]],
      spread: (set) => set,
      read: () => ({
        color: st().color.toUpperCase() === st().color2.toUpperCase() ? st().color : null,
        colors: [st().color, st().color2],
        opacity: st().opacity,
      }),
      setColor(c) { st().color = c; st().color2 = c; changed(); },
      setSet([a, b]) { st().color = a; st().color2 = b; changed(); },
      setOpacity(v) { st().opacity = v; changed(); },
    };
  }
  return {
    title,
    fill: true,
    width: st().width != null,
    read: () => ({ color: st().color, colors: [st().color], opacity: st().opacity, width: st().width }),
    setColor(c) { st().color = c; changed(); },
    setOpacity(v) { st().opacity = v; changed(); },
    setWidth(w) { st().width = w; changed(); },
  };
}

/** Быстрая шторка стилей индикатора без линий: все значки и заливки
    сразу — цвет (у нескольких — наборы), общая прозрачность индикатора и,
    если у значков есть размер, толщина. Типа линии нет. */
function marksTarget(d) {
  const set = SETTINGS[d.cat];
  const fills = () => fillStyles(d);
  const changed = () => {
    chart.invalidate();
    syncToolbar({ animate: false });
  };
  return {
    title: set.styleTitle ?? 'Стиль',
    fill: true,
    width: fills()[0]?.width != null,
    sets: fills().length > 1,
    read() {
      const fs = fills();
      return {
        color: chart.indicatorTextColor(d) == null ? null : d.color,
        colors: fs.map((x) => x.color),
        opacity: d.opacity ?? 1,
        width: fs[0]?.width,
      };
    },
    setColor(c) { chart.setIndicatorColor(d, c); changed(); },
    setSet(colors) {
      const cs = spreadSet(colors, fills().length);
      fills().forEach((st, i) => { st.color = cs[i]; });
      d.color = cs[0];
      changed();
    },
    setOpacity(v) { d.opacity = v; changed(); },
    setWidth(w) { for (const st of fills()) st.width = w; changed(); },
  };
}

/** line — номер линии, массив номеров (группа стилей: «Границы» — обе
    границы) или null — весь индикатор. */
function styleTarget(d, line, title) {
  const all = line == null;
  const idx = all ? null : [line].flat();
  const lines = () => lineStyles(d);
  const each = (fn) => (all ? lines() : idx.map((k) => lines()[k])).forEach(fn);
  const changed = () => {
    chart.invalidate();
    syncToolbar({ animate: false });
  };
  // уровень (нулевая линия, границы, середина): наверху — ячейка с его
  // цветом по умолчанию, серого border/base/strong в сетке палитры нет
  // (5987:120585); «Границы» — обе линии одной строкой
  const lvl = !all && idx.length > 0 && idx.every((k) => isLevelLine(d, k));
  return {
    title,
    noType: !!SETTINGS[d.cat]?.noType,   // точки SAR: типа линии нет
    sets: lvl ? [[defaultLineStyle(d, idx[0]).color]] : all && lines().length > 1,
    read() {
      const sts = lines();
      const st = all ? sts[0] : sts[idx[0]];
      return {
        color: all ? (chart.indicatorTextColor(d) == null ? null : d.color) : st.color,
        colors: all ? sts.map((x) => x.color) : [st.color],
        opacity: all ? (d.opacity ?? 1) : st.opacity,
        width: st.width,
        type: st.type,
      };
    },
    setColor(c) {
      if (all) chart.setIndicatorColor(d, c);
      else {
        each((st) => { st.color = c; });
        if (idx.includes(0)) d.color = c;   // основная линия — цвет индикатора
      }
      changed();
    },
    // набор раздаётся по ролям линий (у каналов границы одним цветом) и
    // становится пресетом индикатора — его умолчанием, как цвет у одноцветных
    spread: (set) => (lvl ? set : spreadForIndicator(d, set, lines().length)),
    setSet(set) {
      if (lvl) { each((st) => { st.color = set[0]; }); changed(); return; }
      const cs = spreadForIndicator(d, set, lines().length);
      applyLineColors(d, cs);   // прозрачность — по правилу, ручная остаётся
      d.color = cs[0];
      if (SETTINGS[d.cat]?.colors) d.palette = set;
      changed();
    },
    setOpacity(v) {
      if (all) d.opacity = v;
      else each((st) => { st.opacity = v; });
      changed();
    },
    setWidth(w) { each((st) => { st.width = w; }); changed(); },
    setType(t) { each((st) => { st.type = t; }); changed(); },
  };
}

/* ── Палитра индикатора (Figma Chart.Palette, 1080:8773) ───── */
/* DEPRECATED — только вариант А (всплывающая из тулбара и поверх шторки
   настроек). В варианте Б стили линии правит шторка стилей выше. */
/* Цвета — из макета, по рядам. null — ячейка «без цвета», пока неактивна.
   А — Proto 1 (1080:8773), Б — Proto 2 (1608:84959). */
const PALETTES = {
  a: [
    null, '#000000', '#3B3B3B', '#666666', '#949494', '#BFBFBF', '#EBEBEB',
    '#BA291A', '#905C1E', '#947B26', '#4B9943', '#1B8DE7', '#0946AE', '#900CAD',
    '#EA4D3D', '#F09937', '#F6CD46', '#76D572', '#51B1ED', '#3779F6', '#BB3CD1',
    '#F1A29C', '#F4C174', '#F9E079', '#AEE8AF', '#C5E6F9', '#78AEF8', '#D896E4',
  ],
  b: [
    null, '#000000', '#3B3B3B', '#666666', '#949494', '#BFBFBF', '#EBEBEB',
    '#B51426', '#9E5700', '#968118', '#31780B', '#007BE3', '#423EDE', '#7D26D4',
    '#DB393D', '#E39A29', '#D6BC0F', '#05A60A', '#4199F9', '#6065F5', '#9940F7',
    '#F7605E', '#FFC363', '#E0D863', '#6ED145', '#79B6FE', '#7C89FF', '#B47AFF',
  ],
};
const OPACITY_MIN = 0;     // прозрачность линии — от 0 до 100 %

/* checkmark.24 в боксе 36 — контур из макета (Chart.Palette → .ColorBox) */
const CHECK_36 = '<svg width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" fill="currentColor" d="M29.5136 9.01927C30.1243 9.57906 30.1655 10.5279 29.6057 11.1386L15.1682 26.8886C14.8918 27.1902 14.5041 27.3658 14.0951 27.3746C13.6861 27.3835 13.2911 27.225 13.0018 26.9357L6.43934 20.3732C5.85355 19.7874 5.85355 18.8376 6.43934 18.2518C7.02513 17.6661 7.97487 17.6661 8.56066 18.2518L14.0154 23.7066L27.3943 9.11141C27.9541 8.50073 28.9029 8.45948 29.5136 9.01927Z"/></svg>';

const paletteEl = $('#palette');
const paletteGridEl = $('#paletteGrid');
const colorBtns = () => toolbarEl.querySelectorAll('[data-act="color"]');
const opacitySliderEl = $('#opacitySlider');
// палитра правит линию k из расширенных настроек; null — индикатор целиком
// (тулбар: цвет — всем линиям, прозрачность — общая)
let paletteLine = null;

/** Светлый цвет — галочку на нём рисуем тёмной, иначе не видно. */
function isLight(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 180;
}

/**
 * Ячейка палитры: c — цвет, null — «без цвета», массив — набор цветов для
 * линий индикатора (верхний ряд у многолинейных, см. LINE_PRESETS).
 */
function paletteCell(c) {
  const set = Array.isArray(c);
  const cell = document.createElement('button');
  cell.type = 'button';
  cell.className = `palette__cell${c ? '' : ' is-none'}`;
  cell.setAttribute('role', 'option');
  cell.setAttribute('aria-selected', 'false');
  const sw = document.createElement('span');
  if (set) {
    cell.dataset.colors = c.join(',');
    cell.setAttribute('aria-label', `Набор цветов: ${c.join(', ')}`);
    // как иконка цвета у разноцветных линий — вертикальный градиент по ним
    sw.style.background = `linear-gradient(180deg, ${c.join(', ')})`;
  } else if (c) {
    cell.dataset.color = c;
    cell.setAttribute('aria-label', c);
    sw.style.setProperty('--c', c);
  } else {
    cell.setAttribute('aria-label', 'Без цвета');
    cell.setAttribute('aria-disabled', 'true');
  }
  const tone = set ? c[Math.floor(c.length / 2)] : c;
  sw.className = `palette__swatch${tone && isLight(tone) ? ' is-light' : ''}`;
  sw.innerHTML = c ? CHECK_36 : '';
  cell.appendChild(sw);
  return cell;
}

function buildPalette(variant) {
  paletteGridEl.textContent = '';
  for (const c of PALETTES[variant]) paletteGridEl.appendChild(paletteCell(c));
  paletteTop = null;
}

/* Наборы цветов для индикаторов с несколькими линиями — верхний ряд палитры
   из тулбара вместо «без цвета» и серых (Figma Chart.Palette, 3429:28277):
   быстрый пресет, раз отдельный цвет линии задаётся только в расширенных
   настройках. Цвета — из палитры Б, порядок — порядок линий (у каналов:
   средняя, верхняя, нижняя). Нейтральный оставлен один — серые полосы
   канала при акцентной средней. */
const LINE_PRESETS = {
  2: [   // быстрая / медленная, верхняя / нижняя
    ['#4199F9', '#E39A29'],   // синяя и оранжевая — классика пересечения средних
    ['#05A60A', '#DB393D'],   // рост и падение
    ['#D6BC0F', '#9940F7'],
    ['#DB393D', '#007BE3'],
    ['#6ED145', '#F7605E'],
    ['#79B6FE', '#007BE3'],   // оттенки синего
    ['#B47AFF', '#7D26D4'],   // оттенки фиолетового
  ],
  3: [   // Alligator: челюсти, зубы, губы; каналы: средняя, верхняя, нижняя
    ['#4199F9', '#DB393D', '#05A60A'],   // Аллигатор Вильямса: синий, красный, зелёный
    ['#E39A29', '#4199F9', '#4199F9'],   // Боллинджер: средняя оранжевая, полосы синие
    ['#05A60A', '#D6BC0F', '#DB393D'],   // светофор
    ['#DB393D', '#E39A29', '#D6BC0F'],   // тёплые
    ['#007BE3', '#6065F5', '#9940F7'],   // холодные
    ['#007BE3', '#4199F9', '#79B6FE'],   // оттенки синего
    ['#E39A29', '#949494', '#949494'],   // средняя акцентом, полосы серые
  ],
  5: [   // Ишимоку: Kijun, Tenkan, Senkou A, Senkou B, Chikou
    ['#B51426', '#007BE3', '#6ED145', '#F7605E', '#05A60A'],   // как в TradingView
    ['#E39A29', '#4199F9', '#05A60A', '#DB393D', '#9940F7'],
  ],
};
/* Растяжки для любого другого числа линий (уровни — до 10) и чтобы добрать
   ряд до 7: цвета берутся из растяжки с равным шагом. */
const LINE_RAMPS = [
  // различимые — первыми: у Ишимоку и уровней линий много, их надо отличать
  ['#4199F9', '#E39A29', '#05A60A', '#DB393D', '#9940F7', '#D6BC0F', '#6ED145'],
  ['#DB393D', '#E39A29', '#D6BC0F', '#05A60A', '#4199F9', '#6065F5', '#9940F7'],   // радуга
  ['#B51426', '#DB393D', '#F7605E', '#E39A29', '#FFC363', '#D6BC0F', '#E0D863'],   // тёплые
  ['#31780B', '#05A60A', '#6ED145', '#79B6FE', '#4199F9', '#007BE3', '#423EDE'],   // зелёные → синие
  ['#423EDE', '#6065F5', '#7C89FF', '#79B6FE', '#B47AFF', '#9940F7', '#7D26D4'],   // холодные
  ['#9E5700', '#E39A29', '#FFC363', '#E0D863', '#6ED145', '#05A60A', '#31780B'],   // охра → зелень
  ['#7D26D4', '#9940F7', '#B47AFF', '#F7605E', '#DB393D', '#B51426'],              // фиолет → красный
];
function linePresets(n) {
  const list = [...(LINE_PRESETS[n] ?? [])];
  LINE_RAMPS.forEach((ramp, k) => {
    if (list.length >= 7) return;
    // различимые — подряд (по кругу), остальные растяжки — с равным шагом
    list.push(Array.from({ length: n }, (_, i) => (k === 0
      ? ramp[i % ramp.length]
      : ramp[Math.round((i * (ramp.length - 1)) / Math.max(1, n - 1))])));
  });
  return list.slice(0, 7);
}

/** Верхний ряд: наборы для n линий (палитра из тулбара) или обычные цвета. */
let paletteTop = null;   // ключ того, что сейчас в верхнем ряду
function syncPaletteTop(d) {
  const n = lineStyles(d).length;
  const sets = paletteLine == null && n > 1 ? linePresets(n) : null;
  const key = sets ? `sets:${n}` : `plain:${toolbarEl.dataset.variant}`;
  if (key === paletteTop) return;
  paletteTop = key;
  const row = sets ?? PALETTES[toolbarEl.dataset.variant].slice(0, 7);
  row.forEach((c, i) => paletteGridEl.replaceChild(paletteCell(c), paletteGridEl.children[i]));
}

/** Что правит палитра: линия из настроек или индикатор целиком. */
function paletteTarget(d) {
  return paletteLine == null ? { color: d.color, opacity: d.opacity ?? 1 } : lineStyles(d)[paletteLine];
}

function syncPalette() {
  const d = selectedIndicator();
  if (!d) return;
  const t = paletteTarget(d);
  syncPaletteTop(d);
  // из тулбара у разноцветных линий общего цвета нет — галочка, если они
  // совпали с набором из верхнего ряда
  const picked = paletteLine == null && chart.indicatorTextColor(d) == null ? null : t.color.toUpperCase();
  const set = paletteLine == null ? lineStyles(d).map((st) => st.color.toUpperCase()).join(',') : null;
  for (const cell of paletteGridEl.children) {
    const on = cell.dataset.colors ? cell.dataset.colors === set : cell.dataset.color === picked;
    cell.setAttribute('aria-selected', String(on));
  }
  const pct = Math.round(t.opacity * 100);
  paletteEl.style.setProperty('--c', t.color);
  opacitySliderEl.style.setProperty('--k', String((pct / 100 - OPACITY_MIN) / (1 - OPACITY_MIN)));
  opacitySliderEl.setAttribute('aria-valuenow', String(pct));
  $('#opacityValue').textContent = `${pct}%`;
  opSlider.setValue(pct);
}

/**
 * line — линия из расширенных настроек (null — из тулбара); anchor — кнопка
 * цвета в настройках.
 *
 * Три вида (paletteMode):
 * - window — из быстрых настроек Б (Figma StyleSheet, 3707:20700): окно
 *   у низа экрана с отступами 8 и радиусом по углам дисплея
 *   (src/screen-corner.js), «Линия» и ✕. Тап мимо его не закрывает.
 * - inline — из шторки настроек (3707:29318): во всю ширину поверх
 *   содержимого, не сдвигая его. Первый ряд цветов — вровень с верхом блока
 *   стилей (сверху у палитры 24: pt 16 + py 8), но не ниже низа экрана —
 *   там у неё свои 40, под ними слайдер прозрачности. В mid — не ниже
 *   PALETTE_MID_TOP от верха шторки: закрывает второе поле целиком.
 *   Закрывает любой тап, кроме цветов и слайдера.
 * - popup — из тулбара А (Proto 1): внизу по центру, закрывается тапом мимо.
 *
 * Выбор цвета закрывает палитру во всех трёх видах — как выбор условия цены
 * алерта: отметка на касании, после отпускания пауза PRICESEL_HOLD. Одно
 * правило вместо трёх, и быстрее: обычно цвет выбирают и уходят. Но если
 * в этот раз уже трогали прозрачность — палитра остаётся: человек
 * подбирает цвет и прозрачность вместе, закроет ✕ или тапом мимо.
 */
let paletteAnchor = null;
let paletteMode = 'popup';
let paletteTuned = false;   // в этот раз двигали прозрачность — выбор цвета не закрывает
const PALETTE_INLINE_TOP = 24;   // до первого ряда цветов: Sheet pt 16 + Colors py 8
const PALETTE_MID_TOP = 116;     // в mid — от верха шторки, не от её высоты
function openPalette({ line = null, anchor = null } = {}) {
  if (state.mode !== MODE.INDICATOR) return;
  paletteTuned = false;
  paletteLine = line;
  paletteAnchor = anchor;
  paletteMode = anchor ? 'inline' : toolbarEl.dataset.variant === 'b' ? 'window' : 'popup';
  // Смена режима меняет и закрытый transform (translate(-50%, 4px) у
  // всплывающей, translateY(4px) у окна и шторки) — без сброса transition
  // палитра выезжала бы слева на половину ширины. Переключаем мгновенно.
  const prevMode = paletteEl.classList.contains('is-window') ? 'window'
    : paletteEl.classList.contains('is-inline') ? 'inline' : 'popup';
  if (prevMode !== paletteMode) {
    paletteEl.style.transition = 'none';
    paletteEl.classList.toggle('is-window', paletteMode === 'window');
    paletteEl.classList.toggle('is-inline', paletteMode === 'inline');
    void paletteEl.offsetWidth;
    paletteEl.style.transition = '';
  }
  syncPalette();
  paletteEl.style.top = '';
  if (anchor) {
    const f = toolbarEl.getBoundingClientRect();
    const block = (anchor.closest('.advgroup') ?? anchor).getBoundingClientRect();
    const ph = paletteEl.offsetHeight;
    let top = Math.min(Math.max(block.top - PALETTE_INLINE_TOP, advBodyEl.getBoundingClientRect().top), f.bottom - ph);
    if (advSheet.state === 'mid') top = Math.min(top, f.top + PALETTE_MID_TOP);
    paletteEl.style.top = `${top - f.top}px`;
  }
  paletteEl.classList.add('is-open');
  paletteEl.setAttribute('aria-hidden', 'false');
  for (const b of colorBtns()) b.setAttribute('aria-expanded', String(!anchor || b === anchor));
}

function closePalette() {
  styleSheet.close();   // Б: шторка стилей закрывается там же, где палитра
  paletteAnchor = null;
  opSlider.cancel();   // палитра закрылась посреди перетаскивания — скраб не должен залипнуть
  paletteEl.classList.remove('is-open');
  paletteEl.setAttribute('aria-hidden', 'true');
  for (const b of colorBtns()) b.setAttribute('aria-expanded', 'false');
}

const paletteOpen = () => paletteEl.classList.contains('is-open');


// Цвет — как условие цены алерта: отмечается на касании, после отпускания
// короткая пауза (PRICESEL_HOLD) и палитра закрывается — в любом виде, если
// прозрачность в этот раз не трогали (paletteTuned, см. openPalette).
function pickColor(cell) {
  const d = selectedIndicator();
  if (!cell || !d) return false;
  if (cell.dataset.colors) {
    // набор: цвет каждой линии по порядку; основная — цвет индикатора
    const cs = cell.dataset.colors.split(',');
    if (cell.getAttribute('aria-selected') !== 'true') tick();
    applyLineColors(d, lineStyles(d).map((_, i) => cs[i] ?? cs[cs.length - 1]));
    d.color = cs[0];
    syncToolbar();
    return true;
  }
  if (!cell.dataset.color) return false;
  const c = cell.dataset.color;
  if (paletteTarget(d).color !== c) tick();
  if (paletteLine == null) chart.setIndicatorColor(d, c);
  else {
    lineStyles(d)[paletteLine].color = c;
    if (paletteLine === 0) d.color = c;   // основная линия — цвет индикатора
  }
  syncToolbar();
  return true;
}
let colorDown = null;
let paletteTimer = 0;
paletteGridEl.addEventListener('pointerdown', (e) => {
  const cell = e.target.closest('.palette__cell');
  colorDown = pickColor(cell) ? cell : null;
});
for (const t of ['pointerup', 'pointercancel']) {
  paletteGridEl.addEventListener(t, () => {
    if (!colorDown) return;
    colorDown = null;
    if (paletteTuned) return;
    clearTimeout(paletteTimer);
    paletteTimer = setTimeout(closePalette, PRICESEL_HOLD);
  });
}
// клавиатура: click без касания (detail 0) — выбор и закрытие
paletteGridEl.addEventListener('click', (e) => {
  if (e.detail === 0 && pickColor(e.target.closest('.palette__cell')) && !paletteTuned) closePalette();
});
$('#paletteClose').addEventListener('click', closePalette);
// палитра в шторке стоит над тем местом содержимого, где её открыли
advBodyEl.addEventListener('scroll', () => { if (paletteOpen() && paletteMode === 'inline') closePalette(); });

function setOpacityFromX(clientX) {
  const d = selectedIndicator();
  if (!d) return;
  const r = opacitySliderEl.getBoundingClientRect();
  // центр ручки ходит от 16 до width − 16
  const k = Math.max(0, Math.min(1, (clientX - r.left - 16) / Math.max(1, r.width - 32)));
  d.opacity = Math.round((OPACITY_MIN + k * (1 - OPACITY_MIN)) * 100) / 100;
  syncPalette();
  chart.invalidate();
}

let opacityDrag = null;     // id пальца, который тянет ручку
opacitySliderEl.addEventListener('pointerdown', (e) => {
  paletteTuned = true;
  opacityDrag = e.pointerId;
  try { opacitySliderEl.setPointerCapture(e.pointerId); } catch { /* синтетические события */ }
  setOpacityFromX(e.clientX);
});
opacitySliderEl.addEventListener('pointermove', (e) => {
  if (e.pointerId === opacityDrag) setOpacityFromX(e.clientX);
});
for (const t of ['pointerup', 'pointercancel']) {
  opacitySliderEl.addEventListener(t, (e) => { if (e.pointerId === opacityDrag) opacityDrag = null; });
}
opacitySliderEl.addEventListener('keydown', (e) => {
  const d = selectedIndicator();
  if (!d || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
  const step = e.key === 'ArrowRight' ? 0.01 : -0.01;
  d.opacity = Math.round(Math.max(OPACITY_MIN, Math.min(1, (d.opacity ?? 1) + step)) * 100) / 100;
  syncPalette();
  chart.invalidate();
});

function setOpacity(v) {
  const d = selectedIndicator();
  if (!d) return;
  const k = Math.round(Math.max(OPACITY_MIN, Math.min(1, v)) * 100) / 100;
  if (paletteLine == null) d.opacity = k;
  else lineStyles(d)[paletteLine].opacity = k;
  syncPalette();
  if (advSheet.active) renderAdv();
  chart.invalidate();
}

/* Скраб любой полосы (прозрачность в палитре, поля настроек): тулбар или
   шторка прячутся целиком — с фоном и подложкой, остаётся одна полоса.
   Пропадают и появляются сразу, без перехода (styles.css). */
let scrubScroll = 0;   // прокрутка шторки до скраба — overflow: visible её сбрасывает
function onScrub(on) {
  if (on) scrubScroll = advBodyEl.scrollTop;
  // В расширенных настройках экран отдаёт график под точный режим (Figma
  // «Accurate slider», 4557:47103): без таббара, панели над графиком и
  // кнопок заявки — сразу, без перехода, вместе с исчезновением шторки;
  // отпустили — сразу обратно. Из быстрых настроек (окно палитры) — нет.
  screenEl.classList.toggle('is-fine-chart', on && advSheet.active);
  // и внутри графика отступы шире — свечи не лезут под легенду
  chart.fine = on && advSheet.active;
  chart.invalidate();
  toolbarEl.classList.toggle('is-scrubbing', on);
  paletteEl.classList.toggle('is-scrubbing', on);
  $('#advScrim').classList.toggle('is-scrubbing', on);
  // содержимое снова режется и прокручивается — с того же места, иначе
  // поле, к которому возвращается полоса, уехало бы к началу списка
  if (!on && advSheet.active) advBodyEl.scrollTop = scrubScroll;
}

/* Прозрачность в палитре Б — Slider-Input без ввода с клавиатуры */
const opSlider = new SliderInput({
  label: 'Прозрачность', min: OPACITY_MIN * 100, max: 100, step: 1, value: 100,
  input: false, lockY: false,
  format: (v) => `${v}%`,
  onChange: (v) => setOpacity(v / 100),
  onScrub,
});
$('#opSliderMount').replaceWith(opSlider.el);
// тронули прозрачность — подбирают вместе с ней, выбор цвета палитру не закрывает
opSlider.el.addEventListener('pointerdown', () => { paletteTuned = true; }, true);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) opSlider.cancel();
});

// тап мимо палитры закрывает её и больше ничего не делает — выделение
// индикатора при этом не снимается. Окно Б так не закрывается, у палитры
// в шторке «мимо» — всё, кроме цветов и слайдера прозрачности
let swallowClick = false;
document.addEventListener('pointerdown', (e) => {
  if (!paletteOpen() || paletteMode === 'window') return;
  if (paletteMode === 'inline'
    ? e.target.closest?.('.palette__cell:not(.is-none)') || opSlider.el.contains(e.target)
    : paletteEl.contains(e.target) || e.target.closest?.('[data-act="color"]')) return;
  closePalette();
  swallowClick = true;   // и click от этого же касания — тоже
  e.stopPropagation();
  e.preventDefault();
}, true);
document.addEventListener('click', (e) => {
  if (!swallowClick) return;
  swallowClick = false;
  e.stopPropagation();
  e.preventDefault();
}, true);
// если click так и не пришёл (палец ушёл), флаг не должен съесть следующий тап
document.addEventListener('pointerup', () => setTimeout(() => { swallowClick = false; }, 400), true);

toolbarEl.addEventListener('pointerdown', (e) => e.stopPropagation());
// любое касание тулбара — снекбар («Индикатор добавлен…») уходит, не дожидаясь
// таймера: дальше настройки, палитра — он им только мешает (с «Вернуть» — нет)
toolbarEl.addEventListener('pointerdown', () => indUI.dismissSnackbar(), true);

if (ALERT_KEYBOARD) {
  alertPriceEl.removeAttribute('readonly');
}

alertPriceEl.addEventListener('focus', () => {
  if (!ALERT_KEYBOARD) { alertPriceEl.blur(); return; }
  // фиксируем высоту экрана в пикселях: иначе клавиатура пересчитает 100dvh
  // и весь лейаут вместе с графиком сожмётся
  screenEl.style.height = `${Math.round(screenEl.getBoundingClientRect().height)}px`;
  window.scrollTo(0, 0);
  toolbarEl.classList.add('is-keyboard');
  renderAlertPrice({ editing: true });
  requestAnimationFrame(() => alertPriceEl.select());
});

alertPriceEl.addEventListener('input', () => {
  if (!ALERT_KEYBOARD) return;
  const v = parseFloat(alertPriceEl.value.replace(/[^\d,.-]/g, '').replace(',', '.'));
  if (Number.isFinite(v)) {
    const a = selectedAlert();
    if (a) { a.price = round2(Math.max(ALERT_STEP, v)); chart.invalidate(); }
  }
});

alertPriceEl.addEventListener('blur', () => {
  if (!ALERT_KEYBOARD) return;
  screenEl.style.height = '';
  toolbarEl.classList.remove('is-keyboard');
  renderAlertPrice();
});

alertPriceEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') alertPriceEl.blur();
});

/* Клавиатура поднимает панель: высоту берём из visualViewport. */
const vv = window.visualViewport;
if (vv) {
  const syncKeyboardInset = () => {
    if (keypad.isOpen()) return;   // свою клавиатуру считает onToggle
    const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    document.documentElement.style.setProperty('--kb-inset', `${inset}px`);
  };
  vv.addEventListener('resize', syncKeyboardInset);
  vv.addEventListener('scroll', () => {
    syncKeyboardInset();
    // iOS подкручивает страницу к полю ввода — возвращаем на место
    if (document.activeElement === alertPriceEl || toolbarEl.contains(document.activeElement)) window.scrollTo(0, 0);
  });
  syncKeyboardInset();
}

/* ── Тулбар / диапазоны / трейд-панель ────────────────────── */
/* ── Шторки ───────────────────────────────────────────────── */
function openSheet(el) {
  el.classList.add('is-open');
  el.setAttribute('aria-hidden', 'false');
}
function closeSheet(el) {
  el.classList.remove('is-open');
  el.setAttribute('aria-hidden', 'true');
}
for (const el of document.querySelectorAll('.sheet')) {
  el.addEventListener('click', (e) => { if (e.target.closest('[data-sheet-close]')) closeSheet(el); });
  sheetSwipe(el);
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.target.closest?.('.sinput')) return;
  for (const el of document.querySelectorAll('.sheet.is-open')) closeSheet(el);
  advSheet.snapTo('closed');
});
// выбор виден в шторке, прежде чем она уедет, — как у условия цены алерта
const SHEET_HOLD = 120;

/* Свайп вниз закрывает шторку, как в нативных: панель идёт за пальцем
   (вверх — с сопротивлением), подложка светлеет. Отпустили ниже трети
   высоты или смахнули быстрее SHEET_FLING — закрывается, иначе возвращается.
   Из прокручиваемого списка тянется, только когда он долистан до верха,
   иначе это обычная прокрутка. Возврат и уход доигрывают CSS-переходы
   шторки — с того места, где отпустили.
   Направление жеста решается один раз, на пороге SHEET_SLOP: больше вбок,
   чем вниз, — жест целиком отдаётся горизонтальной ленте (фильтры, шаблоны)
   и шторка его не трогает; внутри ленты ([data-hscroll]) шторке нужен явно
   вертикальный жест — вниз вдвое больше, чем вбок. Иначе палец, чуть
   ушедший вниз при листании фильтров, закрывал шторку. */
const SHEET_DISMISS = 0.3;  // доля высоты панели
const SHEET_FLING = 0.5;    // px/мс — бросок вниз закрывает с любого места
const SHEET_SLOP = 6;       // px — до этого касание ещё может оказаться тапом
const SHEET_HSCROLL = 2;    // во сколько раз вертикаль должна перевесить внутри горизонтальной ленты

/** Жест вертикальный для шторки? dx, dy — смещение на пороге, target — где начался. */
function isSheetDrag(dx, dy, target) {
  if (Math.abs(dx) >= Math.abs(dy)) return false;
  if (target?.closest?.('[data-hscroll]') && Math.abs(dy) < SHEET_HSCROLL * Math.abs(dx)) return false;
  return true;
}
function sheetSwipe(el) {
  const panel = el.querySelector('.sheet__panel');
  const scrim = el.querySelector('.sheet__scrim');
  let d = null;
  const start = (y, target, x = 0) => {
    // тел у шторки может быть несколько (вкладки «Добавить индикатор») — берём то, где палец
    d = { x0: x, y0: y, last: y, t: performance.now(), v: 0, active: false, target, body: target?.closest?.('.sheet__body') };
    // в горизонтали вкладка «На графике» прокручивается целиком, с футером
    d.pane = target?.closest?.('.indpane');
  };
  const move = (y, e, x = 0) => {
    if (!d) return;
    // палец ведёт по контекстному меню (открыто долгим нажатием) — не свайп
    if (!d.active && isMenuScrubbing()) { d = null; return; }
    if (!d.active) {
      const dy = y - d.y0;
      const dx = x - d.x0;
      if (Math.hypot(dx, dy) < SHEET_SLOP) return;
      if (!isSheetDrag(dx, dy, d.target)) { d = null; return; }
      if (dy < 0 || d.body?.scrollTop > 0 || d.pane?.scrollTop > 0) { d = null; return; }
      d.active = true;
      d.y0 = y;
      panel.style.transition = 'none';
      scrim.style.transition = 'none';
    }
    e.preventDefault();
    const now = performance.now();
    d.v = (y - d.last) / Math.max(1, now - d.t);
    d.last = y;
    d.t = now;
    const off = y - d.y0;
    panel.style.transform = `translateY(${off > 0 ? off : off * 0.2}px)`;
    scrim.style.opacity = String(Math.max(0, 1 - Math.max(0, off) / panel.offsetHeight));
  };
  const end = () => {
    const was = d;
    d = null;
    if (!was?.active) return;
    // клик от этого же касания (палец начал на кнопке) не должен её нажать
    const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
    el.addEventListener('click', swallow, true);
    setTimeout(() => el.removeEventListener('click', swallow, true), 400);
    const off = was.last - was.y0;
    if (off > panel.offsetHeight * SHEET_DISMISS || was.v > SHEET_FLING) closeSheet(el);
    panel.style.transition = '';
    scrim.style.transition = '';
    panel.style.transform = '';
    scrim.style.opacity = '';
  };
  // touch-события, а не pointer: только touchmove с preventDefault отбирает
  // жест у прокрутки списка на iOS; мышь — для проверки в браузере
  panel.addEventListener('touchstart', (e) => start(e.touches[0].clientY, e.target, e.touches[0].clientX), { passive: true });
  panel.addEventListener('touchmove', (e) => move(e.touches[0].clientY, e, e.touches[0].clientX), { passive: false });
  panel.addEventListener('touchend', end);
  panel.addEventListener('touchcancel', end);
  panel.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') start(e.clientY, e.target, e.clientX); });
  window.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') move(e.clientY, e, e.clientX); });
  window.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') end(); });
}

/* ── Таймфрейм (шторка «Таймфрейм графика») ───────────────── */
const tfSheetEl = $('#tfSheet');
const tfBtns = document.querySelectorAll('[data-tf-btn]');
const renderTf = () => {
  for (const b of tfBtns) b.textContent = state.tf;
  for (const b of tfSheetEl.querySelectorAll('[data-tf]')) b.setAttribute('aria-selected', String(b.dataset.tf === state.tf));
};
// период — в двух местах: полоса под графиком и шторка таймфреймов
const renderRange = () => {
  for (const b of document.querySelectorAll('.range-btn')) b.classList.toggle('is-active', b.dataset.range === state.range);
};

(function buildTfSheet() {
  const groups = [['min', 'Минуты'], ['hour', 'Часы'], ['day', 'Дни']];
  $('#tfGroups').innerHTML = groups.map(([g, title]) => `
    <div class="tfsheet__section">
      <div class="tfsheet__title">${title}</div>
      <div class="tfsheet__grid" role="listbox" aria-label="${title}">
        ${TF_ORDER.filter((tf) => TIMEFRAMES[tf].group === g)
          .map((tf) => `<button class="tfsheet__btn" type="button" role="option" data-tf="${tf}">${tf}</button>`).join('')}
      </div>
    </div>`).join('') + `
    <!-- Диапазон дат (Menu.Type.Mobile 6136:653579, Range and Span) — в шторке
         всегда, не только в fullscreen; под графиком полоса остаётся -->
    <div class="tfsheet__section tfsheet__range">
      <div class="tfsheet__title">Диапазон дат</div>
      <div class="rangespan__track" id="tfRangeTrack">
        ${[...$('#rangeTrack').children]
          .map((b) => `<button class="range-btn" type="button" data-range="${b.dataset.range}">${b.dataset.range}</button>`).join('')}
      </div>
    </div>`;
})();

// выбранный период — в поле зрения ленты (5Y и ALL за правым краем)
function revealRange() {
  const track = $('#tfRangeTrack');
  const b = track.querySelector('.range-btn.is-active');
  if (!b) { track.scrollLeft = 0; return; }
  const l = b.offsetLeft - track.offsetLeft;
  if (l < track.scrollLeft || l + b.offsetWidth > track.scrollLeft + track.clientWidth) {
    track.scrollLeft = l + b.offsetWidth / 2 - track.clientWidth / 2;
  }
}

for (const b of tfBtns) b.addEventListener('click', () => { renderTf(); renderRange(); openSheet(tfSheetEl); revealRange(); });
tfSheetEl.addEventListener('click', (e) => {
  const r = e.target.closest('.range-btn');
  if (r) {
    if (r.dataset.range !== state.range) { tick(); applyRange(r.dataset.range); }
    setTimeout(() => closeSheet(tfSheetEl), SHEET_HOLD);
    return;
  }
  const b = e.target.closest('[data-tf]');
  if (!b) return;
  if (b.dataset.tf !== state.tf) {
    tick();
    // ручной выбор — период больше не действует, шаг свечи по умолчанию
    state.tf = b.dataset.tf;
    state.range = null;
    renderTf();
    renderRange();
    toDefault();
    loadSeries();
    chart.resetZoom();
  }
  setTimeout(() => closeSheet(tfSheetEl), SHEET_HOLD);
});

/* ── Период (Chart.RangeSpan) ─────────────────────────────────
   Два независимых выбора, как на вебе: таймфрейм — какие свечи, период —
   какой отрезок графика. Период ставит свой таймфрейм (RANGES в
   series.js) и вписывается в экран целиком, даже если свечи выходят
   тонкими (5D на M30 — около 1,5 px): растянуть их — щипок двумя
   пальцами. Прежний «динамический лимит» помнил выбранный таймфрейм и
   поднимал его, пока свечи не станут шире 3 px; в тестах эта логика
   оказалась непривычной. */
function applyRange(range) {
  const series = getSeries(RANGES[range].tf);
  const from = indexFrom(series, rangeStart(range, series.t[series.length - 1]));
  state.tf = series.tf;
  state.range = range;
  renderTf();
  renderRange();
  toDefault();
  chart.setSeries(series);
  chart.fitFrom(from);
  renderQuote(getSeries('M10'));
}
$('#rangeTrack').addEventListener('click', (ev) => {
  const btn = ev.target.closest('.range-btn');
  if (btn) applyRange(btn.dataset.range);
});

/* ── Тип графика (шторка «Тип графика») ───────────────────── */
/* Порядок и подписи — Menu.Type.Mobile; кликабельны пока Candles и Line.
   «Teack» в макете — опечатка, иконка там chart.tick. */
const CHART_TYPES = [
  ['candles', 'Candles', 'chart-candle', true],
  ['line', 'Line', 'chart-line', true],
  ['area', 'Area', 'chart-area'],
  ['bars', 'Bars', 'chart-bars'],
  ['forest', 'Forest', 'chart-forest'],
  ['linebreak', 'Line Break', 'chart-line-break'],
  ['heikinashi', 'Heikin Ashi', 'chart-heikinashi'],
  ['hollow', 'Hollow Candlesticks', 'chart-candle-hollow'],
  ['baseline', 'BaseLine', 'chart-baseline'],
  ['equivolume', 'Equivolume', 'chart-equivolume'],
  ['kagi', 'Kagi β', 'chart-kagi'],
  ['pnf', 'Point &amp; Figure β', 'chart-point-figure'],
  ['tick', 'Tick', 'chart-tick'],
];
const typeSheetEl = $('#typeSheet');
const typeListEl = $('#typeList');
typeListEl.innerHTML = CHART_TYPES.map(([id, label, icon, on]) => `
  <button class="typelist__cell${on ? ' is-enabled' : ''}" type="button" role="option" data-type="${id}"${on ? '' : ' aria-disabled="true"'}>
    <span class="typelist__check">${ICONS.check}</span>
    <span class="typelist__wrap">
      <span class="typelist__label">${label}</span>
      <span class="typelist__icon">${ICONS[icon]}</span>
    </span>
  </button>`).join('');
const renderType = () => {
  for (const c of typeListEl.children) c.setAttribute('aria-selected', String(c.dataset.type === chart.type));
  // на кнопке в панели над графиком — иконка текущего типа
  const icon = CHART_TYPES.find(([id]) => id === chart.type)[2];
  for (const b of document.querySelectorAll('[data-type-btn]')) {
    b.dataset.icon = icon;
    b.innerHTML = ICONS[icon];
  }
};
for (const b of document.querySelectorAll('[data-type-btn]')) {
  b.addEventListener('click', () => { renderType(); openSheet(typeSheetEl); });
}
typeListEl.addEventListener('click', (e) => {
  const c = e.target.closest('.typelist__cell.is-enabled');
  if (!c) return;
  if (c.dataset.type !== chart.type) {
    tick();
    chart.type = c.dataset.type;
    chart.invalidate();
    renderType();
  }
  setTimeout(() => closeSheet(typeSheetEl), SHEET_HOLD);
});

/* ── FullScreen v2 (Figma 6280:99477): страницы, меню, тулбар ──────────
   Три страницы: 0 — инструменты (Left menu), 1 — график, 2 — типы графика
   (Right menu). Переход — тап по точке или ручке у края, свайп от ручки;
   назад — тап по погасшему графику или Escape. Горизонтальный режим
   (6280:103534) — тот же тулбар колонкой справа и те же страницы, без точек. */
const FS_SYMBOLS = [
  ['VTBR-3.24', 'VTBR', '#0a2973', 'ВТБ'],
  ['OZON-адр', 'OZON', '#005bff', 'OZ'],
  ['GOLD-12.25', 'GDZ5', '#e8b923', 'Au'],
  ['ГАЗПРОМ ао', 'GAZP', null, ''],
  ['Индекс МосБиржи', 'IMOEX', '#e3262b', 'MX'],
  ['Роснефть', 'ROSN', '#f5c400', 'RN'],
  ['Eagle Capital Select Equity Fund', 'EAGL', '#c7a3f0', 'E'],
  ['CNY-9.25 CALL 2 950,00', '18.09.2025', '#b22234', '¥'],
  ['Сбербанк', 'SBER', '#21a038', 'СБ'],
  ['Лукойл', 'LKOH', '#d7262c', 'ЛК'],
  ['Яндекс', 'YDEX', '#fc3f1d', 'Я'],
];
const FS_PORTFOLIO = new Set(['GAZP', 'SBER', 'OZON']);
const fsSymEl = $('#fsSymbols');
const fsSearchEl = $('#fsSearch');
let fsChip = 'fav';
function renderFsSymbols() {
  const q = fsSearchEl.value.trim().toLowerCase();
  const list = FS_SYMBOLS.filter(([name, t]) => (fsChip !== 'port' || FS_PORTFOLIO.has(t))
    && (!q || name.toLowerCase().includes(q) || t.toLowerCase().includes(q)));
  fsSymEl.innerHTML = list.map(([name, t, bg, abbr]) => `
    <button class="fssym" type="button" role="option" data-sym="${t}" aria-selected="${t === 'GAZP'}">
      <span class="fssym__logo"${bg ? ` style="background:${bg}"` : ''}>${bg ? abbr : ICONS['symbol-16']}</span>
      <span class="fssym__txt"><span class="fssym__name">${name}</span><span class="fssym__tick">${t}</span></span>
    </button>`).join('') || '<div class="fswheel__empty">Ничего не нашлось</div>';
}
// выбранный — по центру колеса
function centerFsSymbol(instant) {
  const b = fsSymEl.querySelector('[aria-selected="true"]');
  if (!b) { fsSymEl.scrollTop = 0; return; }
  fsSymEl.scrollTo({ top: b.offsetTop - fsSymEl.clientHeight / 2 + b.offsetHeight / 2, behavior: instant ? 'instant' : 'smooth' });
}
renderFsSymbols();
fsSearchEl.addEventListener('input', () => { renderFsSymbols(); fsSymEl.scrollTop = 0; });
fsSymEl.addEventListener('click', (e) => {
  const b = e.target.closest('.fssym');
  if (!b) return;
  tick();
  if (b.dataset.sym === 'GAZP') setTimeout(() => setFsPage(1), SHEET_HOLD);
  else toast(`${b.querySelector('.fssym__name').textContent} — в прототипе только GAZP`);
});
for (const c of document.querySelectorAll('.fstb__chip')) {
  c.addEventListener('click', () => {
    if (fsChip === c.dataset.chip) return;
    tick();
    fsChip = c.dataset.chip;
    for (const x of document.querySelectorAll('.fstb__chip')) x.classList.toggle('is-active', x === c);
    renderFsSymbols();
    centerFsSymbol(true);
  });
}

const fsTypesEl = $('#fsTypes');
fsTypesEl.innerHTML = CHART_TYPES.map(([id, label, icon, on]) => `
  <button class="fstype" type="button" role="option" data-type="${id}"${on ? '' : ' aria-disabled="true"'}>
    <span>${label}</span>${ICONS[icon] || ''}
  </button>`).join('');
const renderFsTypes = () => {
  for (const c of fsTypesEl.children) c.setAttribute('aria-selected', String(c.dataset.type === chart.type));
};
fsTypesEl.addEventListener('click', (e) => {
  const c = e.target.closest('.fstype');
  if (!c) return;
  tick();
  if (c.getAttribute('aria-disabled') === 'true') { toast(`${c.textContent.trim()} — скоро`); return; }
  if (c.dataset.type !== chart.type) {
    chart.type = c.dataset.type;
    chart.invalidate();
    renderType();
    renderFsTypes();
  }
  setTimeout(() => setFsPage(1), SHEET_HOLD);
});

/** Страница fullscreen: 0 — инструменты, 1 — график, 2 — типы. */
function setFsPage(p, { instant = false } = {}) {
  const cur = Number(screenEl.dataset.fsPage || 1);
  if (p === cur) return;
  screenEl.dataset.fsPage = String(p);
  if (p !== 1) { closeFsMenu(); toDefault(); }
  if (instant) screenEl.classList.add('is-fs-instant');
  screenEl.classList.toggle('is-fs-p0', p === 0);
  screenEl.classList.toggle('is-fs-p2', p === 2);
  for (const d of $('#fsDots').children) d.setAttribute('aria-selected', String(Number(d.dataset.fsPage) === p));
  $('#fsLeft').setAttribute('aria-hidden', String(p !== 0));
  $('#fsRight').setAttribute('aria-hidden', String(p !== 2));
  if (p === 0) { renderFsSymbols(); requestAnimationFrame(() => centerFsSymbol(true)); }
  if (p === 2) renderFsTypes();
  if (p !== 0) fsSearchEl.blur();
  if (instant) requestAnimationFrame(() => screenEl.classList.remove('is-fs-instant'));
}
for (const d of $('#fsDots').children) d.setAttribute('aria-selected', String(d.dataset.fsPage === '1'));
for (const b of document.querySelectorAll('[data-fs-page]')) {
  b.addEventListener('pointerdown', (e) => e.stopPropagation());
  b.addEventListener('click', () => { tick(); setFsPage(Number(b.dataset.fsPage)); });
}
// свайп от ручки внутрь экрана — тоже открывает страницу
for (const h of document.querySelectorAll('.fshandle')) {
  h.addEventListener('pointerdown', (e) => {
    const x0 = e.clientX;
    const move = (ev) => {
      const dx = ev.clientX - x0;
      if (h.classList.contains('is-left') ? dx > 24 : dx < -24) { stop(); tick(); setFsPage(Number(h.dataset.fsPage)); }
    };
    const stop = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', stop); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', stop);
  });
}
// на боковой странице график не трогается: касание мимо страницы — назад
chartEl.addEventListener('pointerdown', (e) => {
  if (!fullscreen || (screenEl.dataset.fsPage || '1') === '1') return;
  e.stopPropagation();
  if (e.target.closest('.fspage, .fsdots, .fshandle')) return;
  e.preventDefault();
  tick();
  setFsPage(1);
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !fullscreen || (screenEl.dataset.fsPage || '1') === '1') return;
  e.preventDefault();
  setFsPage(1);
}, true);

// ряд периодов тулбара — тот же период, что под графиком
$('#fsRange').addEventListener('click', (ev) => {
  const b = ev.target.closest('.range-btn');
  if (b && b.dataset.range !== state.range) { tick(); applyRange(b.dataset.range); }
});
function revealFsRange() {
  const track = $('#fsRange');
  const b = track.querySelector('.range-btn.is-active');
  if (b) track.scrollLeft = b.offsetLeft - track.offsetLeft + b.offsetWidth / 2 - track.clientWidth / 2;
}

/* Главное меню (Main menu, 6293:146893) — из ⌃⌄ в пилюле тулбара */
const fsMenuBtn = $('#fsMenuBtn');
const fsMenuEl = ctxMenu('fsmenu');
menuList(fsMenuEl).innerHTML = `
  <button type="button" role="menuitem" data-m="compare">${ICONS['plus-circle']}<span>Сравнение</span></button>
  <button type="button" role="menuitem" data-m="spreads">${ICONS['math-plusminus']}<span>Спреды</span></button>
  <button type="button" role="menuitem" data-m="draw">${ICONS['drawing-add']}<span>Инструменты</span></button>
  <button type="button" role="menuitem" data-m="ind">${ICONS.function}<span>Индикаторы</span></button>
  <div class="ctxmenu__sep" role="separator"></div>
  <button type="button" role="menuitem" class="is-pos" data-m="buy">${ICONS['arrow-up']}<span>Купить</span></button>
  <button type="button" role="menuitem" class="is-danger" data-m="sell">${ICONS['arrow-down']}<span>Продать</span></button>
  <div class="ctxmenu__sep" role="separator"></div>
  <button type="button" role="menuitem" data-m="settings">${ICONS.gear}<span>Настройки графика</span></button>`;
screenEl.append(fsMenuEl);
let fsMenuOpen = false;
function fsMenuOutside(e) {
  if (fsMenuEl.contains(e.target)) return;
  e.stopPropagation();
  if (e.target.closest('#fsMenuBtn')) e.preventDefault();
  closeFsMenu();
}
function openFsMenu() {
  fsMenuOpen = true;
  // горизонтальный: кнопка внизу колонки справа — меню раскрывается вверх
  // и влево от неё (Group 10, 6370:599465)
  openCtxMenu(fsMenuEl, { button: fsMenuBtn, buttonBg: 'var(--bg-base-default)', direction: 'top', anchor: landscape ? 'end' : 'start' });
  document.addEventListener('pointerdown', fsMenuOutside, true);
}
function closeFsMenu() {
  if (!fsMenuOpen) return;
  fsMenuOpen = false;
  document.removeEventListener('pointerdown', fsMenuOutside, true);
  closeCtxMenu(fsMenuEl);
}
fsMenuBtn.addEventListener('click', () => {
  if (fsMenuOpen) { closeFsMenu(); return; }
  tick();
  openFsMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && fsMenuOpen) { e.preventDefault(); closeFsMenu(); } }, true);
fsMenuEl.addEventListener('click', (e) => {
  const b = e.target.closest('[data-m]');
  if (!b) return;
  tick();
  closeFsMenu();
  const m = b.dataset.m;
  const label = b.textContent.trim();
  if (m === 'ind') document.querySelector('.fstb [data-ind-btn]').click();
  else if (m === 'settings') chartSettings.open();
  else if (m === 'buy' || m === 'sell') toast(`${label} — рыночная заявка`);
  else toast(label);
});

/* Loading (6285:142889): короткая загрузка при входе в fullscreen */
let fsLoadTimer = 0;
function fsEnter() {
  setFsPage(1, { instant: true });
  if (landscape) return;
  screenEl.classList.add('is-fs-loading');
  clearTimeout(fsLoadTimer);
  fsLoadTimer = setTimeout(() => screenEl.classList.remove('is-fs-loading'), 450);
  requestAnimationFrame(revealFsRange);
}
function fsLeave() {
  closeFsMenu();
  setFsPage(1, { instant: true });
  clearTimeout(fsLoadTimer);
  screenEl.classList.remove('is-fs-loading');
}

// Кнопки «Купить» / «Продать» под графиком — покупка и продажа по рынку:
// это другой флоу, в прототипе его нет. С новой заявкой с графика
// (лимитной, из баббла) их не связываем — обработчика нет намеренно.
// торговая страница нижнего тулбара fullscreen (src/fs-bar.js) — тоже рынок
for (const b of document.querySelectorAll('.fsbar__trade')) {
  b.addEventListener('click', () => { tick(); toast(`${b.getAttribute('aria-label')} — рыночная заявка`); });
}
/* ── Индикаторы: кнопка fx, каталог, менеджер (вариант А — шторка,
   Б — вкладка «На графике»), снекбар ── */
const indUI = initIndicatorsUI({
  chart, ICONS, openSheet, closeSheet, selectIndicator, deselect, tick, openSettings, hintGrabber,
  syncSelection: () => { if (state.mode === MODE.INDICATOR) syncToolbar({ animate: false }); },
  getTf: () => state.tf,
});

for (const b of document.querySelectorAll('.tool-btn:not([data-type-btn]):not([data-ind-btn]):not([data-fs-btn]):not([data-settings-btn]), .cp-btn:not([data-type-btn]):not([data-ind-btn]):not([data-fs-btn]):not([data-settings-btn]), .tab, .icon-btn:not(#headerBell):not([data-new-session]), [data-stub]')) {
  b.addEventListener('click', () => {
    const l = b.getAttribute('aria-label') || b.textContent.trim();
    if (l) toast(l);
  });
}

/* Прокрутка экрана под график выше стандартного (колонка .scroller): её
   включала высота графика из прежней шторки настроек (FTD-31941). В новых
   настройках (src/chart-settings.js) высоты нет — график стандартный,
   экран не скроллится; жест вертикального скролла остаётся выключенным. */
const settings = { canScroll: () => false, vscrollStart() {}, vscrollMove() {}, vscrollEnd() {} };

/* ── Часы в статус-баре ───────────────────────────────────── */
function tickClock() {
  const d = new Date();
  $('#statusClock').textContent = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/* ── Ресайз ───────────────────────────────────────────────── */
const ro = new ResizeObserver(() => {
  chart.resize();
  advSheet.relayout();
  if (aimPos) {
    moveAim(aimPos.x, aimPos.y);   // пере-зажимаем в новые границы
    if (state.mode === MODE.AIM_IDLE || state.mode === MODE.AIM_DRAG) positionBubble();
  }
});
ro.observe(chartEl);

/**
 * Три алерта на старте, как на макете Default: один выше последней цены,
 * два — у нижней части видимого диапазона. Нижний — с комментарием, чтобы
 * его было видно на линии и тегом над тулбаром; цена задана числом
 * (113,69 ₽ — по просьбе дизайнера, расчётная выходила 113,92 ₽).
 */
function placeInitialAlerts() {
  const { lo, hi } = chart;
  const last = chart.lastPrice();
  const span = hi - lo;
  // не ставим на линию позиции «100»: бейджи на шкале легли бы друг на друга
  const clear = (price) => {
    const gap = span * 0.06;
    const d = price - chart.entryPrice;
    return Math.abs(d) < gap ? chart.entryPrice + Math.sign(d || -1) * gap : price;
  };
  const below = (k) => clear(Math.min(lo + span * k, last - span * 0.05));
  // сроки — случайные на каждый запуск, чтобы видеть разные состояния:
  // [начало, конец] в часах от сейчас — уже действует, ждёт активации,
  // действует несколько дней и скоро кончится
  // новая сессия: один алерт выше рынка — активный (срок уже идёт)
  const list = [
    { price: last + (hi - last) * 0.6, term: [[-48, -1], [48, 144]] },
  ];
  for (const { price, comment, term } of list) {
    chart.alerts.push({ id: ++alertSeq, price: round2(price), paused: false, term: randomTerm(term), ...(comment ? { comment } : {}) });
  }
  chart.invalidate();
}

/** Случайный срок: [от, до] начала и [от, до] конца — в часах от сейчас. */
function randomTerm([[s0, s1], [e0, e1]]) {
  const H = 3600e3;
  const now = Date.now();
  const rnd = (a, b) => a + Math.random() * (b - a);
  const at = (ms) => {
    const d = new Date(ms);
    d.setMinutes(Math.round(d.getMinutes() / 5) * 5, 0, 0);   // по 5 минут, секунды 00
    return d;
  };
  const start = at(now + rnd(s0, s1) * H);
  return { start, end: at(now + rnd(e0, e1) * H) };
}

/* ── Запуск ───────────────────────────────────────────────── */
const standalone =
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
screenEl.classList.toggle('is-standalone', standalone);
// Телефон — установленное приложение или мобильный браузер (палец вместо
// мыши, без наведения): моки статус-бара и Home Indicator прячем, их
// рисуют система и браузер (styles.css, .is-device)
const onDevice = standalone || window.matchMedia('(hover: none) and (pointer: coarse)').matches;
screenEl.classList.toggle('is-device', onDevice);
/* Новая сессия: всё, что прототип запомнил (настройки графика и прочее
   своё в localStorage), сбрасывается, страница перезагружается — позиции,
   заявки, алерты и индикаторы встают как при первом открытии. Вариант
   прототипа и высота клавиатуры — настройки устройства, их не трогаем. */
function newSession() {
  tick();
  try {
    const keep = new Set([VARIANT_KEY, KB_KEY, ROTATE_KEY]);
    for (const k of Object.keys(localStorage)) if (!keep.has(k)) localStorage.removeItem(k);
    sessionStorage.clear();
  } catch { /* без хранилища — просто перезагрузка */ }
  location.reload();
}
for (const b of document.querySelectorAll('[data-new-session]')) b.addEventListener('click', newSession);
// на компьютере экран — в корпусе iPhone 17 (styles.css, .is-frame)
document.documentElement.classList.toggle('is-frame', !onDevice);
applyPanelRadius(screenEl);   // окно палитры и шторка — концентрично углам дисплея
// Android: снизу системная панель навигации без инсета — кнопкам заявки и
// тулбару нужен дополнительный отступ (см. --android-pb в styles.css)
const isAndroid = navigator.userAgentData?.platform === 'Android' || /Android/i.test(navigator.userAgent);
screenEl.classList.toggle('is-android', isAndroid);
chart.android = isAndroid;   // горизонталь: слева 16, а не safe zone 56

tickClock();
setInterval(tickClock, 15000);
chart.resize();
loadSeries();
indUI.addDefaults();
trade.initPositions();
// старт — на счёте, выбранном в переключателе (src/accounts.js)
{ const i = accIndex(accounts.selected?.id); if (i >= 0) trade.setAccount(i); }
placeInitialAlerts();

/* ── Диагностика раскладки ────────────────────────────────── */
/* Открывается по #debug либо удержанием двумя пальцами в любом месте
   экрана — в установленном PWA страница стартует с start_url, и хеш туда
   не долетает, так что жест остаётся единственным способом. Жест повешен
   на весь документ, а не на конкретный элемент, — будет работать и в
   других разделах, если они появятся. */
function layoutRows() {
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;inset:0;pointer-events:none;visibility:hidden;' +
    'padding:env(safe-area-inset-top) env(safe-area-inset-right)' +
    ' env(safe-area-inset-bottom) env(safe-area-inset-left)';
  document.body.appendChild(probe);
  const ins = getComputedStyle(probe);
  const px = (v) => Math.round(parseFloat(v) || 0);
  const insets = [px(ins.paddingTop), px(ins.paddingBottom)];
  probe.remove();

  const h = (sel) => Math.round(document.querySelector(sel).getBoundingClientRect().height);
  const scCs = getComputedStyle(screenEl);
  const build = getComputedStyle(document.documentElement)
    .getPropertyValue('--build').trim().replace(/"/g, '') || '—';
  const vv = window.visualViewport;

  return [
    ['сборка CSS', build],
    ['innerHeight', String(Math.round(innerHeight))],
    ['visualViewport', vv ? String(Math.round(vv.height)) : '—'],
    ['documentElement', String(document.documentElement.clientHeight)],
    ['screen.height', `${screen.height} @${devicePixelRatio}x`],
    ['#screen h / position', `${h('#screen')} / ${scCs.position}`],
    ['safe-area top / bottom', `${insets[0]} / ${insets[1]}`],
    ['standalone / device', `${screenEl.classList.contains('is-standalone')} / ${screenEl.classList.contains('is-device')}`],
    ['android класс', String(screenEl.classList.contains('is-android'))],
    ['display-mode', String(matchMedia('(display-mode: standalone)').matches)],
    ['navigator.standalone', String(navigator.standalone)],
    ['header / chart', `${h('.header')} / ${h('#chart')}`],
    ['range / trade / home', `${h('.rangespan')} / ${h('.tradepanel')} / ${h('.home-indicator')}`],
    ['под кнопками', String(Math.round(
      screenEl.getBoundingClientRect().bottom
      - document.querySelector('.tradepanel__row').getBoundingClientRect().bottom))],
  ];
}

/* ── Варианты прототипа ───────────────────────────────────── */
/* Два варианта прототипа для сравнения. Тулбар: А — Proto 1, Б — Proto 2.
   Менеджер индикаторов: А — отдельная шторка, Б — вкладка «На графике»
   (src/indicators-ui.js). Выбор хранится на устройстве; без хранилища
   (приватный режим) — Б. */
const VARIANTS = { a: 'Вариант А', b: 'Вариант Б' };
const VARIANT_KEY = 'finam-chart:toolbar-variant';

function getVariant() {
  try {
    const v = localStorage.getItem(VARIANT_KEY);
    if (v in VARIANTS) return v;
  } catch { /* хранилище недоступно */ }
  return 'b';
}

function setVariant(v) {
  document.documentElement.dataset.variant = v;   // Chart Panel над графиком
  toolbarEl.dataset.variant = v;
  advSheet.reset();
  try { localStorage.setItem(VARIANT_KEY, v); } catch { /* не сохранится — не страшно */ }
  closePalette();
  closePriceSelect();
  buildPalette(v);
  chart.setVariant(v);
  syncOhlcBar();
  if (isSelecting()) syncToolbar({ animate: false });
  carousel.layout({ remeasure: true });
}

setVariant(getVariant());

let debugBox = null;
/** Ряд кнопок-вариантов для панели диагностики. */
function debugChoice(title, options, get, set) {
  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;gap:8px;align-items:center;margin-top:8px';
  const label = document.createElement('span');
  label.textContent = title;
  label.style.minWidth = '80px';
  bar.appendChild(label);
  const paint = () => {
    for (const b of bar.querySelectorAll('button')) {
      const on = b.dataset.v === get();
      b.style.background = on ? '#FFBA30' : 'rgba(79,79,89,.56)';
      b.style.color = on ? '#1A1A1F' : '#EBEBF2';
    }
  };
  for (const [v, name] of Object.entries(options)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.v = v;
    b.textContent = name;
    b.style.cssText = 'flex:1;padding:8px;border-radius:8px;font:600 13px/16px Inter,sans-serif';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      set(v);
      paint();
    });
    bar.appendChild(b);
  }
  paint();
  return bar;
}
function toggleDebug() {
  if (debugBox) { debugBox.remove(); debugBox = null; return; }
  debugBox = document.createElement('div');
  debugBox.style.cssText =
    'position:fixed;left:8px;right:8px;top:calc(env(safe-area-inset-top,0px) + 8px);' +
    'z-index:99;padding:8px 10px;border-radius:8px;background:rgba(0,0,0,.88);' +
    'color:#EBEBF2;font:500 11px/16px ui-monospace,Menlo,monospace';

  const rows = document.createElement('div');
  rows.style.whiteSpace = 'pre';
  rows.textContent = layoutRows().map(([k, v]) => `${k.padEnd(22)} ${v}`).join('\n');
  debugBox.appendChild(rows);

  // переключатель вариантов — применяется сразу, панель не закрывает
  debugBox.appendChild(debugChoice('Вариант:', VARIANTS, () => toolbarEl.dataset.variant, setVariant));
  // вид блока «Позиция» в шторке позиции (src/trade-form.js, posHead)
  debugBox.appendChild(debugChoice('Позиция:', POS_VIEWS, getPosView, setPosView));

  // тап по плашке мимо кнопок закрывает её
  debugBox.addEventListener('click', toggleDebug);
  document.body.appendChild(debugBox);
}

if (location.hash === '#debug') setTimeout(toggleDebug, 300);

/* Удержание двумя пальцами: оба касания держатся DEBUG_HOLD_MS и почти
   не сдвигаются. Щипок графика пальцы двигает — его жест не перехватывает. */
const DEBUG_HOLD_MS = 600;
const DEBUG_SLOP = 10;       // px — дальше считаем, что это щипок или скролл
const holdTouches = new Map();
let holdTimer = 0;

function cancelHold() {
  clearTimeout(holdTimer);
  holdTimer = 0;
}

document.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return;
  holdTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  cancelHold();
  if (holdTouches.size !== 2) return;
  holdTimer = setTimeout(() => {
    holdTimer = 0;
    if (holdTouches.size !== 2) return;
    tick();
    toggleDebug();
  }, DEBUG_HOLD_MS);
}, true);

document.addEventListener('pointermove', (e) => {
  const t = holdTouches.get(e.pointerId);
  if (t && holdTimer && Math.hypot(e.clientX - t.x, e.clientY - t.y) > DEBUG_SLOP) cancelHold();
}, true);

for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, (e) => {
    if (!holdTouches.delete(e.pointerId)) return;
    cancelHold();
  }, true);
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
