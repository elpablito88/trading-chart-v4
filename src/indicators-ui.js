/**
 * Индикаторы: шторка «Добавить индикатор», менеджер и снекбар. Менеджер —
 * в двух вариантах прототипа (переключаются в панели диагностики):
 *
 * А — отдельная шторка «Индикаторы»: fx открывает её, если на графике есть
 * индикаторы, иначе каталог; «Добавить индикатор» внизу ведёт в каталог,
 * «Очистить график» закрывает шторку.
 *
 * Б — первая вкладка каталога «На графике» (Figma Variant 2, 2699:201701):
 * fx всегда открывает «Избранное» — с ним чаще приходят добавлять, а
 * настроить индикатор можно и с графика (тулбар выделения). Вкладка есть,
 * только пока на графике есть индикаторы; пустой её не показываем. Убрали
 * последний (свайпом или «Очистить») — лента вкладок уезжает влево вместе с
 * вкладкой, и пользователь оказывается на «Избранном». «Вернуть» в снекбаре
 * проигрывает это обратно.
 *
 * Каталог (src/catalog.js, спецификация — docs/indicators/indicators-spec.md):
 * вкладки «Избранное» (шаблоны + избранные) и «Все индикаторы» (секции по
 * основному фильтру или плоский список выбранного фильтра). Поиск сквозной —
 * по названию, описанию и ID всего каталога, независимо от вкладки и фильтра.
 * Тап по ячейке добавляет индикатор, закрывает шторку и выделяет его на
 * графике с открытым тулбаром. Индикаторы отдельной панели (RSI, MACD…)
 * пока не рисуются — тап по ним только сообщает об этом.
 *
 * Избранное, свои и удалённые шаблоны живут только до перезапуска: прототип
 * каждый раз открывается с умолчаниями из макета — три шаблона и избранное
 * SMA, EMA, BB, RSI, MACD.
 */
import { CATALOG, FILTERS } from './catalog.js';
import { makeIndicator, lineStyles, initialColors } from './chart.js';
import { OVERLAYS, SETTINGS } from './indicators.js';
import { ctxMenu, menuList, openCtxMenu, closeCtxMenu } from './menu.js';

const byId = new Map(CATALOG.map((x) => [x.id, x]));
const collator = new Intl.Collator('en');
const sortByTitle = (list) => [...list].sort((a, b) => collator.compare(a.title, b.title));

/* Избранное по умолчанию и шаблоны — как в макете (Indicator.Select.Mobile).
   У третьего шаблона в макете имя-заглушка «Имя шаблона» — назван по составу.
   Элемент шаблона — id из каталога или { cat, params, color, opacity }:
   сохранённый с графика шаблон помнит параметры, цвет и прозрачность каждой
   линии; у стандартных цвет не задан — берётся следующий свободный. */
/** Параметры в строке менеджера — только настраиваемые («20, 2, CLOSE»);
    у фракталов и уровней полей нет — скобок тоже. */
const paramsText = (d) => d.params.filter((_, i) => SETTINGS[d.cat]?.fields?.[i] !== null).join(', ').toUpperCase();
const DEFAULT_FAVS = ['SMA', 'EMA', 'BB', 'RSI', 'MACD'];
const ma = (cat, p) => ({ cat, params: [p, 0, 'Close'] });
const DEFAULT_TEMPLATES = [
  { id: 'tpl-ma', name: 'Мувинги', items: [ma('SMA', 7), ma('SMA', 14), ma('SMA', 28), ma('EMA', 7), ma('EMA', 14), ma('EMA', 28)] },
  { id: 'tpl-trail', name: 'Трейлинги', items: ['HIGH_LOW_TS', 'SAR', 'LRC_TS'] },
  { id: 'tpl-reg', name: 'Регрессия', items: ['LINEAR_REG', 'QUADRATIC_REG'] },
];
/* Цвета новых индикаторов — по кругу из палитры варианта Б, пропуская занятые */
const COLORS = ['#007BE3', '#9940F7', '#E39A29', '#05A60A', '#DB393D', '#4199F9', '#B47AFF', '#D6BC0F', '#F7605E', '#6ED145'];

// раньше избранное и шаблоны хранились тут — подчищаем, чтобы не копились
try { for (const k of ['fc.ind.favs', 'fc.ind.templates', 'fc.ind.tplHidden']) localStorage.removeItem(k); } catch { /* нет хранилища */ }

const MORE_16 = '<svg width="16" height="16" viewBox="0 0 16 16" fill="#A4A4B2" aria-hidden="true"><path d="M8 11a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm0-4a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm0-4a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/></svg>';
/* Удаление ячейки (как UITableView): красная кнопка растёт на всю строку,
   содержимое уходит влево, строка схлопывается. Уход вкладки «На графике» —
   сдвиг ленты на ширину экрана. */
