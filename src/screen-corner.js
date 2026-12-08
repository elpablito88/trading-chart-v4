/**
 * screen-corner.js — радиус панелей у углов экрана, концентричный углам
 * дисплея. Общий компонент прототипов: одинаковая копия лежит в
 * finam-chart-pwa и sort-filter-demo (src/screen-corner.js), правки —
 * в обе. Правило и реализации для iOS / Android / веба — README
 * finam-chart-pwa, раздел «Адаптивные скругления у углов экрана».
 * Порт хука useScreenCornerRadius и KeyboardPanel.
 *
 * Правило: отступ панели от бокового и нижнего края одинаковый (margin),
 * радиус панели = радиус экрана − отступ, тогда центры дуг совпадают; не
 * меньше min. Углы экрана прямые — min. Радиус экрана неизвестен —
 * fallback 36, как верх шторок: 47 из макетов = 55 − 8 посчитан под
 * iPhone 16 и на другом экране концентричным не будет.
 *
 * Откуда радиус экрана (screenRadius):
 *   - iPhone, установленное PWA — таблица по размеру экрана и DPR;
 *   - Android-обёртка WebView — мост window.AndroidScreen.cornerRadius():
 *     dp (= CSS px), 0 — углы прямые, −1 — неизвестен; узнав радиус позже
 *     загрузки, обёртка шлёт событие screencorner (код обёртки — в README);
 *   - вкладка браузера, Android PWA — неизвестен.
 * Эмулятор с корпусом телефона на компьютере знает свой радиус сам —
 * передайте его опцией screen.
 *
 * API:
 *   screenRadius()             — радиус угла экрана, 0 или null;
 *   panelRadius(opts)          — радиус панели по правилу;
 *   watchPanelRadius(cb, opts) — cb(r) сейчас и при повороте, resize,
 *                                screencorner; возвращает отписку;
 *   applyPanelRadius(el, opts) — пишет радиус в CSS-переменную на el
 *                                (по умолчанию --panel-r).
 * opts: { margin = 8, min = 12, fallback = 36, screen, cssVar = '--panel-r' };
 * screen — радиус экрана числом или функцией вместо screenRadius().
 */

/* Радиусы углов дисплея iPhone в CSS px (= pt). Ключ:
   `${короткая сторона}x${длинная}@${devicePixelRatio}`. Значения
   приблизительные — проверять на устройствах и дополнять. */
const IPHONE_RADII = {
  '375x812@3': 39,     // X, XS, 11 Pro
  '414x896@3': 39,     // XS Max, 11 Pro Max
  '414x896@2': 41.5,   // XR, 11
  '360x780@3': 44,     // 12 mini, 13 mini
  '390x844@3': 47.33,  // 12, 12 Pro, 13, 13 Pro, 14, 16e
  '428x926@3': 53.33,  // 12 Pro Max, 13 Pro Max, 14 Plus
  '393x852@3': 55,     // 14 Pro, 15, 15 Pro, 16
  '430x932@3': 55,     // 14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus
  '402x874@3': 62,     // 16 Pro, 17, 17 Pro
  '440x956@3': 62,     // 16 Pro Max, 17 Pro Max
};
const UNKNOWN_IPHONE_RADIUS = 47;   // радиус экрана нового iPhone без кнопки Home, которого нет в таблице

export const PANEL_MARGIN = 8;      // отступ панели от края экрана в макетах Finam
export const MIN_RADIUS = 12;       // прямые углы экрана или слишком малый остаток
export const FALLBACK_RADIUS = 36;  // радиус экрана неизвестен — как верх шторок

function readSafeAreaBottom() {
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding-bottom:env(safe-area-inset-bottom,0px)';
  document.body.appendChild(el);
  const v = parseFloat(getComputedStyle(el).paddingBottom) || 0;
  el.remove();
  return v;
}

const isStandalone = () => matchMedia('(display-mode: standalone)').matches
  || matchMedia('(display-mode: fullscreen)').matches
  || navigator.standalone === true;

/** Радиус от Android-обёртки: число ≥ 0 или null, если моста нет или
 *  радиус ещё неизвестен. */
function androidRadius() {
  try {
    const r = Number(window.AndroidScreen?.cornerRadius?.());
    return Number.isFinite(r) && r >= 0 ? r : null;
  } catch {
    return null;
  }
}

/**
 * Радиус угла экрана в px, 0 — углы прямые, null — узнать нельзя: во
 * вкладке браузера низ страницы — не низ экрана (там панель Safari), а
 * Android радиус браузеру не отдаёт — только нативная обёртка.
 */
export function screenRadius() {
  // обёртка WebView — не «установленное PWA», но страница в ней во весь
  // экран, и радиус она знает точно
  if (window.AndroidScreen) return androidRadius();
  if (!isStandalone() || !/iPhone|iPod/.test(navigator.userAgent)) return null;
  const w = Math.min(screen.width, screen.height);
  const h = Math.max(screen.width, screen.height);
  const known = IPHONE_RADII[`${w}x${h}@${Math.round(devicePixelRatio)}`];
  if (known !== undefined) return known;
  // без safe area снизу — iPhone с кнопкой Home
  return readSafeAreaBottom() > 0 ? UNKNOWN_IPHONE_RADIUS : 0;
}

/** Радиус панели у угла экрана по правилу, px. */
export function panelRadius({ margin = PANEL_MARGIN, min = MIN_RADIUS, fallback = FALLBACK_RADIUS, screen: s } = {}) {
  const r = s === undefined ? screenRadius() : typeof s === 'function' ? s() : s;
  const panel = r == null ? fallback : r === 0 ? min : Math.max(min, r - margin);
  return +panel.toFixed(2);
}

/** cb(радиус панели) сразу и при каждом изменении; возвращает отписку. */
export function watchPanelRadius(cb, opts) {
  let last;
  const update = () => {
    const r = panelRadius(opts);
    if (r !== last) cb((last = r));
  };
  update();
  const events = ['orientationchange', 'resize', 'screencorner'];
  for (const e of events) addEventListener(e, update);
  return () => { for (const e of events) removeEventListener(e, update); };
}

/** Радиус панели в CSS-переменную на el (по умолчанию --panel-r). */
export function applyPanelRadius(el, { cssVar = '--panel-r', ...opts } = {}) {
  return watchPanelRadius((r) => el.style.setProperty(cssVar, `${r}px`), opts);
}
