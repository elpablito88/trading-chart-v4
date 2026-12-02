/**
 * Короткий слабый щелчок (haptic), как у UIPickerView при смене строки.
 *
 * Android: Vibration API. iOS Safari её не поддерживает, но с iOS 18 у
 * системного переключателя <input type="checkbox" switch> есть тактильный
 * отклик — щелчок по его label даёт его и при программном клике. На других
 * платформах и в старых iOS вызов просто ничего не делает.
 */

const MIN_GAP = 25;   // мс — чаще щелчки сливаются в жужжание
let last = 0;
let label = null;

function iosSwitch() {
  if (label) return label;
  label = document.createElement('label');
  label.setAttribute('aria-hidden', 'true');
  label.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  input.tabIndex = -1;
  label.appendChild(input);
  document.body.appendChild(label);
  return label;
}

export function tick() {
  const now = performance.now();
  if (now - last < MIN_GAP) return;
  last = now;
  if (navigator.vibrate) {
    // до первого касания браузер вибрацию всё равно блокирует (и пишет ошибку)
    if (navigator.userActivation?.hasBeenActive !== false) navigator.vibrate(6);
    return;
  }
  try { iosSwitch().click(); } catch { /* нет поддержки — молча */ }
}
