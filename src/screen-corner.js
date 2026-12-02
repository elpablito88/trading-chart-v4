/**
 * Скругление панелей у краёв экрана — концентрично углам дисплея: отступ
 * PANEL_MARGIN одинаковый сбоку и снизу, радиус панели = радиус экрана −
 * отступ, тогда центры дуг совпадают (порт useScreenCornerRadius и
 * KeyboardPanel). Палитра из быстрых настроек (Figma StyleSheet, 3707:20700):
 * отступ 8, радиус 47 — это iPhone 16 (55 − 8).
 *
 * Пишет --panel-r на #screen; в CSS им скруглено окно палитры (у шторок
 * свой радиус 36).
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
const UNKNOWN_IPHONE_RADIUS = 47;   // новый iPhone без кнопки Home, которого нет в таблице
const PANEL_MARGIN = 8;
const MIN_RADIUS = 12;              // прямые углы экрана или слишком малый остаток
const FALLBACK_RADIUS = 54;         // радиус экрана неизвестен — как в превью (iPhone 17: 62 − 8)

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

/**
 * Радиус угла экрана в px, 0 — углы прямые, null — узнать нельзя: во
 * вкладке браузера низ страницы — не низ экрана (там панель Safari), а
 * Android радиус не отдаёт.
 */
export function screenRadius() {
  if (!isStandalone() || !/iPhone|iPod/.test(navigator.userAgent)) return null;
  const w = Math.min(screen.width, screen.height);
  const h = Math.max(screen.width, screen.height);
  const known = IPHONE_RADII[`${w}x${h}@${Math.round(devicePixelRatio)}`];
  if (known !== undefined) return known;
  // без safe area снизу — iPhone с кнопкой Home
  return readSafeAreaBottom() > 0 ? UNKNOWN_IPHONE_RADIUS : 0;
}

/** --panel-r на el; пересчитывается при повороте. */
export function applyPanelRadius(el) {
  const apply = () => {
    const r = screenRadius();
    const panel = r == null ? FALLBACK_RADIUS : r === 0 ? MIN_RADIUS : Math.max(MIN_RADIUS, r - PANEL_MARGIN);
    el.style.setProperty('--panel-r', `${+panel.toFixed(2)}px`);
  };
  apply();
  addEventListener('orientationchange', apply);
}