const ROW_REMOVE_MS = 280;
const TAB_SLIDE_MS = 380;
const TAB_SWIPE_MS = 260;   // доводка ленты после смахивания вкладок
const SLIDE_EASE = 'cubic-bezier(.3, 0, .2, 1)';
const ROW_EASE = 'cubic-bezier(.4, 0, .2, 1)';
// Удаление карточки шаблона в каталоге — как удаление в карусели тулбара
// (src/carousel.js, T_DEL_OUT / T_DEL_IN): сначала карточка сжимается до
// 0,8 и гаснет, потом соседи съезжают на её место — 400 в сумме
const CARD_OUT_MS = 160;
const CARD_IN_MS = 240;

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function initIndicatorsUI({ chart, ICONS, openSheet, closeSheet, selectIndicator, deselect, syncSelection, tick, getTf, openSettings, hintGrabber }) {
  const $ = (sel) => document.querySelector(sel);
  const addSheet = $('#addIndSheet');
  const mgrSheet = $('#mgrIndSheet');
  const chartPaneEl = $('#indChartPane');
  const trackEl = addSheet.querySelector('.indpager__track');
  const chartTabEl = $('#indTabChart');
  const footEl = addSheet.querySelector('.indfoot');
  const addPanelEl = addSheet.querySelector('.sheet__panel');
  const addHomeEl = addSheet.querySelector('.sheet__panel > .charttb__home');
  const searchEl = $('#indSearch');
  const clearEl = $('#indSearchClear');
  const bodyEl = $('#addIndBody');
  const snackEl = $('#snackbar');
  const isA = () => document.documentElement.dataset.variant === 'a';
  // менеджер в двух местах: вкладка «На графике» (Б) и своя шторка (А)
  const [paneMgr, sheetMgr] = [chartPaneEl, mgrSheet].map((root) => {
    const m = {};
    for (const el of root.querySelectorAll('[data-mgr]')) m[el.dataset.mgr] = el;
    return m;
  });

  let favs = [...DEFAULT_FAVS];
  // шаблоны: стандартные из макета + созданные; правятся в памяти до перезапуска
  let templates = DEFAULT_TEMPLATES.map((t) => ({ ...t, items: [...t.items] }));
  const allTemplates = () => templates;
  let tab = 'fav';
  let filter = null;
  let searching = false;      // режим поиска: навбар и табы спрятаны
  let beforeSearch = null;    // вкладка и фильтр, к которым вернёт «Отмена»
  let uid = 0;
  /* Видимость — только свой глаз (d.hidden). «Скрыть все» / «Показать все» —
     массовое действие над всеми глазами, без памяти о прежнем наборе.
     Переключатель «Отображать индикаторы» ничего не хранит: выключен, когда
     скрыты все. Новый индикатор добавляется видимым — переключатель сам
     встаёт во «вкл», остальные остаются скрытыми. */
  const allHidden = () => chart.indicators.length > 0 && chart.indicators.every((d) => d.hidden);
  const setAllHidden = (hidden) => { for (const d of chart.indicators) d.hidden = hidden; };
  let sliding = false;         // идёт сдвиг ленты вкладок

  /* ── Снекбар ── */
  /* Snackbar с кнопкой (Figma 218:29369, Right frame → Button Alternative):
     action = { label, run } — кнопка справа, снекбар держится дольше.
     dismissible — с кнопкой, но уходит от касания тулбара, как без неё
     («Алерт удалён» / «Индикатор удалён»: дальше уже работают с соседом),
     и держится короче. */
  let snackTimer = 0;
  /* Snackbar дизайн-системы (Ui.Informing → Snackbar v1.0.0): Type=Success —
     bg/inverse, иконка info-mark.circle; Type=Danger — bg/negative, иконка
     exclamation-mark.circle, для ошибок (danger: true). Иконка 20 в Snackbar
     Message (px 12, py 4), текст Body 14 в Message (p 8), справа Button
     Alternative S в Right frame (p 4). */
  const SNACK_ICON = {
    info: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" fill="currentColor" d="M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm0 1.333a8.333 8.333 0 1 0 0-16.666 8.333 8.333 0 0 0 0 16.666Z"/><path fill="currentColor" d="M11 6.1c0 .59-.462 1.069-1.068 1.069-.59 0-1.069-.479-1.069-1.069 0-.606.48-1.076 1.069-1.076.606 0 1.068.47 1.068 1.076ZM11.863 14.432h-3.29a.592.592 0 0 1-.607-.598c0-.325.274-.581.607-.581h.991V9.664h-.846a.585.585 0 0 1-.607-.598c0-.325.265-.581.607-.581h1.53c.418 0 .649.299.649.752v4.016h.966c.341 0 .615.256.615.581 0 .35-.274.598-.615.598Z"/></svg>',
    danger: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" fill="currentColor" d="M18.333 10a8.333 8.333 0 1 1-16.666 0 8.333 8.333 0 0 1 16.666 0ZM17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z"/><path fill="currentColor" d="M10.009 11.343c.401 0 .632-.231.649-.667l.111-4.144c.017-.427-.325-.752-.769-.752-.461 0-.786.316-.769.752l.111 4.144c.009.427.24.667.667.667ZM10.009 13.983c.478 0 .897-.367.897-.854 0-.487-.41-.855-.897-.855-.496 0-.906.376-.906.855 0 .478.418.854.906.854Z"/></svg>',
  };
  function snackbar(text, action = null, { dismissible = false, danger = false } = {}) {
    // над нижней панелью: тулбар выделения, если открыт, иначе период (в
    // fullscreen периода нет — нижний тулбар fullscreen); при
    // открытой шторке «Добавить индикатор» — над её футером, при
    // расширенных настройках — так же внизу, над их Action bar (сама шторка
    // — это тулбар, над ним снекбар улетал бы к её верху)
    const screen = $('#screen').getBoundingClientRect();
    const tb = $('#chartToolbar');
    // горизонтальный: тулбары — колонкой справа, снизу только шкала времени —
    // снекбар над ней: Timeline 32 + 8 (якорь 28, ниже прибавится 12)
    const land = $('#screen').classList.contains('is-landscape');
    const anchor = land ? screen.bottom - 28 : addSheet.classList.contains('is-open')
      ? addSheet.querySelector(footEl.classList.contains('is-off') ? '.sheet__panel > .charttb__home' : '.indfoot').getBoundingClientRect().top
      : tb.classList.contains('is-sheet') ? tb.querySelector('.advfoot').getBoundingClientRect().top
        : tb.classList.contains('is-open') ? screen.bottom - tb.offsetHeight
          : ['.rangespan', '#fsTb', '#fsBar'].map((s) => $(s)).find((el) => el.offsetParent)?.getBoundingClientRect().top ?? screen.bottom - 120;
    snackEl.style.setProperty('--snack-bottom', `${Math.round(screen.bottom - anchor + 12)}px`);
    snackEl.classList.toggle('is-danger', danger);
    snackEl.innerHTML = `<span class="snackbar__msg"><span class="snackbar__icon">${SNACK_ICON[danger ? 'danger' : 'info']}</span><span class="snackbar__text">${esc(text)}</span></span>`
      + (action ? `<button class="snackbar__btn" type="button">${esc(action.label)}</button>` : '');
    snackEl.classList.toggle('has-action', !!action);
    // держится до таймера (отмену не отнимаем) — только с кнопкой и не dismissible
    snackEl.classList.toggle('is-sticky', !!action && !dismissible);
    const hide = () => snackEl.classList.remove('is-open');
    if (action) snackEl.querySelector('button').onclick = () => { clearTimeout(snackTimer); hide(); action.run(); };
    snackEl.classList.add('is-open');
    clearTimeout(snackTimer);
    snackTimer = setTimeout(hide, action && !dismissible ? 4000 : action ? 3000 : 2400);
  }
  /* Убрать снекбар раньше таймера — работа ушла дальше (касание тулбара).
     С кнопкой («Вернуть») — держится до таймера: отмену не отнимаем;
     кроме dismissible (удаление одного — следом уже правят соседа). */
  function dismissSnackbar() {
    if (!snackEl.classList.contains('is-open') || snackEl.classList.contains('is-sticky')) return;
    clearTimeout(snackTimer);
    snackEl.classList.remove('is-open');
  }

  /* ── Добавление ── */
  function nextColor() {
    const used = new Set(chart.indicators.map((d) => d.color.toUpperCase()));
    return COLORS.find((c) => !used.has(c)) ?? COLORS[chart.indicators.length % COLORS.length];
  }
  function addToChart(cat, params, color, opacity) {
    // цвет не задан (каталог, стандартный шаблон) — по умолчанию: у
    // многоцветных пресет палитры по ролям линий, у роста / падения — их
    // цвета, иначе следующий свободный
    const init = color ? { color, palette: null } : initialColors(cat, nextColor, chart.indicators);
    const d = makeIndicator({ id: `ind-${cat.toLowerCase()}-${++uid}`, cat, params, ...init });
    if (opacity != null) d.opacity = opacity;
    chart.indicators.push(d);
    chart.computeIndicator(d);
    return d;
  }
  function addFromCatalog(id) {
    const item = byId.get(id);
    // индикаторы отдельной панели — по мере готовности (SubChart, src/sub-chart.js)
    if (!OVERLAYS[id]) {
      snackbar(item.pane ? 'Индикаторы в отдельной панели появятся позже' : 'Этот индикатор появится позже');
      return;
    }
    tick();
    const first = !chart.indicators.length;
    const d = addToChart(id);
    closeSheet(addSheet);
    closeSheet(mgrSheet);
    selectIndicator(d.id);
    // первый индикатор на пустом графике — подсказать, что тулбар тянется
    if (first) hintGrabber?.();
    snackbar('Индикатор добавлен на график');
  }
  const tplItem = (it) => (typeof it === 'string' ? { cat: it } : it);
  function addTemplate(tpl) {
    const items = tpl.items.map(tplItem).filter((it) => OVERLAYS[it.cat]);
    if (!items.length) return;
    tick();
    const first = !chart.indicators.length;
    let last = null;
    for (const it of items) last = addToChart(it.cat, it.params && [...it.params], it.color, it.opacity);
    closeSheet(addSheet);
    closeSheet(mgrSheet);
    selectIndicator(last.id);
    if (first) hintGrabber?.();
    snackbar(`Шаблон «${tpl.name}» добавлен на график`);
  }

  /* ── Каталог ── */
  const star = (id) => (favs.includes(id) ? ICONS['star-filled'] : ICONS.star);
  // в избранном — короткое имя (SMA, BB, RSI — как в макете), в остальных
  // списках — полное название
  const cell = (x, short = false) => `
    <div class="indcell" role="button" tabindex="0" data-add="${x.id}">
      <span class="indcell__label">
        <span class="indcell__title"><b>${esc(short ? x.tag : x.title)}</b>${x.pane ? '<span class="indtag">Sub Chart</span>' : ''}</span>
        <span class="indcell__desc">${esc(x.desc)}</span>
      </span>
      <button class="indcell__star" type="button" data-fav="${x.id}" aria-label="${favs.includes(x.id) ? 'Убрать из избранного' : 'В избранное'}">${star(x.id)}</button>
    </div>`;
  const list = (items, short = false) => `<div class="indlist">${items.map((x) => cell(x, short)).join('')}</div>`;
  // тег — tag справочника, у скользящих с периодом (SMA7, EMA14, Trail ATR)
  const tagOf = (it) => {
    const { cat, params } = tplItem(it);
    if (!OVERLAYS[cat]) return byId.get(cat)?.tag ?? cat;
    return chart.indicatorTag(makeIndicator({ id: '', cat, params, color: '' }));
  };
  const card = (t) => `
    <div class="indcard" role="button" tabindex="0" data-tpl="${t.id}">
      <span class="indcard__head"><span class="indcard__name">${esc(t.name)}</span><button class="indcard__more" type="button" data-tpl-more aria-label="Действия с шаблоном">${MORE_16}</button></span>
      <span class="indcard__tags">${t.items.map((id) => `<span class="indtag">${esc(tagOf(id))}</span>`).join('')}</span>
    </div>`;

  function search(q) {
    const s = q.trim().toLowerCase();
    return sortByTitle(CATALOG.filter((x) => x.title.toLowerCase().includes(s)
      || x.desc.toLowerCase().includes(s) || x.id.toLowerCase().includes(s) || x.tag.toLowerCase().includes(s)));
  }

  const chipsHtml = () => `<div class="indchips" data-hscroll>${[{ id: null, label: 'Все' }, ...FILTERS]
    .map((f) => `<button class="indchip${f.id === filter ? ' is-active' : ''}" type="button" data-filter="${f.id ?? ''}">${f.label}</button>`).join('')}</div>`;

  // Активная вкладка; на узком экране лента вкладок прокручивается (одна
  // строка) — подкручиваем, чтобы выбранная была видна целиком
  function markTab(name) {
    const bar = addSheet.querySelector('.indtabs');
    for (const b of bar.querySelectorAll('.indtabs__tab')) {
      const on = b.dataset.tab === name;
      b.classList.toggle('is-active', on);
      if (!on || bar.scrollWidth <= bar.clientWidth) continue;
      const left = b.offsetLeft;   // offsetParent вкладки — сама лента (position: relative)
      const to = Math.min(Math.max(bar.scrollLeft, left + b.offsetWidth - bar.clientWidth), left);
      if (to !== bar.scrollLeft) bar.scrollTo({ left: to, behavior: 'smooth' });
    }
  }

  function renderCatalog() {
    markTab(tab);
    // «На графике» — своя панель с футером; в поиске — всегда каталог
    const onChart = tab === 'chart' && !searching;
    // справка — только на «Избранном»
    const help = tab === 'fav' && !searching;
    footEl.classList.toggle('is-off', !help);
    addPanelEl.classList.toggle('has-help', help);
    if (!sliding) {
      bodyEl.hidden = onChart;
      chartPaneEl.hidden = !onChart;
    }
    if (onChart) return;
    clearEl.hidden = !searchEl.value;
    const chipsLeft = bodyEl.querySelector('.indchips')?.scrollLeft ?? 0;
    bodyEl.innerHTML = catalogHtml(tab);
    // лента фильтров не прыгает в начало после выбора
    const chips = bodyEl.querySelector('.indchips');
    if (chips) chips.scrollLeft = chipsLeft;
    placeFoot();
  }

  /* Горизонтальный режим: футер не прибит к низу, а идёт за списком —
     переезжает в конец тела каталога (innerHTML его оттуда выкидывает,
     поэтому ставим заново после каждой отрисовки); в портрете — обратно
     поверх списка, над Home Indicator */
  function placeFoot() {
    if ($('#screen').classList.contains('is-landscape')) {
      if (bodyEl.lastElementChild !== footEl) bodyEl.append(footEl);
    } else if (footEl.parentElement !== addPanelEl) addHomeEl.before(footEl);
  }

  // содержимое каталога для вкладки t — и для своей панели, и для соседней,
  // которую подставляет смахивание
  function catalogHtml(t) {
    const q = searchEl.value.trim();
    let html = '';
    if (q) {
      // поиск сквозной — по всему каталогу; фильтр сужает найденное
      const found = search(q).filter((x) => !filter || x.filters.includes(filter));
      html = chipsHtml() + (found.length ? list(found) : '<div class="indempty">Ничего не найдено</div>');
    } else if (t === 'fav' && !searching) {
      const templates = allTemplates();
      const items = favs.map((id) => byId.get(id)).filter(Boolean);
      html = `<div class="indcards" data-hscroll>${templates.map(card).join('')}</div>`
        + (items.length ? list(items, true) : '<div class="indempty">Отметьте звёздочкой индикаторы во вкладке «Все индикаторы»</div>');
    } else {
      // «Все индикаторы»; в поиске с пустым полем — тот же полный список
      html = chipsHtml();
      if (filter) {
        html += list(sortByTitle(CATALOG.filter((x) => x.filters.includes(filter))));
      } else {
        for (const f of FILTERS) {
          const items = sortByTitle(CATALOG.filter((x) => x.primary === f.id));
          if (items.length) html += `<section><div class="indsection__title">${f.label}</div>${list(items)}</section>`;
        }
      }
    }
    return html;
  }

  function openCatalog({ fresh = true } = {}) {
    closeTplMenu();
    if (fresh) { searchEl.value = ''; tab = 'fav'; filter = null; setSearching(false); }
    chartTabEl.hidden = isA() || !chart.indicators.length;
    if (chartTabEl.hidden && tab === 'chart') tab = 'fav';
    renderManager();
    renderCatalog();
    bodyEl.scrollTop = 0;
    paneMgr.body.scrollTop = 0;
    openSheet(addSheet);
  }

  /* Поиск (Figma Add indicator / Search, 2632:195879). Фокус в поле включает
     режим поиска: навбар уезжает, поле встаёт на его место, табы прячутся,
     справа «Отмена». Выход — только «Отменой» или закрытием шторки: кнопка
     поиска на клавиатуре и прокрутка списка лишь убирают клавиатуру. */
  const addPanel = addSheet.querySelector('.sheet__panel');
  function setSearching(on) {
    if (searching === on) return;
    searching = on;
    addPanel.classList.toggle('is-search', on);
  }
  searchEl.addEventListener('focus', () => {
    if (searching) return;
    beforeSearch = { tab, filter };
    filter = null;            // поиск начинается по всему каталогу
    setSearching(true);
    renderCatalog();
    bodyEl.scrollTop = 0;
  });
  searchEl.addEventListener('input', () => { renderCatalog(); bodyEl.scrollTop = 0; });
  searchEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') searchEl.blur(); });
  // крестик не забирает фокус — клавиатура остаётся
  clearEl.addEventListener('pointerdown', (e) => e.preventDefault());
  clearEl.addEventListener('click', (e) => {
    e.preventDefault();
    searchEl.value = '';
    renderCatalog();
    bodyEl.scrollTop = 0;
    searchEl.focus({ preventScroll: true });
  });
  function exitSearch() {
    if (!searching) return;
    searchEl.value = '';
    searchEl.blur();
    ({ tab, filter } = beforeSearch ?? { tab, filter: null });
    setSearching(false);
    renderCatalog();
    bodyEl.scrollTop = 0;
  }
  $('#indSearchCancel').addEventListener('click', exitSearch);
  // прокрутка списка убирает клавиатуру, как keyboardDismissMode в iOS
  let dragY = null;
  bodyEl.addEventListener('touchstart', (e) => { dragY = e.touches[0].clientY; }, { passive: true });
  bodyEl.addEventListener('touchmove', (e) => {
    if (dragY !== null && document.activeElement === searchEl && Math.abs(e.touches[0].clientY - dragY) > 8) searchEl.blur();
  }, { passive: true });
  // шторку закрыли (крестик, подложка, свайп) — поиск сбрасывается
  new MutationObserver(() => {
    if (!addSheet.classList.contains('is-open') && searching) exitSearch();
  }).observe(addSheet, { attributes: true, attributeFilter: ['class'] });

  /* Pressed у карточек шаблонов. Класс, а не :active: на iOS :active
     срабатывает с задержкой и не всегда. Прокрутка ленты отменяет касание
     (pointercancel) — карточка сразу возвращается. */
  let pressed = null;
  let lp = null;              // долгое нажатие на карточку: { timer, x, y }
  let swallowClick = false;   // клик после долгого нажатия — не добавление шаблона
  const LONG_PRESS = 300;     // мс без сдвига больше 8 px — как у легенды и корзины
  const release = () => {
    pressed?.classList.remove('is-pressed');
    pressed = null;
    if (lp) { clearTimeout(lp.timer); lp = null; }
  };
  bodyEl.addEventListener('pointerdown', (e) => {
    swallowClick = false;
    if (e.target.closest('[data-tpl-more]')) return;
    pressed = e.target.closest('.indcard');
    if (!pressed) return;
    pressed.classList.add('is-pressed');
    const cardEl = pressed;
    lp = {
      x: e.clientX,
      y: e.clientY,
      timer: setTimeout(() => {
        lp = null;
        release();
        swallowClick = true;
        tick();
        openTplMenu(cardEl);
      }, LONG_PRESS),
    };
  });
  bodyEl.addEventListener('pointermove', (e) => {
    if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 8) release();
  });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) bodyEl.addEventListener(t, release);
  bodyEl.addEventListener('scroll', release, true);

  /* Контекстное меню шаблона (Figma Template - context menu, 2555:170372):
     ⋮ на карточке или долгое нажатие. Остальное в шторке гаснет на 50 %
     (подложка bg/base/tertiary 50 % поверх), карточка подсвечена
     bg/base/active и остаётся над подложкой. Работает пока только «Удалить». */
  const panelEl = addSheet.querySelector('.sheet__panel');
  panelEl.insertAdjacentHTML('beforeend', '<div class="tplscrim"></div>');
  const scrimEl = panelEl.querySelector('.tplscrim');
  const menuEl = ctxMenu('tplmenu');
  menuList(menuEl).innerHTML = `
    <button type="button" role="menuitem" data-menu="rename">${ICONS.pencil}<span>Переименовать</span></button>
    <button type="button" role="menuitem" data-menu="setup">${ICONS['slider-horizontal']}<span>Настроить</span></button>
    <button type="button" role="menuitem" class="is-danger" data-menu="delete">${ICONS.trash}<span>Удалить</span></button>`;
  panelEl.append(menuEl);
  let menuCard = null;
  function openTplMenu(cardEl) {
    closeTplMenu();
    menuCard = cardEl;
    cardEl.classList.add('is-menu');
    panelEl.classList.add('is-menu');
    // под карточкой в 8, левым краем по ней; не влезает вниз — над ней
    openCtxMenu(menuEl, { from: cardEl.getBoundingClientRect(), direction: 'bottom', anchor: 'start' });
  }
  function closeTplMenu() {
    closeCtxMenu(menuEl);
    panelEl.classList.remove('is-menu');
    menuCard?.classList.remove('is-menu');
    menuCard = null;
  }
  scrimEl.addEventListener('click', closeTplMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menuCard) closeTplMenu(); });
  menuEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-menu]');
    if (!b || !menuCard) return;
    const id = menuCard.dataset.tpl;
    const tpl = allTemplates().find((x) => x.id === id);
    closeTplMenu();
    if (b.dataset.menu === 'rename') {
      openTplSheet('rename', id);
      return;
    }
    if (b.dataset.menu !== 'delete') {
      snackbar('Это действие появится позже');
      return;
    }
    tick();
    deleteTemplate(id);
    snackbar(`Шаблон «${tpl?.name ?? ''}» удалён`);
  });
  addSheet.querySelector('.indtabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b || b.dataset.tab === tab) return;
    tab = b.dataset.tab;
    renderCatalog();
    bodyEl.scrollTop = 0;
    paneMgr.body.scrollTop = 0;
  });
  bodyEl.addEventListener('click', (e) => {
    const fav = e.target.closest('[data-fav]');
    if (fav) {
      const id = fav.dataset.fav;
      favs = favs.includes(id) ? favs.filter((x) => x !== id) : [...favs, id];
      tick();
      renderCatalog();
      return;
    }
    const chip = e.target.closest('[data-filter]');
    if (chip) {
      // повторный тап по активному фильтру возвращает «Все»
      const id = chip.dataset.filter || null;
      filter = id === filter ? null : id;
      renderCatalog();
      bodyEl.scrollTop = 0;
      return;
    }
    const more = e.target.closest('[data-tpl-more]');
    if (more) {
      tick();
      openTplMenu(more.closest('.indcard'));
      return;
    }
    const tpl = e.target.closest('[data-tpl]');
    if (tpl) {
      if (swallowClick) { swallowClick = false; return; }
      const t = allTemplates().find((x) => x.id === tpl.dataset.tpl);
      if (t) addTemplate(t);
      return;
    }
    const c = e.target.closest('[data-add]');
    if (c) addFromCatalog(c.dataset.add);
  });

  /* ── Менеджер: вкладка «На графике» (Б; Variant 2, 2688:200295) и
     шторка «Индикаторы» (А). Список у них общий, рисуем в оба. ── */
  // кружок цвета — по линиям, как иконка цвета в тулбаре (colorIcon):
  // один цвет — заливка, разные — вертикальный градиент сверху вниз
  function dotFill(d) {
    const colors = lineStyles(d).map((st) => st.color);
    return new Set(colors.map((c) => c.toUpperCase())).size > 1
      ? `linear-gradient(180deg, ${colors.join(', ')})`
      : colors[0];
  }
  function renderManager() {
    const html = chart.indicators.map((d) => `
      <div class="mgrcell${d.hidden ? ' is-hidden' : ''}" data-id="${d.id}">
        <div class="mgrcell__acts">
          <button class="mgrcell__act is-copy" type="button" data-act="copy" aria-label="Дублировать">${ICONS.copy}</button>
          <button class="mgrcell__act is-delete" type="button" data-act="remove" aria-label="Удалить">${ICONS.trash}</button>
        </div>
        <div class="mgrcell__main">
          <span class="mgrcell__dot"><i style="background:${dotFill(d)}"></i></span>
          <span class="mgrcell__wrap">
            <span class="mgrcell__label">
              <span class="mgrcell__title">${esc(byId.get(d.cat)?.title ?? d.kind)}</span>
              ${paramsText(d) ? `<span class="mgrcell__params">(${esc(paramsText(d))})</span>` : ''}
            </span>
            <button class="mgrcell__eye" type="button" data-act="eye" aria-label="${d.hidden ? 'Показать' : 'Скрыть'}">${ICONS[d.hidden ? 'eye-slash' : 'eye']}</button>
          </span>
        </div>
      </div>`).join('');
    for (const m of [paneMgr, sheetMgr]) {
      m.show.checked = !allHidden();
      m.list.innerHTML = html;
    }
    sheetMgr.subtitle.innerHTML = `GAZP<i></i>${esc(getTf())}`;
    sheetMgr.clear.disabled = !chart.indicators.length;
    sheetMgr.tpl.hidden = !chart.indicators.length;
  }

  function openManager() {
    renderManager();
    sheetMgr.body.scrollTop = 0;
    openSheet(mgrSheet);
  }

  // render: false — список не перерисовываем, пока лента уезжает
  function changed({ render = true } = {}) {
    // выделенный индикатор мог исчезнуть — тулбар без него не нужен
    if (chart.selectedIndicatorId && !chart.indicators.some((d) => d.id === chart.selectedIndicatorId)) deselect();
    syncSelection();   // глаз в тулбаре и карусели — за видимостью
    chart.invalidate();
    if (render) renderManager();
  }

  /* Уход и возврат вкладки «На графике». Лента [На графике | каталог]
     сдвигается на ширину шторки, а полоса табов — на ширину вкладки с
     отступом 24: «Избранное» встаёт на её место в том же темпе, и видно,
     что вкладка свернулась, а не экран сменился. show — обратный ход. */
  function slideChartTab(show) {
    if (sliding || searching) return Promise.resolve();
    sliding = true;
    tab = 'fav';
    renderCatalog();                       // каталог за кадром должен быть готов
    chartTabEl.hidden = false;
    chartPaneEl.hidden = false;
    bodyEl.hidden = false;
    bodyEl.scrollTop = 0;
    const shift = chartTabEl.offsetWidth + 24;
    const ease = `${TAB_SLIDE_MS}ms ${SLIDE_EASE}`;
    const from = show ? 1 : 0;
    const set = (k) => {
      trackEl.style.transform = k ? 'translateX(-100%)' : '';
      chartTabEl.style.marginLeft = k ? `${-shift}px` : '';
    };
    trackEl.style.transition = chartTabEl.style.transition = 'none';
    set(from);
    markTab(show ? 'chart' : 'fav');
    trackEl.getBoundingClientRect();       // фиксируем старт до перехода
    trackEl.style.transition = `transform ${ease}`;
    chartTabEl.style.transition = `margin-left ${ease}`;
    set(1 - from);
    return new Promise((done) => setTimeout(() => {
      trackEl.style.transition = chartTabEl.style.transition = '';
      set(0);
      sliding = false;
      tab = show ? 'chart' : 'fav';
      chartTabEl.hidden = !show;
      renderCatalog();
      done();
    }, TAB_SLIDE_MS));
  }

  /* Смена вкладок смахиванием. Соседняя вкладка встаёт в ленту рядом с
     текущей, и лента едет за пальцем: «На графике» — своя панель,
     «Избранное» ↔ «Все индикаторы» — временная панель с тем же каталогом.
     Отпустили дальше трети ширины или смахнули быстро — вкладка сменилась,
     иначе лента возвращается; за крайней вкладкой — упругость. Ленты
     шаблонов и фильтров листаются сами, у ячеек менеджера свой свайп —
     с них вкладки не смахиваются. */
  const pagerEl = addSheet.querySelector('.indpager');
  let tsw = null;
  const tabOrder = () => [...(chartTabEl.hidden ? [] : ['chart']), 'fav', 'all'];
  function tabSwipeStart(dir) {
    const next = tabOrder()[tabOrder().indexOf(tab) + dir];
    if (!next) return null;
    sliding = true;
    let ghost = null;
    if (next === 'chart') {
      chartPaneEl.hidden = false;
    } else if (tab === 'chart') {
      bodyEl.innerHTML = catalogHtml(next);
      bodyEl.hidden = false;
      bodyEl.scrollTop = 0;
    } else {
      ghost = document.createElement('div');
      ghost.className = 'sheet__body indbody';
      ghost.innerHTML = catalogHtml(next);
      if (dir > 0) bodyEl.after(ghost); else bodyEl.before(ghost);
    }
    // соседняя слева — лента стоит на −100 %, чтобы текущая осталась на месте
    return { next, ghost, base: dir < 0 ? -1 : 0 };
  }
  function setTrack(st, dx, ms = 0) {
    trackEl.style.transition = ms ? `transform ${ms}ms ${SLIDE_EASE}` : 'none';
    trackEl.style.transform = `translateX(calc(${st.nb ? st.nb.base * 100 : 0}% + ${dx}px))`;
  }
  pagerEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || sliding || searching || panelEl.classList.contains('is-menu')) return;
    if (e.target.closest('[data-hscroll], .mgrcell')) return;
    tsw = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, t: performance.now(), v: 0, active: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (!tsw || e.pointerId !== tsw.id) return;
    const dx = e.clientX - tsw.x0;
    const dy = e.clientY - tsw.y0;
    if (!tsw.active) {
      if (Math.abs(dx) < 8) { if (Math.abs(dy) >= 8) tsw = null; return; }
      if (Math.abs(dy) > Math.abs(dx)) { tsw = null; return; }
      tsw.active = true;
      tsw.dir = dx < 0 ? 1 : -1;               // палец влево — вкладка правее
      tsw.nb = tabSwipeStart(tsw.dir);
      try { pagerEl.setPointerCapture(e.pointerId); } catch { /* синтетические события */ }
    }
    const now = performance.now();
    tsw.v = (dx - tsw.dx) / Math.max(1, now - tsw.t);
    tsw.t = now;
    tsw.dx = dx;
    const w = pagerEl.clientWidth;
    // ход — только в сторону соседа и не дальше его ширины, остальное — упруго
    let x = tsw.nb ? Math.max(-w, Math.min(w, dx)) : dx * 0.2;
    if (tsw.nb && x * tsw.dir > 0) x *= 0.2;
    setTrack(tsw, x);
  });
  const endTabSwipe = (e) => {
    if (!tsw || e.pointerId !== tsw.id) return;
    const st = tsw;
    tsw = null;
    if (!st.active) return;
    // клик от этого же касания не должен нажать строку под пальцем
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    pagerEl.addEventListener('click', swallow, true);
    setTimeout(() => pagerEl.removeEventListener('click', swallow, true), 300);
    const w = pagerEl.clientWidth;
    const toward = -st.dir;                    // знак смещения пальца к соседу
    const go = !!st.nb && e.type === 'pointerup' && st.dx * toward > 0
      && (st.dx * toward > w / 3 || st.v * toward > 0.4);
    if (go) {
      markTab(st.nb.next);
    }
    setTrack(st, go ? toward * w : 0, TAB_SWIPE_MS);
    setTimeout(() => {
      trackEl.style.transition = trackEl.style.transform = '';
      if (!st.nb) return;                      // крайняя вкладка — только упругость
      st.nb.ghost?.remove();
      sliding = false;
      if (go) tab = st.nb.next;
      renderCatalog();
      if (go) { bodyEl.scrollTop = 0; paneMgr.body.scrollTop = 0; }
    }, TAB_SWIPE_MS);
  };
  window.addEventListener('pointerup', endTabSwipe);
  window.addEventListener('pointercancel', endTabSwipe);

  /* Удаление строки — как в нативном списке: «Удалить» растёт на всю
     ширину, строка с «Дублировать» уходит влево, высота схлопывается.
     Данные меняем, когда строка уже исчезла. */
  function removeRow(row, run) {
    const w = row.offsetWidth;
    const del = row.querySelector('.is-delete');
    const main = row.querySelector('.mgrcell__main');
    const ease = `${ROW_REMOVE_MS}ms ${ROW_EASE}`;
    row.classList.add('is-removing');
    row.style.height = `${row.offsetHeight}px`;
    row.getBoundingClientRect();
    row.style.transition = `height ${ease}`;
    del.style.transition = `width ${ease}`;
    main.style.transition = `transform ${ease}`;
    row.style.height = '0px';
    del.style.width = `${w}px`;
    main.style.transform = `translateX(${-(w + 56)}px)`;   // правым краем к «Дублировать»
    setTimeout(run, ROW_REMOVE_MS);
  }

  for (const m of [paneMgr, sheetMgr]) {
    m.show.addEventListener('change', (e) => {
      setAllHidden(!e.target.checked);
      tick();
      changed();
    });
    m.template.addEventListener('click', () => {
      if (chart.indicators.length) openTplSheet('create');
    });
    m.list.addEventListener('click', (e) => listClick(e, m));
  }
  /* Б: очистить без подтверждения — отменить можно кнопкой в снекбаре. Шторка
     остаётся: лента уезжает на «Избранное», можно сразу добавлять новое. */
  paneMgr.clear.addEventListener('click', () => {
    if (!chart.indicators.length || sliding) return;
    const saved = chart.indicators.splice(0);
    tick();
    changed({ render: false });
    slideChartTab(false).then(renderManager);
    snackbar('Индикаторы удалены', { label: 'Вернуть', run: () => restore(saved) });
  });
  function restore(saved) {
    tick();
    for (const d of saved) { chart.indicators.push(d); chart.computeIndicator(d); }
    changed();
    if (!addSheet.classList.contains('is-open') || isA()) return;
    // шторка открыта: вкладка возвращается тем же ходом; с «Всех» или из
    // поиска — просто появляется, не уводя пользователя
    if (tab === 'fav' && !searching) slideChartTab(true);
    else chartTabEl.hidden = false;
  }
  /* А: в пустом менеджере делать нечего — закрываем сразу */
  sheetMgr.clear.addEventListener('click', () => {
    if (!chart.indicators.length) return;
    chart.indicators.length = 0;
    tick();
    changed();
    closeSheet(mgrSheet);
    snackbar('Индикаторы удалены');
  });
  sheetMgr.add.addEventListener('click', () => { closeSheet(mgrSheet); openCatalog(); });

  function listClick(e, m) {
    const b = e.target.closest('[data-act]');
    const row = e.target.closest('.mgrcell');
    if (!row || row.classList.contains('is-removing') || sliding) return;
    // тап по ячейке — расширенные настройки на всю высоту (src/adv-sheet.js)
    if (!b) {
      if (openSettings?.(row.dataset.id)) { closeSheet(addSheet); closeSheet(mgrSheet); }
      return;
    }
    const i = chart.indicators.findIndex((d) => d.id === row.dataset.id);
    if (i < 0) return;
    const d = chart.indicators[i];
    if (b.dataset.act === 'remove') {
      tick();
      removeRow(row, () => {
        const at = chart.indicators.indexOf(d);
        if (at >= 0) chart.indicators.splice(at, 1);
        changed();
        // в Б снекбара нет: строка уходит на глазах, сообщать не о чем
        if (m === sheetMgr) snackbar('Индикатор удалён');
        else if (!chart.indicators.length) slideChartTab(false);
      });
      return;
    }
    if (b.dataset.act === 'eye') {
      d.hidden = !d.hidden;
    } else if (b.dataset.act === 'copy') {
      duplicate(d);
      snackbar('Индикатор продублирован');
    }
    tick();
    changed();
  }

  /** Копия индикатора — следом за ним, своим цветом; типы линий — те же. */
  function duplicate(d) {
    const copy = makeIndicator({ id: `ind-${d.cat.toLowerCase()}-${++uid}`, cat: d.cat, params: [...d.params], ...initialColors(d.cat, nextColor, chart.indicators) });
    chart.indicators.splice(chart.indicators.indexOf(d) + 1, 0, copy);
    chart.computeIndicator(copy);
    const types = lineStyles(d).map((st) => st.type);
    lineStyles(copy).forEach((st, k) => { st.type = types[k] ?? 'solid'; });
    return copy;
  }

  /** Сброс к параметрам по умолчанию; цвет остаётся — по нему индикатор узнают. */
  function resetIndicator(d) {
    const def = makeIndicator({ id: d.id, cat: d.cat, color: d.color });
    Object.assign(d, { params: [...def.params], period: def.period, opacity: 1, signals: false, styles: null, fillStyles: null });
    chart.computeIndicator(d);
  }

  const isFav = (id) => favs.includes(id);
  function toggleFav(id) {
    favs = isFav(id) ? favs.filter((x) => x !== id) : [...favs, id];
    renderCatalog();
  }

  /* Свайп ячейки влево открывает две кнопки по 56 (менеджер: «Дублировать» и
     «Удалить», шаблоны: «Переименовать» и «Удалить»). Одна открытая за раз;
     тап по ячейке или мимо — закрывает. touch-action: pan-y оставляет
     вертикаль прокрутке, горизонталь приходит сюда. */
  const ACTS_W = 112;
  const swipes = [];
  function swipeRows(listEl, scopeEl) {
    let openRow = null;
    let sw = null;
    const setX = (row, x) => { row.querySelector('.mgrcell__main').style.transform = x ? `translateX(${x}px)` : ''; };
    const closeRow = () => { if (openRow) { setX(openRow, 0); openRow = null; } };
    listEl.addEventListener('pointerdown', (e) => {
      const row = e.target.closest('.mgrcell');
      if (!row || e.target.closest('.mgrcell__acts')) return;
      if (openRow && openRow !== row) closeRow();
      sw = { row, id: e.pointerId, x0: e.clientX, y0: e.clientY, base: row === openRow ? -ACTS_W : 0, x: 0, active: false, t: performance.now(), v: 0 };
    });
    window.addEventListener('pointermove', (e) => {
      if (!sw || e.pointerId !== sw.id) return;
      const dx = e.clientX - sw.x0;
      const dy = e.clientY - sw.y0;
      if (!sw.active) {
        if (Math.abs(dx) < 8) return;
        if (Math.abs(dy) > Math.abs(dx)) { sw = null; return; }
        sw.active = true;
        sw.row.classList.add('is-dragging');
        try { sw.row.setPointerCapture(e.pointerId); } catch { /* синтетические события */ }
      }
      const now = performance.now();
      sw.v = (dx - sw.x) / Math.max(1, now - sw.t);
      sw.t = now;
      sw.x = dx;
      let x = sw.base + dx;
      if (x > 0) x *= 0.2;                                  // вправо — упругость
      if (x < -ACTS_W) x = -ACTS_W + (x + ACTS_W) * 0.3;    // дальше кнопок — тоже
      setX(sw.row, x);
    });
    // клик от этого же касания не должен нажать ячейку или её кнопку
    const eatClick = () => {
      const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      listEl.addEventListener('click', swallow, true);
      setTimeout(() => listEl.removeEventListener('click', swallow, true), 300);
    };
    const endSwipe = (e) => {
      if (!sw || e.pointerId !== sw.id) return;
      const st = sw;
      sw = null;
      if (!st.active) {
        // тап по открытой ячейке её закрывает
        if (st.row === openRow && !e.target.closest('.mgrcell__acts')) { closeRow(); eatClick(); }
        return;
      }
      st.row.classList.remove('is-dragging');
      const x = st.base + st.x;
      const open = st.v < -0.4 || (st.v <= 0.4 && x < -ACTS_W / 2);
      setX(st.row, open ? -ACTS_W : 0);
      openRow = open ? st.row : null;
      eatClick();
    };
    window.addEventListener('pointerup', endSwipe);
    window.addEventListener('pointercancel', endSwipe);
    scopeEl.addEventListener('pointerdown', (e) => { if (openRow && !openRow.contains(e.target)) closeRow(); }, true);
    const api = { isDragging: () => !!sw?.active, close: closeRow };
    swipes.push(api);
    return api;
  }
  swipeRows(paneMgr.list, addSheet);
  swipeRows(sheetMgr.list, mgrSheet);

  /* ── Шторка «Создать шаблон» / «Переименовать» (Figma Indicators.NewPreset.
     Mobile, 2598:189746) ──
     Создать: название в большом поле, «Готово» появляется, когда что-то
     введено. Имя свободно — новый шаблон из индикаторов графика; занято —
     диалог «Шаблон с таким названием уже существует → Заменить».
     Тап по сохранённому шаблону — «Изменение шаблона → Сохранить»: его
     индикаторы заменяются текущими. Свайп строки: карандаш — переименовать,
     корзина — удалить.
     Переименовать: та же шторка с заголовком «Переименовать» и вписанным
     именем; имя другого шаблона не даём — диалог. */
  const tplSheet = $('#tplSheet');
  const tplCaptionEl = $('#tplCaption');
  const tplDoneEl = $('#tplDone');
  const tplListEl = $('#tplList');
  let tplMode = 'create';
  let tplTarget = null;      // id переименовываемого
  let tplReturn = null;      // переименование изнутри «Создать» — вернуться туда
  const chartItems = () => chart.indicators.map((d) => ({ cat: d.cat, params: [...d.params], color: d.color, opacity: d.opacity ?? 1 }));
  const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

  /** Удалить шаблон. Карточка видна в каталоге — с анимацией (FLIP):
   *  она гаснет, ленту перестраиваем, соседи едут со старых мест на новые. */
  function deleteTemplate(id, { animate = true } = {}) {
    const apply = () => {
      templates = templates.filter((x) => x.id !== id);
      renderCatalog();
      renderTplList();
    };
    const rowEl = bodyEl.hidden ? null : bodyEl.querySelector('.indcards');
    const cardEl = rowEl && [...rowEl.querySelectorAll('[data-tpl]')].find((c) => c.dataset.tpl === id);
    if (!animate || !cardEl) { apply(); return; }
    const left = rowEl.scrollLeft;
    const before = new Map([...rowEl.querySelectorAll('[data-tpl]')].map((c) => [c.dataset.tpl, c.getBoundingClientRect()]));
    cardEl.style.pointerEvents = 'none';
    cardEl.style.transition = `transform ${CARD_OUT_MS}ms cubic-bezier(.4, 0, 1, 1), opacity ${CARD_OUT_MS}ms cubic-bezier(.4, 0, 1, 1)`;
    cardEl.style.transform = 'scale(.8)';
    cardEl.style.opacity = '0';
    setTimeout(() => {
      apply();
      const row = bodyEl.querySelector('.indcards');
      if (!row) return;
      row.scrollLeft = left;
      const moved = [];
      for (const c of row.querySelectorAll('[data-tpl]')) {
        const b = before.get(c.dataset.tpl);
        if (!b) continue;
        const a = c.getBoundingClientRect();
        const dx = b.left - a.left;
        const dy = b.top - a.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        c.style.transition = 'none';
        c.style.transform = `translate(${dx}px, ${dy}px)`;
        moved.push(c);
      }
      row.getBoundingClientRect();
      for (const c of moved) {
        c.style.transition = `transform ${CARD_IN_MS}ms cubic-bezier(.33, 1, .68, 1)`;
        c.style.transform = '';
      }
      // своё (сжатие под пальцем) — снова из CSS
      setTimeout(() => { for (const c of moved) c.style.transition = ''; }, CARD_IN_MS);
    }, CARD_OUT_MS);
  }
  function renderTplList() {
    tplListEl.innerHTML = templates.map((t) => `
      <div class="mgrcell tplcell" data-tpl-row="${t.id}">
        <div class="mgrcell__acts">
          <button class="mgrcell__act is-copy" type="button" data-act="rename" aria-label="Переименовать">${ICONS.pencil}</button>
          <button class="mgrcell__act is-delete" type="button" data-act="delete" aria-label="Удалить">${ICONS.trash}</button>
        </div>
        <div class="mgrcell__main" role="button" tabindex="0">
          <span class="mgrcell__wrap">
            <span class="mgrcell__label">
              <span class="mgrcell__title">${esc(t.name)}</span>
              <span class="mgrcell__params">${esc(t.items.map(tagOf).join(', '))}</span>
            </span>
          </span>
        </div>
      </div>`).join('');
  }
  function syncTplDone() { tplDoneEl.hidden = !tplCaptionEl.value.trim(); }
  function openTplSheet(mode, id = null, { from = null } = {}) {
    tplMode = mode;
    tplTarget = id;
    tplReturn = from;
    $('#tplTitle').textContent = mode === 'rename' ? 'Переименовать' : 'Создать шаблон';
    tplCaptionEl.value = mode === 'rename' ? (templates.find((x) => x.id === id)?.name ?? '') : '';
    syncTplDone();
    renderTplList();
    openSheet(tplSheet);
    // фокус синхронно в обработчике тапа — иначе iOS не покажет клавиатуру.
    // Шторка в этот момент ещё за нижним краем: без preventScroll браузер
    // прокрутит весь экран к полю
    tplCaptionEl.focus({ preventScroll: true });
    if (mode === 'rename') tplCaptionEl.select();
    keepScreen();
  }
  function closeTplSheet() {
    tplCaptionEl.blur();
    closeSheet(tplSheet);
  }
  function finishRename(name) {
    const t = templates.find((x) => x.id === tplTarget);
    if (t && t.name !== name) {
      t.name = name;
      tick();
      snackbar('Шаблон переименован');
    }
    renderCatalog();
    if (tplReturn === 'create') openTplSheet('create');   // вернуться к созданию
    else closeTplSheet();
  }
  function submitTpl() {
    const name = tplCaptionEl.value.trim();
    if (!name) return;
    if (tplMode === 'rename') {
      const clash = templates.find((x) => x.id !== tplTarget && sameName(x.name, name));
      if (clash) {
        dialog({ title: 'Шаблон с таким названием уже существует', text: 'Придумайте другое название', actions: [{ label: 'Понятно' }] });
        return;
      }
      finishRename(name);
      return;
    }
    const existing = templates.find((x) => sameName(x.name, name));
    if (existing) {
      dialog({
        title: 'Шаблон с таким названием уже существует',
        text: 'Заменить индикаторы в шаблоне?',
        actions: [{ label: 'Отмена' }, { label: 'Заменить', run: () => overwriteTemplate(existing) }],
      });
      return;
    }
    templates = [{ id: `tpl-user-${++uid}`, name, items: chartItems() }, ...templates];
    tick();
    renderCatalog();
    closeTplSheet();
    snackbar(`Шаблон «${name}» сохранён`);
  }
  function overwriteTemplate(t) {
    t.items = chartItems();
    tick();
    renderCatalog();
    closeTplSheet();
    snackbar(`Шаблон «${t.name}» обновлён`);
  }
  tplCaptionEl.addEventListener('input', syncTplDone);
  tplCaptionEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitTpl(); } });
  tplDoneEl.addEventListener('click', submitTpl);
  const tplSwipe = swipeRows(tplListEl, tplSheet);
  tplListEl.addEventListener('click', (e) => {
    const row = e.target.closest('[data-tpl-row]');
    if (!row) return;
    const t = templates.find((x) => x.id === row.dataset.tplRow);
    if (!t) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'rename') {
      tplSwipe.close();
      openTplSheet('rename', t.id, { from: tplMode === 'create' ? 'create' : tplReturn });
      return;
    }
    if (act === 'delete') {
      tick();
      // строка в списке шаблонов схлопывается, как строка индикатора
      removeRow(row, () => deleteTemplate(t.id, { animate: false }));
      snackbar(`Шаблон «${t.name}» удалён`);
      return;
    }
    // тап по строке — заменить индикаторы шаблона текущими (если есть чем)
    if (!chart.indicators.length) return;
    dialog({
      title: 'Изменение шаблона',
      text: `Сохранить все изменения в шаблоне «${t.name}»?`,
      actions: [{ label: 'Отмена' }, { label: 'Сохранить', run: () => overwriteTemplate(t) }],
    });
  });

  /* Клавиатура: в установленном приложении и в Safari она перекрывает низ
     экрана, а не сжимает его — даём контенту шторки отступ на её высоту
     (visualViewport), чтобы список прокручивался над ней. */
  const vv = window.visualViewport;
  const tplPanel = tplSheet.querySelector('.sheet__panel');
  // iOS всё равно подкручивает экран к полю над клавиатурой — возвращаем
  const keepScreen = () => { const sc = $('#screen'); if (sc.scrollTop) sc.scrollTop = 0; if (window.scrollY) window.scrollTo(0, 0); };
  const syncKb = () => {
    keepScreen();
    const kb = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    for (const [sheet, panel] of [[tplSheet, tplPanel], [addSheet, addPanel]]) {
      panel.style.setProperty('--kb', `${sheet.classList.contains('is-open') ? kb : 0}px`);
    }
  };
  vv?.addEventListener('resize', syncKb);
  vv?.addEventListener('scroll', syncKb);
  tplCaptionEl.addEventListener('focus', () => setTimeout(syncKb, 300));
  tplCaptionEl.addEventListener('blur', () => setTimeout(syncKb, 300));
  searchEl.addEventListener('focus', () => setTimeout(syncKb, 300));
  searchEl.addEventListener('blur', () => setTimeout(syncKb, 300));

  /* Alert dialog (Figma 2574:183216 / 183217): bg/base/elevated, радиус 16,
     заголовок Body 17 Semi Bold, текст Caption 12, кнопки Button Medium
     text/brand/default через разделители border/base/elevated. */
  const dlgEl = $('#alertDlg');
  function dialog({ title, text, actions }) {
    dlgEl.querySelector('.alertdlg__title').textContent = title;
    dlgEl.querySelector('.alertdlg__text').textContent = text ?? '';
    const box = dlgEl.querySelector('.alertdlg__actions');
    box.innerHTML = actions.map((a, i) => `<button type="button" data-i="${i}">${esc(a.label)}</button>`).join('');
    box.onclick = (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      dlgEl.classList.remove('is-open');
      actions[+b.dataset.i].run?.();
    };
    dlgEl.classList.add('is-open');
  }

  /* Pressed у ячеек всех списков индикаторов (Figma 2574:183220): фон
     bg/base/active; у пунктов контекстных меню — OnTap, opacity/base/40.
     Как в нативных списках — с задержкой, чтобы не мигать
     при прокрутке; поехал палец (прокрутка, свайп) — снимается. Кнопки в
     ячейке (звезда, глаз) ячейку не подсвечивают. */
  const PRESS_CELL = '.indcell, .mgrcell__main';   // у пунктов меню — своя плашка (src/menu.js)
  const PRESS_DELAY = 60;     // мс
  let cellPress = null;
  const unpress = () => {
    if (!cellPress) return;
    clearTimeout(cellPress.timer);
    cellPress.el.classList.remove('is-pressed');
    cellPress = null;
  };
  document.addEventListener('pointerdown', (e) => {
    unpress();
    const el = e.target.closest(PRESS_CELL);
    const btn = e.target.closest('button');
    if (!el || (btn && btn !== el)) return;
    cellPress = { el, x: e.clientX, y: e.clientY, timer: setTimeout(() => el.classList.add('is-pressed'), PRESS_DELAY) };
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (cellPress && Math.hypot(e.clientX - cellPress.x, e.clientY - cellPress.y) > 6) unpress();
  }, true);
  for (const t of ['pointerup', 'pointercancel']) {
    document.addEventListener(t, () => {
      if (!cellPress) return;
      // короткий тап — подсветка всё же мелькнёт, как в iOS
      const { el } = cellPress;
      el.classList.add('is-pressed');
      clearTimeout(cellPress.timer);
      cellPress = null;
      setTimeout(() => el.classList.remove('is-pressed'), 120);
    }, true);
  }
  document.addEventListener('scroll', unpress, true);

  /* ── Меню массовых действий (жесты — в app.js). Вид — как у меню шаблона
     (Android / Actions, 2556:171375); остальное гаснет на 50 %, то, откуда
     вызвали, остаётся ярким в окне затемнения.
     Легенда (долгое нажатие на бейдж): «Скрыть все» / «Показать все» и
     «Удалить все», меню под легендой в 8, все бейджи выделены.
     Тег индикатора отдельной панели (легенда секции или тег скрытого внизу
     графика) — то же меню, окно вокруг тега.
     Корзина в тулбаре выделения (долгое нажатие): «Удалить все», меню над
     кнопкой в 8 — для индикаторов или, в режиме алерта, для алертов
     (удаляет app.js). Глаз там же — «Скрыть все» / «Показать все».
     Скрытие и удаление отменяются кнопкой в снекбаре. ── */
  const MENU_ACTIONS = {
    hide: () => `${ICONS['eye-slash']}<span>Скрыть все</span>`,
    show: () => `${ICONS.eye}<span>Показать все</span>`,
    clear: () => `${ICONS.trash}<span>Удалить все</span>`,
  };
  const legendEl = document.createElement('div');
  legendEl.className = 'legendmenu';
  legendEl.innerHTML = `
    <div class="tplscrim"></div>
    <div class="legendmenu__hole"></div>`;
  const legendMenuEl = ctxMenu('tplmenu');
  legendEl.append(legendMenuEl);
  snackEl.before(legendEl);
  const holeEl = legendEl.querySelector('.legendmenu__hole');
  let scrimDown = false;   // касание началось на подложке, а не долгим нажатием до меню
  let onClear = null;      // «Удалить все» не для индикаторов — алерты из тулбара
  /* menu — место и появление (src/menu.js: from или button, direction,
     anchor); hole — окно затемнения вокруг источника, pad и radius — его поля */
  function openMenu(actions, menu, { hole = null, pad = 0, radius = '4px', selectAll = false, clear = null } = {}) {
    onClear = clear;
    menuList(legendMenuEl).innerHTML = actions.map((a) => `<button type="button" role="menuitem"${a === 'clear' ? ' class="is-danger"' : ''} data-legend="${a}">${MENU_ACTIONS[a]()}</button>`).join('');
    // без окна — гаснет весь экран: окно нулевое
    const sr = legendEl.getBoundingClientRect();
    const r = hole ?? { left: sr.left, top: sr.top, width: 0, height: 0 };
    const p = hole ? pad : 0;
    Object.assign(holeEl.style, {
      left: `${r.left - sr.left - p}px`, top: `${r.top - sr.top - p}px`,
      width: `${r.width + p * 2}px`, height: `${r.height + p * 2}px`,
      borderRadius: radius,
    });
    legendEl.classList.add('is-open');
    openCtxMenu(legendMenuEl, menu);
    chart.legendAllSelected = selectAll;
    chart.invalidate();
    scrimDown = false;
  }
  // действия меню легенды — над всеми индикаторами, поэтому выделены все бейджи;
  // меню под легендой в 8 растёт из её левого нижнего угла
  // (теги скрытых внизу графика — меню над ними: direction 'top')
  const openLegendMenu = (rect, direction = 'bottom') => openMenu([allHidden() ? 'show' : 'hide', 'clear'],
    { from: rect, direction, anchor: 'start' }, { hole: rect, pad: 4, selectAll: true });
  /* «Удалить все» вырастает из корзины, как меню корзины в bottom bar: иконка
     гаснет, меню ложится поверх кнопки, низ — на 16 выше её низа; корзина
     справа (вариант А) — меню к правому краю. buttonBg — плашка под кнопкой,
     если есть (в шторке настроек — круг футера). */
  const openButtonMenu = (btn, actions, clear = null, buttonBg = 'transparent') => {
    const r = btn.getBoundingClientRect();
    const sr = legendEl.getBoundingClientRect();
    const anchor = r.left + r.width / 2 - sr.left > sr.width / 2 ? 'end' : 'start';
    openMenu(actions, { button: btn, buttonBg, direction: 'top', anchor }, { clear });
  };
  const openDeleteMenu = (btn, clear = null, buttonBg) => openButtonMenu(btn, ['clear'], clear, buttonBg);
  // глаз в тулбаре выделенного индикатора (долгое нажатие) — то же, что
  // «Скрыть все» / «Показать все» в меню легенды, вырастает из кнопки
  const openHideMenu = (btn, buttonBg) => openButtonMenu(btn, [allHidden() ? 'show' : 'hide'], null, buttonBg);
  function closeLegendMenu() {
    closeCtxMenu(legendMenuEl);
    legendEl.classList.remove('is-open');
    chart.legendAllSelected = false;
    chart.invalidate();
  }
  // отпускание того же долгого нажатия, что открыло меню, его не закрывает —
  // только отдельный тап по подложке
  const legendScrimEl = legendEl.querySelector('.tplscrim');
  legendScrimEl.addEventListener('pointerdown', () => { scrimDown = true; });
  legendScrimEl.addEventListener('click', () => { if (scrimDown) closeLegendMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeLegendMenu(); });
  legendMenuEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-legend]');
    if (!b) return;
    closeLegendMenu();
    tick();
    if (b.dataset.legend === 'show') {
      setAllHidden(false);
      changed();
    } else if (b.dataset.legend === 'hide') {
      setAllHidden(true);
      changed();
      snackbar('Индикаторы скрыты', { label: 'Показать', run: () => { tick(); setAllHidden(false); changed(); } });
    } else if (onClear) {
      onClear();
    } else {
      const saved = chart.indicators.splice(0);
      changed();
      snackbar('Индикаторы удалены', { label: 'Вернуть', run: () => restore(saved) });
    }
  });

  // справка о скрытых жестах (долгое нажатие на легенду и корзину, свайп
  // ячеек) — экран справки ещё рисуется
  $('#indHelp').addEventListener('click', () => { tick(); snackbar('Справка появится позже'); });

  /* ── Кнопка fx ── */
  for (const b of document.querySelectorAll('[data-ind-btn]')) {
    b.addEventListener('click', () => (isA() && chart.indicators.length ? openManager() : openCatalog()));
  }

  /** Индикаторы по умолчанию (Figma Proto 5, Chart / Default): MA7, MA14 и
   *  EMA20 — цвета первыми из палитры: синий, фиолетовый, оранжевый. */
  function addDefaults() {
    addToChart('SMA', [7, 0, 'Close']);
    addToChart('SMA', [14, 0, 'Close']);
    addToChart('EMA', [20, 0, 'Close']);
    chart.invalidate();
  }

  return {
    addDefaults,
    openCatalog, openManager, openLegendMenu, openDeleteMenu, openHideMenu, snackbar, dismissSnackbar,
    duplicate, resetIndicator, isFav, toggleFav, placeFoot,
  };
}
