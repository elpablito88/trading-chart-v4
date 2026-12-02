/**
 * Цифровая клавиатура iOS для браузера на компьютере (Figma «Новый
 * алерт», iOS keyboard 5582:265034): прототип там смотрят как макет
 * телефона, и при вводе чисел должна выезжать клавиатура, а не ничего.
 * На телефоне (is-device) её нет — там системная.
 *
 * Выезжает снизу экрана, когда фокус в поле с цифровой клавиатурой
 * (inputMode decimal / numeric: цена алерта, параметры индикатора,
 * прозрачность…), уезжает, когда фокус ушёл. Клавиши вставляют символ в
 * поле так же, как набор с клавиатуры (событие input) — работает всё, что
 * на него завязано: знак у смещения цены, цвет по знаку. Фокус клавиши не
 * забирают. Физическая клавиатура компьютера работает как раньше.
 *
 * Раскладка — decimal pad: 1–9 с буквами, внизу запятая без подложки
 * (у decimal pad iOS она слева от 0), 0 и стирание (удержание — повтор).
 * Метрики — из макета: 291 высотой, клавиши 46–47 с радиусом 5, ряды с
 * шагом 53–54, поля 6.
 */

export const KEYPAD_H = 291;

const ROWS = [
  [['1', ''], ['2', 'ABC'], ['3', 'DEF']],
  [['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO']],
  [['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ']],
];
// Delete (32 × 32) — путь из макета
const DELETE_SVG = '<svg width="32" height="32" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">'
  + '<path d="M15.2144 13.5251C14.9215 13.2322 14.9215 12.7574 15.2144 12.4645C15.5073 12.1716 15.9822 12.1716 16.275 12.4645L18.75 14.9394L21.2249 12.4645C21.5177 12.1716 21.9926 12.1716 22.2855 12.4645C22.5784 12.7573 22.5784 13.2322 22.2855 13.5251L19.8105 16L22.2855 18.4749C22.5784 18.7678 22.5784 19.2427 22.2855 19.5355C21.9926 19.8284 21.5177 19.8284 21.2249 19.5355L18.75 17.0607L16.275 19.5355C15.9822 19.8284 15.5073 19.8284 15.2145 19.5355C14.9215 19.2426 14.9215 18.7678 15.2145 18.4749L17.6893 16.0001L15.2144 13.5251Z"/>'
  + '<path fill-rule="evenodd" clip-rule="evenodd" d="M12.1213 8.37866L4.5 16L12.1213 23.6213C12.684 24.184 13.447 24.5 14.2427 24.5H24.5C26.1569 24.5 27.5 23.1569 27.5 21.5V10.5C27.5 8.84314 26.1569 7.5 24.5 7.5H14.2427C13.447 7.5 12.684 7.8161 12.1213 8.37866ZM24.5 23.2H14.2427C13.7917 23.2 13.3594 23.0209 13.0405 22.7021L6.3385 16L13.0405 9.29791C13.3594 8.97913 13.7917 8.79999 14.2427 8.79999H24.5C25.4388 8.79999 26.2 9.5611 26.2 10.5V21.5C26.2 22.4389 25.4388 23.2 24.5 23.2Z"/></svg>';

const REPEAT_DELAY = 400;   // мс — удержание стирания, потом повтор
const REPEAT_EVERY = 80;

const isNumeric = (el) => el instanceof HTMLInputElement && (el.inputMode === 'decimal' || el.inputMode === 'numeric');

/**
 * host — экран (#screen); enabled() — показывать ли (не телефон);
 * onToggle(open) — выехала или уехала (подъём полей над ней — src/app.js).
 */
export function initKeypad({ host, enabled, onToggle }) {
  const el = document.createElement('div');
  el.className = 'keypad';
  el.setAttribute('aria-hidden', 'true');   // для скринридера — обычное поле
  let html = '';
  for (const row of ROWS) {
    for (const [d, l] of row) {
      html += `<button type="button" class="keypad__key" data-key="${d}" tabindex="-1">`
        + `<span class="keypad__digit">${d}</span>${l ? `<span class="keypad__letters">${l}</span>` : ''}</button>`;
    }
  }
  html += '<button type="button" class="keypad__key is-bare" data-key="," tabindex="-1"><span class="keypad__digit">,</span></button>'
    + '<button type="button" class="keypad__key" data-key="0" tabindex="-1"><span class="keypad__digit">0</span></button>'
    + `<button type="button" class="keypad__key is-bare" data-key="del" tabindex="-1">${DELETE_SVG}</button>`
    + '<span class="keypad__dragger"></span>';
  el.innerHTML = html;
  host.append(el);

  let target = null;
  let repeat = 0;

  function type(key) {
    const inp = target;
    if (!inp || document.activeElement !== inp) return;
    const s = inp.selectionStart ?? inp.value.length;
    const e = inp.selectionEnd ?? s;
    if (key === 'del') {
      if (s === e && s === 0) return;
      inp.setRangeText('', s === e ? s - 1 : s, e, 'end');
    } else {
      if (inp.maxLength > 0 && inp.value.length - (e - s) >= inp.maxLength) return;
      inp.setRangeText(key, s, e, 'end');
    }
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // клавиши фокус не забирают: ни касание, ни мышь
  for (const t of ['pointerdown', 'mousedown']) el.addEventListener(t, (e) => { e.preventDefault(); e.stopPropagation(); });
  el.addEventListener('pointerdown', (e) => {
    const key = e.target.closest('.keypad__key');
    if (!key) return;
    key.classList.add('is-down');
    type(key.dataset.key);
    if (key.dataset.key === 'del') {
      clearTimeout(repeat);
      const again = () => { type('del'); repeat = setTimeout(again, REPEAT_EVERY); };
      repeat = setTimeout(again, REPEAT_DELAY);
    }
  });
  const up = () => {
    clearTimeout(repeat);
    for (const k of el.querySelectorAll('.is-down')) k.classList.remove('is-down');
  };
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, up);

  function open(inp) {
    target = inp;
    if (el.classList.contains('is-open')) return;
    el.classList.add('is-open');
    onToggle?.(true);
  }
  function close() {
    target = null;
    up();
    if (!el.classList.contains('is-open')) return;
    el.classList.remove('is-open');
    onToggle?.(false);
  }

  document.addEventListener('focusin', (e) => {
    if (enabled() && isNumeric(e.target)) open(e.target);
  });
  // фокус ушёл — ждём такт: он мог перейти в другое числовое поле
  // (смена режима цены пересобирает поле в фокусе)
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      const a = document.activeElement;
      if (enabled() && isNumeric(a)) target = a;
      else close();
    }, 0);
  });

  return {
    /** Видна ли сейчас (для подъёма полей над ней). */
    isOpen: () => el.classList.contains('is-open'),
    /** Будет ли выезжать вместо системной (не телефон). */
    enabled,
  };
}
