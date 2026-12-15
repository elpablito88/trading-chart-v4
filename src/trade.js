/**
 * Торговля на графике — модель, рисование и жесты (перенесено из proto v.3,
 * Figma FTD-31941 «Торговля с графика», 3.2–3.8).
 *
 * Своих панелей у торговли нет: выделенный объект открывает тот же тулбар
 * выделения, что у алерта и индикатора (src/app.js, режим TRADE), — карусель,
 * быстрая панель, шторка настроек драгом вверх (src/adv-sheet.js) с формой
 * src/trade-form.js и футер.
 *
 * Объекты (у каждого id для карусели):
 *  - TP / SL позиции: L<n> — не отдельные объекты, а линии позиции (как TP /
 *    SL у заявки): в карусели их нет, тап по линии выделяет позицию, и эта
 *    линия становится активной (ручка, корзина снимает её). Правятся в
 *    шторке позиции. В начале сессии у позиции только SL; частичные
 *    (несколько TP / SL на части позиции) ставят сами.
 *  - Лимитные ордера: O<n>. На графике одна цена — один бейдж с числом ордеров.
 *  - Новая заявка (черновик): 'draft' — из баббла ↑ / ↓.
 *  - Позиция: 'P' — выделяется тапом по своей линии, как заявка. Своего
 *    входа у TP / SL позиции нет, поэтому через неё их ставят заново:
 *    «+TP» / «+SL» в панели (новый уровень на ROI 1 %, сразу выделен) или
 *    свичи в шторке. Правки — черновые до «Подтвердить», как у уровней.
 *
 * Правка TP / SL и ордера — сначала черновая (pending): линия на графике
 * встаёт на новое место, старое остаётся призраком (3.5), в карусели новая
 * цена. Применяется кнопкой «Подтвердить» (быстрая панель или футер),
 * откатывается кнопкой «Вернуть»; ушли из режима торговли — правки
 * отбрасываются. Пары тянутся вместе: правка парного уровня хранится под
 * его id (или new:<id>, если пары ещё нет) и подтверждается вместе.
 *
 * Перетаскивание: тянется только выделенный объект — первый тап выделяет
 * (3.4), иначе жест уходит графику (листание, скролл экрана).
 */
import { fmtPrice } from './series.js';
import { DS } from './tokens.js';
import { ACCOUNTS } from './accounts.js';

export const LOT = 10;           // GAZP: 10 акций в лоте
export const POS_ID = 'P';       // позиция как объект торговли (выделение, шторка)
const HIT = 16;                  // допуск попадания по линии: зона касания 32 px (±16)
const SLOP = 4;                  // px — до этого касание линии ещё тап

// счета — один список с переключателем счёта в fullscreen (src/accounts.js):
// у торговли — видимые, в том же порядке; у каждого своя позиция
export const ACCS = ACCOUNTS.filter((a) => !a.hidden).map((a) => ({ id: a.id, n: a.name, bal: a.value, iis: !!a.iis }));
export const accIndex = (id) => ACCS.findIndex((a) => a.id === id);

const COL = {
  tp: { fill: '#1D9169', line: '#1EA977', txt: '#3FCF98', band: 'rgba(30,169,119,', lbl: 'TP' },
  sl: { fill: '#E84144', line: '#E84144', txt: '#FF7A7C', band: 'rgba(232,65,68,', lbl: 'SL' },
};
const BODY = '#27272F';
const BG = '#1A1A1F';

export const r2 = (v) => Math.round(v * 100) / 100;

/* ── По Finam Trade API (docs/finam-trade-api.md) ─────────────
   Срок заявки: обычная — time_in_force (DAY / GOOD_TILL_CANCEL), условная и
   SL / TP — valid_before (END_OF_DAY / GOOD_TILL_CANCEL / GOOD_TILL_DATE). */
const inWeek = () => { const d = new Date(Date.now() + 7 * 864e5); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`; };
export const TIF = () => [['day', 'День'], ['gtc', 'До отмены'], ['date', `До ${inWeek()}`]];
export const TIF_TEXT = { day: 'до конца дня', gtc: 'до отмены', date: 'до даты' };
// ценовой коридор биржи: заявку дальше ±20 % от рынка биржа отклонит
// (ORDER_STATUS_REJECTED_BY_EXCHANGE)
const BAND = 0.2;
// GetAssetParams.shortable — на ИИС в прототипе шорт недоступен
const shortableOn = (accId) => accId !== 'iis';
// статусы заявки (OrderStatus) — подписи
export const STATUS_TEXT = { sending: 'Отправка…', new: 'Активна', partial: 'Частично исполнена', watching: 'Ожидает активации' };
export const KIND_LABEL = { tp: 'Take-Profit', sl: 'Stop-Loss' };
// цвет типа в карусели — text/positive/default и text/negative/default
const POSC = 'var(--text-positive-default)';
const NEGC = 'var(--text-negative-default)';

function mulberry(a) {
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function initTrade({ chart, getSwingSeries }) {
  let accIdx = 0;
  let ACCPOS = [];
  let POS = null;
  let seq = 0;
  let selId = null;
  let draft = null;         // { side, type: 'limit' | 'market', price, lots, tp, sl, tif }
  const edits = new Map();  // id → { price?, lots? } (price: null — снять)
  let drag = null;
  let onChange = () => {};
  let onEvent = () => {};   // статус заявки сменился / биржа отклонила — src/app.js

  const cur = () => chart.lastPrice();

  /* ── Позиции ─────────────────────────────────────────────── */
  // отступы — от размаха последних двух суток: TP / SL рядом со свечами
  function swing() {
    const s = getSwingSeries();
    const n = s.length;
    let lo = Infinity; let hi = -Infinity;
    for (let i = Math.max(0, n - 48); i < n; i++) { lo = Math.min(lo, s.l[i]); hi = Math.max(hi, s.h[i]); }
    return Math.max(hi - lo, s.c[n - 1] * 0.01);
  }
  function genPos(i) {
    const R = mulberry(i * 7919 + Math.floor(Date.now() / 864e5));
    const u = (a, b) => a + (b - a) * R();
    const long = i % 2 === 0;
    const C = cur(); const S = swing();
    const lots = Math.round(u(2, 20)) * 10;
    const entry = r2(long ? C - S * u(0.3, 0.38) : C + S * u(0.3, 0.38));
    const lv = (kind, price, l) => ({ id: `L${++seq}`, kind, price: r2(price), lots: l, tif: 'gtc' });
    const away = (k) => ((k === 'tp') === long ? 1 : -1);    // TP лонга выше, шорта ниже
    // новая сессия: у позиции только стоп-лосс (TP ставят сами — «+TP»
    // у позиции) и одна выставленная заявка — докупка между позицией и рынком
    const levels = [lv('sl', entry + away('sl') * S * u(0.12, 0.3), lots)];
    // заявка частично исполнена: 10 лот из 20–50 (executed / remaining_quantity)
    const ord = (side, k) => ({ id: `O${++seq}`, side, price: r2(C + (side === 'buy' ? -1 : 1) * S * k), lots: Math.round(u(2, 5)) * 10, filled: 10, type: 'limit', tif: 'gtc', status: 'partial' });
    const orders = [ord(long ? 'buy' : 'sell', u(0.18, 0.21))];
    return { side: long ? 'long' : 'short', lots, entry, levels, orders };
  }
  function initPositions() {
    ACCPOS = ACCS.map((_, i) => genPos(i));
    usePos(accIdx);
  }
  function usePos(i) {
    dropNew();
    accIdx = i;
    POS = ACCPOS[i];
    chart.entryPrice = POS.entry;   // начальные алерты обходят линию позиции
    edits.clear();
    // позиция остаётся выделенной: в её шторке листают счета
    if (selId && selId !== 'draft' && selId !== POS_ID) selId = null;
    chart.invalidate();
  }

  /* ── P&L и ROI ───────────────────────────────────────────── */
  // база — позиция, у новой заявки — сама заявка (цена или рынок, сторона)
  const baseOf = (id) => {
    if (id === 'draft' && draft) {
      return { entry: draft.type === 'market' ? cur() : draft.price, dir: draft.side === 'buy' ? 1 : -1, lots: draft.lots };
    }
    // TP / SL заявки — от цены заявки и её стороны
    const o = id && POS.orders.find((x) => x.id === id);
    if (o) { const e = eff(id, o); return { entry: e.price, dir: o.side === 'buy' ? 1 : -1, lots: e.lots }; }
    return { entry: POS.entry, dir: POS.side === 'long' ? 1 : -1, lots: POS.lots };
  };
  const pnlAt = (id, v, lots) => { const b = baseOf(id); return (v - b.entry) * lots * LOT * b.dir; };
  const pctAt = (id, v) => { const b = baseOf(id); return ((v - b.entry) / b.entry) * 100 * b.dir; };
  // ROI уровня: ≥ 0, когда уровень со своей стороны (TP — прибыль, SL — убыток)
  const roiOf = (id, kind, v) => (v == null ? null : r2(pctAt(id, v) * (kind === 'tp' ? 1 : -1)));
  const priceFromRoi = (id, kind, r) => { const b = baseOf(id); return r2(b.entry * (1 + (kind === 'tp' ? 1 : -1) * b.dir * r / 100)); };
  const roiMax = (id, kind) => (kind === 'sl' && baseOf(id).dir > 0 ? 99 : 150);
  /* Граница для TP / SL. У открытой позиции — текущая цена, а не цена
     входа: позиция в плюсе — SL можно подтянуть за вход и зафиксировать
     часть прибыли (лонг: SL между входом и рынком); в минусе — так же TP
     между рынком и входом. У заявки и новой заявки — её цена: позиции ещё
     нет, вход будет по ней. */
  const isPosId = (id) => id == null || id === POS_ID || !!levelById(id);
  const refOf = (id) => (isPosId(id) ? cur() : baseOf(id).entry);
  /** Уровень с правильной стороны от границы: лонг — TP выше, SL ниже. */
  const validLevel = (id, kind, v) => {
    if (v == null) return true;
    const above = (kind === 'tp') === (baseOf(id).dir > 0);
    return v > 0 && (above ? v > refOf(id) : v < refOf(id));
  };
  function sideHint(id, kind) {
    const above = (kind === 'tp') === (baseOf(id).dir > 0);
    const what = isPosId(id) ? 'текущей цены' : 'цены заявки';
    return `${COL[kind].lbl} должен быть ${above ? 'выше' : 'ниже'} ${what} (${fmtPrice(refOf(id), 2, true)} ₽)`;
  }
  /** Нижняя граница ROI в форме позиции: уровень может уйти за вход до рынка. */
  const roiMin = (id, kind) => (isPosId(id) ? Math.min(0, Math.ceil(((roiOf(id, kind, cur()) ?? 0) + 0.01) * 100) / 100) : 0);

  /* ── Объекты ─────────────────────────────────────────────── */
  const levelById = (id) => POS.levels.find((l) => l.id === id);
  // TP / SL позиции в её форме — первый уровень своего вида (у частичных —
  // первый из двух); нет его — правка под ключом pos:tp / pos:sl
  const firstLv = (k) => POS.levels.find((l) => l.kind === k) || null;
  const posKey = (k) => firstLv(k)?.id ?? `pos:${k}`;
  /** Уровни, добавленные «+TP» / «+SL» и ещё не подтверждённые. */
  function dropNew() {
    if (!POS) return;
    for (let i = POS.levels.length - 1; i >= 0; i--) if (POS.levels[i].isNew) POS.levels.splice(i, 1);
  }
  /* ── Частичные TP / SL позиции ─────────────────────────────
     Уровней одного вида может быть несколько (110 лот: SL 70 и SL 40). Сумма
     лотов по TP — не больше позиции, по SL — тоже: иначе сработавший стоп
     открыл бы позицию в обратную сторону. Снятые (цена null) не считаются. */
  const lvLots = (l) => { const e = eff(l.id, l); return e.price == null ? 0 : e.lots; };
  function lotsUsed(kind) {
    let n = 0;
    for (const l of POS.levels) if (l.kind === kind) n += lvLots(l);
    if (!firstLv(kind)) { const e = edits.get(`pos:${kind}`); if (e?.price != null) n += e.lots ?? POS.lots; }
    return n;
  }
  const lotsOk = (kind) => lotsUsed(kind) <= POS.lots;
  /** Сколько лот позиции осталось без уровня этого вида — когда уровни
   *  вида есть, но покрывают не всю позицию (сняли один из частичных).
   *  Лоты сами на оставшиеся уровни не перекидываем: какой из нескольких
   *  брать — решать трейдеру; только сообщаем. */
  const freeLots = (kind) => (POS.levels.some((l) => l.kind === kind && lvLots(l) > 0) ? Math.max(0, POS.lots - lotsUsed(kind)) : 0);
  const freeNote = (kind) => { const n = freeLots(kind); return n ? ` · ${n} лот без ${COL[kind].lbl}` : ''; };
  /** Какие виды правит позиция сейчас: tp, sl или оба — по цвету «Подтвердить». */
  function posDirtyKinds() {
    const s = new Set();
    for (const l of POS.levels) if (l.isNew || dirtyOne(l.id, l)) s.add(l.kind);
    for (const k of ['tp', 'sl']) if (!firstLv(k) && dirtyOne(`pos:${k}`, null)) s.add(k);
    return s;
  }
  const orderById = (id) => POS.orders.find((o) => o.id === id);
  function pairOf(lv) {
    const ok = lv.kind === 'tp' ? 'sl' : 'tp';
    const same = POS.levels.filter((l) => l.kind === lv.kind);
    const opps = POS.levels.filter((l) => l.kind === ok);
    return { kind: ok, lv: opps[same.indexOf(lv)] || opps[0] || null };
  }
  const pairKey = (lv) => { const p = pairOf(lv); return p.lv ? p.lv.id : `new:${lv.id}`; };
  // поля правки: цена, лоты, TP / SL заявки, срок (tif); у SL — лимитная
  // цена исполнения (lim), у TP — защитный спред в % (spread)
  const FIELDS = { price: null, lots: 0, tp: null, sl: null, tif: null, lim: null, spread: null };
  const eff = (id, base) => {
    const e = edits.get(id); const o = {};
    for (const k in FIELDS) o[k] = e && k in e ? e[k] : base?.[k] ?? FIELDS[k];
    return o;
  };
  const dirtyOne = (id, base) => {
    const e = edits.get(id); if (!e) return false;
    return Object.keys(FIELDS).some((k) => k in e && e[k] !== (base?.[k] ?? FIELDS[k]));
  };
  /* ── Тип заявки ───────────────────────────────────────────────
     Заявка с графика — всегда лимитная, как в FinamTrade: покупка или
     продажа по цене линии. Сам тип по цене не меняем — условная (стоп)
     заявка там выбирается явно («добавить условия»), а не подставляется.
     Лимитная продажа ниже рынка (покупка выше) исполнится сразу по лучшей
     цене стакана — это говорим текстом в шторке (marketable). */
  const typeAt = () => 'limit';
  const marketable = (side, price) => (side === 'buy' ? price > cur() : price < cur());
  // у выставленной — свой тип; цену правят — какой станет после перевыставления
  const otype = (o) => { const e = eff(o.id, o); return e.price !== o.price ? typeAt(o.side, e.price) : o.type || 'limit'; };
  const sideWord = (side, type) => (type === 'stop' ? (side === 'buy' ? 'Стоп-покупка' : 'Стоп-продажа') : side === 'buy' ? 'Покупка' : 'Продажа');
  /* ── Проверки счёта ──────────────────────────────────────────
     Перед отправкой, как GetAccount / GetAssetParams: хватает ли свободных
     денег (на открытие: докупка лонга, новый шорт) и разрешён ли шорт на
     счёте (shortable). Закрытие своей позиции денег не требует.
     Возвращает текст ошибки или null. */
  function checkOrder(id) {
    const o = id === 'draft' ? draft : orderById(id); if (!o) return null;
    const e = id === 'draft' ? o : eff(id, o);
    const price = id === 'draft' && o.type === 'market' ? cur() : e.price;
    const lots = e.lots - (o.filled || 0);
    const acc = ACCS[accIdx];
    const have = POS.side === (o.side === 'buy' ? 'short' : 'long') ? POS.lots : 0;   // закрывает свою позицию
    const open = Math.max(0, lots - have);
    if (o.side === 'sell' && open > 0 && !shortableOn(acc.id)) {
      return have ? `Шорт на этом счёте недоступен: продать можно не больше ${have} лот` : 'Шорт на этом счёте недоступен: продавать нечего';
    }
    const need = open * price * LOT; const avail = acc.bal ?? 0;
    if (need > avail) return `Недостаточно средств: нужно ${fmtPrice(need, 2, true)} ₽, доступно ${fmtPrice(avail, 2, true)} ₽`;
    return null;
  }
  function dirty(id) {
    if (id === POS_ID) return POS.levels.some((l) => l.isNew || dirtyOne(l.id, l))
      || ['tp', 'sl'].some((k) => !firstLv(k) && dirtyOne(`pos:${k}`, null));
    const lv = levelById(id);
    if (lv) { const pk = pairKey(lv); return !!lv.isNew || dirtyOne(id, lv) || dirtyOne(pk, pairOf(lv).lv); }
    const o = orderById(id);
    return o ? dirtyOne(id, o) : false;
  }
  const anyDirty = () => dirty(POS_ID) || [...POS.levels, ...POS.orders].some((x) => dirty(x.id));

  /** Объект для формы и тулбара — с черновыми значениями. */
  function get(id = selId) {
    if (id === 'draft') return draft ? { id, kind: 'draft', ...draft, otype: typeAt(draft.side, draft.type === 'market' ? cur() : draft.price), now: draft.type !== 'market' && marketable(draft.side, draft.price), check: checkOrder('draft') } : null;
    if (id === POS_ID) {
      const slot = (k) => {
        const lv = firstLv(k); const key = posKey(k); const e = eff(key, lv);
        return { key, lv, price: e.price, lots: lv ? e.lots : (edits.get(key)?.lots ?? POS.lots) };
      };
      // все уровни позиции по видам — для формы с частичными TP / SL
      const levels = POS.levels.map((l) => ({ id: l.id, kind: l.kind, lv: l, isNew: !!l.isNew, ...eff(l.id, l) }));
      return { id, kind: 'position', side: POS.side, lots: POS.lots, entry: POS.entry, tp: slot('tp'), sl: slot('sl'), levels, dirty: dirty(id) };
    }
    const lv = levelById(id);
    if (lv) {
      const p = pairOf(lv); const pk = pairKey(lv); const pe = eff(pk, p.lv);
      return {
        id, kind: lv.kind, committed: lv, ...eff(id, lv),
        pair: { id: pk, kind: p.kind, lv: p.lv, price: pe.price, lots: p.lv ? pe.lots : (edits.get(pk)?.lots ?? lv.lots) },
        dirty: dirty(id),
      };
    }
    const o = orderById(id);
    if (o) {
      return {
        id, kind: 'order', side: o.side, committed: o, ...eff(id, o), dirty: dirty(id),
        otype: otype(o), now: marketable(o.side, eff(id, o).price), status: o.status || 'new', filled: o.filled || 0, check: checkOrder(id),
      };
    }
    return null;
  }

  /** Подписи карусели — по убыванию цены, как на графике сверху вниз.
   *  FTD-31941 v.4 (Carousel 573:121948): сверху цена (Body 14 Medium,
   *  text/base/default), под ней тип — Caption 10 Medium цветом стороны
   *  (subColor); у новой заявки — text/base/default. */
  function list() {
    const out = [];
    // позиция: «Лонг 180 лот», цвет — сторона: лонг зелёный, шорт красный
    // узкий неразрывный пробел перед ₽ — как в карусели макета
    const money = (p) => `${fmtPrice(p, 2, true)}\u202f₽`;
    // TP / SL позиции — не отдельные пункты: они часть позиции и правятся в
    // её шторке. Что защита есть, видно в подписи: «Лонг 110 лот · TP · SL 2»
    const prot = ['tp', 'sl'].map((k) => { const n = POS.levels.filter((l) => l.kind === k && !l.isNew).length; return n ? `${COL[k].lbl}${n > 1 ? `\u00a0${n}` : ''}` : ''; }).filter(Boolean).join(' · ');
    out.push({ id: POS_ID, price: POS.entry, label: money(POS.entry), sub: `${POS.side === 'long' ? 'Лонг' : 'Шорт'} ${POS.lots} лот${prot ? ` · ${prot}` : ''}`, subColor: POS.side === 'long' ? POSC : NEGC });
    // у выставленных заявок под ценой — ещё и лоты: «Покупка 20 лот»
    for (const o of POS.orders) {
      const e = eff(o.id, o); const p = e.price;
      // частично исполненная — «10/30 лот», в отправке — «Отправка…»
      const sub = o.status === 'sending' ? STATUS_TEXT.sending : `${sideWord(o.side, otype(o))} ${o.filled ? `${o.filled}/${e.lots}` : e.lots} лот`;
      out.push({ id: o.id, price: p, label: money(p), sub, subColor: o.side === 'buy' ? POSC : NEGC });
    }
    if (draft) {
      const p = draft.type === 'market' ? cur() : draft.price;
      out.push({ id: 'draft', price: p, label: money(p), sub: 'Новая заявка', subColor: 'var(--text-base-default)' });
    }
    return out.sort((a, b) => b.price - a.price);
  }

  /* ── Изменения ───────────────────────────────────────────── */
  const setEdit = (id, patch) => edits.set(id, { ...(edits.get(id) || {}), ...patch });
  function clampPrice(id, kind, v) {
    // TP / SL не переходят границу (refOf): лонг — TP выше, SL ниже
    const ref = refOf(id);
    const above = (kind === 'tp') === (baseOf(id).dir > 0);
    v = r2(Math.max(0.01, v));
    return above ? Math.max(r2(ref + 0.01), v) : Math.min(r2(ref - 0.01), v);
  }
  function setPrice(id, v, { clamp = false } = {}) {
    const o = orderById(id);
    if (id === 'draft') {
      // TP / SL новой заявки едут вместе с ней: ROI и сторона сохраняются
      if (draft && draft.type === 'limit') {
        const np = r2(Math.max(0.01, v)); const d = np - draft.price;
        draft.price = np;
        for (const k of ['tp', 'sl']) if (draft[k] != null) draft[k] = r2(draft[k] + d);
      }
    } else if (o && v != null) {
      // и у выставленной заявки
      const e = eff(id, o); const np = r2(Math.max(0.01, v)); const d = np - e.price;
      const patch = { price: np };
      for (const k of ['tp', 'sl']) if (e[k] != null) patch[k] = r2(e[k] + d);
      setEdit(id, patch);
    } else {
      const lv = levelById(id);
      // TP / SL позиции — всегда со своей стороны от входа (и из формы, и с графика)
      setEdit(id, { price: v == null ? null : lv ? clampPrice(id, lv.kind, v) : r2(Math.max(0.01, v)) });
    }
    chart.invalidate();
  }
  function setLots(id, n) {
    n = Math.max(1, Math.round(n || 0));
    // у частично исполненной — не меньше исполненного + 1
    const o = orderById(id);
    if (id === 'draft') { if (draft) draft.lots = n; } else setEdit(id, { lots: Math.min(levelById(id) ? POS.lots : 1e6, Math.max(o?.filled ? o.filled + 1 : 1, n)) });
    chart.invalidate();
  }
  /** Парный уровень выделенного TP / SL: цена (null — снять) или лоты. */
  function setPair(id, patch) {
    const lv = levelById(id); if (!lv) return;
    const pk = pairKey(lv);
    if (patch.price != null) patch = { ...patch, price: clampPrice(id, pairOf(lv).kind, patch.price) };
    if ('lots' in patch) patch = { lots: Math.min(POS.lots, Math.max(1, Math.round(patch.lots || 0))) };
    if (!pairOf(lv).lv && !('lots' in (edits.get(pk) || {}))) patch = { lots: lv.lots, ...patch };
    setEdit(pk, patch);
    chart.invalidate();
  }
  /** TP / SL позиции из её формы: { price } (null — снять) или { lots }. */
  function setPosLevel(kind, patch) {
    const key = posKey(kind);
    if ('lots' in patch) patch = { lots: Math.min(POS.lots, Math.max(1, Math.round(patch.lots || 0))) };
    if ('price' in patch && patch.price != null) patch = { price: clampPrice(POS_ID, kind, patch.price) };
    if (!firstLv(kind) && !('lots' in (edits.get(key) || {}))) patch = { lots: POS.lots, ...patch };
    setEdit(key, patch);
    chart.invalidate();
  }
  /** «+TP» / «+SL» у позиции: новый уровень, черновой до подтверждения.
   *  Цена — ROI 1 % от входа, у второго и дальше — 2 %, 3 %… (не на месте
   *  первого). Лоты — свободные лоты этого вида; позиция уже закрыта
   *  уровнями целиком — новый забирает половину у самого крупного (110 →
   *  55 + 55), и эта правка подтверждается вместе с ним.
   *  select: false — не выделять (добавили из шторки позиции). */
  function addLevel(kind, { select = true } = {}) {
    const same = POS.levels.filter((l) => l.kind === kind && lvLots(l) > 0);
    let lots = POS.lots - lotsUsed(kind);
    let split = null;
    if (lots < 1) {
      const big = same.reduce((a, l) => (lvLots(l) > lvLots(a) ? l : a), same[0]);
      const bl = big ? lvLots(big) : 0;
      if (bl < 2) { if (big && select) pendingLine = big.id; return POS_ID; }
      lots = Math.floor(bl / 2);
      setEdit(big.id, { lots: bl - lots });
      split = big.id;
    }
    const lv = { id: `L${++seq}`, kind, price: clampPrice(POS_ID, kind, priceFromRoi(POS_ID, kind, 1 + same.length)), lots, tif: 'gtc', isNew: true, split };
    POS.levels.push(lv);
    // уровень — линия позиции: выделена позиция, новая линия активна
    if (select) pendingLine = lv.id;
    chart.invalidate();
    return POS_ID;
  }
  /** Свич уровня в шторке позиции: выкл. — новый пропадает, выставленный
   *  снимается после подтверждения; вкл. — возвращается на прежнюю цену. */
  function toggleLevel(id, on) {
    const lv = levelById(id); if (!lv) return;
    if (!on && lv.isNew) {
      POS.levels.splice(POS.levels.indexOf(lv), 1);
      if (lv.split) { const e = edits.get(lv.split); if (e) { delete e.lots; if (!Object.keys(e).length) edits.delete(lv.split); } }
      edits.delete(id);
    } else if (!on) setEdit(id, { price: null });
    else { const e = edits.get(id); if (e) { delete e.price; if (!Object.keys(e).length) edits.delete(id); } }
    chart.invalidate();
  }
  /** TP / SL новой заявки (null — без него). */
  // не за ценой заявки: TP / SL — только со своей стороны от неё
  function setDraftLevel(kind, v) { if (draft) { draft[kind] = v == null ? null : clampPrice('draft', kind, v); chart.invalidate(); } }
  /** TP / SL выставленной заявки (null — снять); черновое до подтверждения. */
  function setOrderLevel(id, kind, v) { setEdit(id, { [kind]: v == null ? null : clampPrice(id, kind, v) }); chart.invalidate(); }
  /** «Удалить все» из корзины: заявки, TP / SL и новая заявка; undo — вернуть. */
  function clearAll() {
    const saved = { levels: [...POS.levels], orders: [...POS.orders], draft };
    const n = saved.levels.length + saved.orders.length + (draft ? 1 : 0);
    POS.levels.length = 0; POS.orders.length = 0; draft = null; selId = null; edits.clear();
    chart.invalidate();
    return {
      text: n ? 'Заявки, TP и SL сняты' : null,
      undo: () => { POS.levels.push(...saved.levels); POS.orders.push(...saved.orders); draft = saved.draft; chart.invalidate(); },
    };
  }
  function setDraft(patch) { if (draft) { Object.assign(draft, patch); chart.invalidate(); } }
  /** Срок, лимитная цена SL, защитный спред TP — черновые до подтверждения. */
  function setOpt(id, patch) { if (id === 'draft') setDraft(patch); else { setEdit(id, patch); chart.invalidate(); } }

  /* ── Отправка заявки и статусы ───────────────────────────────
     Метода «изменить» в API нет: правка цены или лотов — снять и выставить
     заново (CancelOrder + PlaceOrder). Пока биржа не ответила — «Отправка…»
     (PENDING_NEW); затем активна (NEW), частично исполнена
     (PARTIALLY_FILLED), у стоп-заявки — ожидает активации (WATCHING), или
     отклонена биржей (REJECTED_BY_EXCHANGE) — цена вне коридора. */
  const SEND_MS = 900;
  function send(o) {
    o.status = 'sending'; chart.invalidate();
    setTimeout(() => {
      const owner = ACCPOS.find((p) => p.orders.includes(o)); if (!owner) return;
      if (Math.abs(o.price - cur()) / cur() > BAND) {
        owner.orders.splice(owner.orders.indexOf(o), 1);
        if (selId === o.id) selId = null;
        edits.delete(o.id);
        onEvent({ kind: 'reject', id: o.id, text: `Биржа отклонила заявку: ${fmtPrice(o.price, 2)} ₽ вне ценового коридора (±${BAND * 100}% от рынка)` });
      } else {
        o.status = o.filled ? 'partial' : o.type === 'stop' ? 'watching' : 'new';
        onEvent({ kind: 'status', id: o.id });
      }
      chart.invalidate();
    }, SEND_MS);
  }

  function revert(id) {
    if (id === POS_ID) {
      dropNew();
      for (const l of POS.levels) edits.delete(l.id);
      for (const k of ['tp', 'sl']) edits.delete(`pos:${k}`);
      chart.invalidate(); return;
    }
    const lv = levelById(id);
    edits.delete(id);
    if (lv) edits.delete(pairKey(lv));
    chart.invalidate();
  }
  /** Применить правки выделенного (и его пары). Возвращает текст для тоста. */
  function commit(id) {
    const msgs = [];
    const apply = (obj, key, kind, lots) => {
        const e = edits.get(key); edits.delete(key);
        const L = COL[kind].lbl;
        if (obj?.isNew) {
          delete obj.isNew;
          if (e && 'price' in e && e.price == null) { POS.levels.splice(POS.levels.indexOf(obj), 1); return; }
          if (e) for (const k of ['price', 'lots', 'lim', 'spread', 'tif']) if (k in e) obj[k] = e[k];
          msgs.push(`${L} выставлен на ${fmtPrice(obj.price, 2)} ₽`);
          return;
        }
        if (!e) return;
        if (obj) {
          if ('price' in e && e.price == null) { POS.levels.splice(POS.levels.indexOf(obj), 1); msgs.push(`${L} снят${freeNote(kind)}`); return; }
          const moved = 'price' in e && e.price !== obj.price;
          const lotsCh = 'lots' in e && e.lots !== obj.lots;
          for (const k of ['price', 'lots', 'lim', 'spread', 'tif']) if (k in e) obj[k] = e[k];
          msgs.push(moved ? `${L} перенесён на ${fmtPrice(obj.price, 2)} ₽` : lotsCh ? `${L}: ${obj.lots} лот` : `${L} обновлён`);
        } else if (e.price != null) {
          POS.levels.push({ id: `L${++seq}`, kind, price: e.price, lots: e.lots ?? lots, tif: 'gtc' });
          msgs.push(`${L} выставлен на ${fmtPrice(e.price, 2)} ₽`);
        }
    };
    const lv = levelById(id);
    if (id === POS_ID) {
      // все уровни позиции (и новые, и правки), затем включённые без уровней
      for (const l of [...POS.levels]) apply(l, l.id, l.kind, l.lots);
      for (const k of ['tp', 'sl']) if (!firstLv(k)) apply(null, `pos:${k}`, k, POS.lots);
    } else if (lv) {
      const p = pairOf(lv); const pk = pairKey(lv);
      const split = lv.isNew ? lv.split : null;   // у кого новый уровень забрал лоты
      apply(lv, id, lv.kind, lv.lots);
      if (split) { const s = levelById(split); if (s) apply(s, split, s.kind, s.lots); }
      apply(p.lv, pk, p.kind, lv.lots);
      // сам уровень сняли — выделение уходит
      if (!levelById(id)) selId = null;
    } else {
      const o = orderById(id);
      const e = edits.get(id); edits.delete(id);
      if (o && e) {
        // цена, лоты, срок — заявку снимают и выставляют заново; TP / SL
        // заявки — отдельные SL / TP-заявки, саму её не трогают
        const resend = ['price', 'lots', 'tif'].some((k) => k in e && e[k] !== o[k]);
        for (const k of ['price', 'lots', 'tp', 'sl', 'tif']) if (k in e) o[k] = e[k];
        const extra = [o.tp != null && `TP ${fmtPrice(o.tp, 2)}`, o.sl != null && `SL ${fmtPrice(o.sl, 2)}`].filter(Boolean).join(', ');
        if (resend) { o.type = typeAt(o.side, o.price); send(o); }
        msgs.push(`${resend ? 'Заявка перевыставлена' : 'Заявка'}: ${o.lots} лот по ${fmtPrice(o.price, 2)} ₽${extra ? ` · ${extra}` : ''}`);
      }
    }
    chart.invalidate();
    return `${msgs.join(', ') || 'Без изменений'} · ${ACCS[accIdx].n}`;
  }
  /** Выставить новую заявку. Возвращает id лимитки (или null у рыночной) и текст. */
  function place() {
    if (!draft) return null;
    const d = draft; draft = null; selId = null;
    const what = d.side === 'buy' ? 'покупку' : 'продажу';
    const type = d.type === 'limit' ? typeAt(d.side, d.price) : 'market';
    const at = d.type === 'limit' ? `${type === 'stop' ? 'от' : 'по'} ${fmtPrice(d.price, 2)} ₽` : 'по рынку';
    const extra = [d.tp != null && `TP ${fmtPrice(d.tp, 2)}`, d.sl != null && `SL ${fmtPrice(d.sl, 2)}`].filter(Boolean).join(', ');
    let id = null;
    if (d.type === 'limit') {
      id = `O${++seq}`;
      const o = { id, side: d.side, price: d.price, lots: d.lots, tp: d.tp, sl: d.sl, type, tif: d.tif || 'day', filled: 0 };
      POS.orders.push(o);
      send(o);
    }
    chart.invalidate();
    return { id, text: `${type === 'stop' ? 'Стоп-заявка' : 'Заявка'} на ${what}: ${d.lots} лот ${at}${extra ? ` · ${extra}` : ''} · ${ACCS[accIdx].n}` };
  }
  /** Снять уровень, отменить ордер, убрать черновик. Возвращает { text, undo }. */
  function remove(id) {
    if (id === 'draft') { draft = null; selId = null; chart.invalidate(); return { text: null, undo: null }; }
    // у позиции корзина снимает активную линию — её TP / SL; позиция остаётся
    // выделенной (keep), активной становится соседняя линия
    if (id === POS_ID) {
      const lv = levelById(activeLine); if (!lv) return { text: null, undo: null, keep: true };
      edits.delete(lv.id);
      if (lv.isNew) { toggleLevel(lv.id, false); activeLine = null; return { text: null, undo: null, keep: true }; }
      const i = POS.levels.indexOf(lv); POS.levels.splice(i, 1);
      activeLine = null; chart.invalidate();
      return {
        text: `${COL[lv.kind].lbl} снят${freeNote(lv.kind)}`, keep: true,
        undo: () => { POS.levels.splice(Math.min(i, POS.levels.length), 0, lv); pendingLine = lv.id; chart.invalidate(); return POS_ID; },
      };
    }
    revert(id);
    const lv = levelById(id);
    // новый уровень — просто пропадает, отданные им лоты возвращаются
    if (lv?.isNew) { toggleLevel(id, false); selId = null; return { text: null, undo: null }; }
    if (lv) {
      const i = POS.levels.indexOf(lv); POS.levels.splice(i, 1); selId = null; chart.invalidate();
      return { text: `${COL[lv.kind].lbl} снят${freeNote(lv.kind)}`, undo: () => { POS.levels.splice(Math.min(i, POS.levels.length), 0, lv); chart.invalidate(); return lv.id; } };
    }
    const o = orderById(id);
    if (o) {
      const i = POS.orders.indexOf(o); POS.orders.splice(i, 1); selId = null; chart.invalidate();
      return { text: 'Заявка снята', undo: () => { POS.orders.splice(Math.min(i, POS.orders.length), 0, o); chart.invalidate(); return o.id; } };
    }
    return { text: null, undo: null };
  }
  function createDraft(side, price) {
    edits.clear();
    draft = { side, type: 'limit', price: r2(price), origin: r2(price), lots: 10, tp: null, sl: null, tif: 'day' };
    selId = 'draft';
    chart.invalidate();
  }
  /* ── Связанные линии выделенного объекта ─────────────────────
     Выделенный объект — группа линий: новая заявка или заявка со своими
     TP / SL, уровень позиции с парным, позиция со своими TP / SL. Вся
     группа подсвечена (related), ручка — только у активной линии
     (activeLine): её тянули или по ней тапнули. Тянуть можно любую. */
  let activeLine = null;
  let pendingLine = null;   // линия под последним тапом (objectAt) — станет активной
  function groupLines(id = selId) {
    const out = [];
    if (!id || !POS) return out;
    const add = (lid, kind, price) => { if (price != null) out.push({ lid, kind, price }); };
    if (id === 'draft') {
      if (!draft) return out;
      if (draft.type === 'limit') add('draft', 'main', draft.price);
      add('draft:tp', 'tp', draft.tp); add('draft:sl', 'sl', draft.sl);
    } else if (id === POS_ID) {
      for (const l of POS.levels) add(l.id, l.kind, eff(l.id, l).price);
      for (const k of ['tp', 'sl']) if (!firstLv(k)) add(`pos:${k}`, k, eff(`pos:${k}`, null).price);
    } else if (levelById(id)) {
      const lv = levelById(id); add(id, lv.kind, eff(id, lv).price);
      const p = pairOf(lv); const pk = pairKey(lv); add(pk, p.kind, eff(pk, p.lv).price);
    } else if (orderById(id)) {
      const o = orderById(id); const e = eff(id, o);
      add(id, 'main', e.price); add(`${id}:tp`, 'tp', e.tp); add(`${id}:sl`, 'sl', e.sl);
    }
    return out;
  }
  /** Цена линии группы выделенного: для каждой — свой сеттер и свои границы. */
  function setLinePrice(lid, v) {
    const id = selId;
    if (id === 'draft') {
      if (lid === 'draft') setPrice('draft', v);
      else setDraftLevel(lid.slice(6), v);
    } else if (id === POS_ID) {
      if (levelById(lid)) setPrice(lid, v);
      else setPosLevel(lid.slice(4), { price: v });
    } else if (levelById(id)) {
      if (lid === id) setPrice(id, v, { clamp: true });
      else setPair(id, { price: v });
    } else if (lid === id) setPrice(id, v);
    else setOrderLevel(id, lid.slice(id.length + 1), v);
  }
  function select(id) {
    // уровень позиции выделяется как позиция с этой линией активной
    if (levelById(id) || /^pos:/.test(id || '')) { pendingLine = id; id = POS_ID; }
    selId = id;
    const lines = groupLines(id);
    const main = id === POS_ID ? null : (lines.find((l) => l.lid === id || l.lid === 'draft') ?? lines[0])?.lid ?? null;
    activeLine = pendingLine && lines.some((l) => l.lid === pendingLine) ? pendingLine : main;
    pendingLine = null;
    chart.invalidate();
  }
  /** Ушли из торговли: правки отброшены, черновик убран. true — было что терять. */
  function leave() {
    const lost = anyDirty();
    dropNew();
    edits.clear(); draft = null; selId = null; drag = null;
    chart.invalidate();
    return lost;
  }

  /* ── Рисование ───────────────────────────────────────────── */
  /* Линии — в состояниях алерта (src/chart.js, drawAlerts; Figma Alert
     states), слева свой бейдж объекта:
       default  — пунктир 1/2, приглушён (ALERT_DEFAULT); пока выделен другой
                  объект торговли — гаснет целиком (ALERT_OTHERS);
       selected — подложка 8 цвета линии, пунктир 1/1, drag handle 16 × 2.5
                  посередине, на шкале бейдж-обводка с ценой;
       pressed  — палец на линии: подложка 20, без handle, бейдж на шкале
                  залит, у шкалы проценты (TP / SL — результат от цены
                  позиции, ордер и заявка — от текущей цены).
     Своё, чего у алерта нет: пока цену двигают и не подтвердили, старое
     место остаётся призраком, а полоса между старой и новой ценой залита
     тоном линии (3.5). */
  const ctx = () => chart.ctx;
  const visible = (y) => y >= -12 && y <= chart.priceH + 12;
  const LINE_H = 20;            // полоса нажатой линии, как ALERT_H
  const ALERT_DEFAULT = 0.56;
  const ALERT_OTHERS = 0.7;
  const GHOST = 0.35;
  const TONE = {
    pos: { line: DS['text-positive-default'], fill: DS['bg-positive-default'], txt: '#3FCF98', tint: DS['alpha-positive-8'], area: DS['alpha-positive-16'], pct: DS['text-positive-hover'] },
    neg: { line: DS['text-negative-default'], fill: DS['bg-negative-default'], txt: '#FF7A7C', tint: DS['alpha-negative-8'], area: DS['alpha-negative-16'], pct: DS['text-negative-hover'] },
  };
  const toneOf = (kind, side) => (kind === 'tp' || side === 'buy' ? TONE.pos : TONE.neg);

  // бейдж: скруглён слева, клюв справа; возвращает x острия
  function badgePath(c, x0, y, w, r) {
    const top = y - 10; const bot = y + 10; const xr = x0 + w;
    c.beginPath(); c.moveTo(x0 + r, top); c.lineTo(xr, top); c.quadraticCurveTo(xr + 3.4, top, xr + 4.6, top + 3.3);
    c.lineTo(xr + 6.4, y - 1.6); c.quadraticCurveTo(xr + 7, y, xr + 6.4, y + 1.6); c.lineTo(xr + 4.6, bot - 3.3);
    c.quadraticCurveTo(xr + 3.4, bot, xr, bot); c.lineTo(x0 + r, bot); c.arcTo(x0, bot, x0, bot - r, r);
    c.lineTo(x0, top + r); c.arcTo(x0, top, x0 + r, top, r); c.closePath();
    return xr + 7;
  }
  function innerPath(c, xs, xr, y) {
    c.beginPath(); c.moveTo(xs, y - 9); c.lineTo(xr + 0.6, y - 9); c.quadraticCurveTo(xr + 2.9, y - 9, xr + 3.7, y - 6.8);
    c.lineTo(xr + 5.6, y - 1.1); c.quadraticCurveTo(xr + 5.95, y, xr + 5.6, y + 1.1); c.lineTo(xr + 3.7, y + 6.8);
    c.quadraticCurveTo(xr + 2.9, y + 9, xr + 0.6, y + 9); c.lineTo(xs, y + 9); c.closePath();
  }
  function text(t, x, y, size, weight, color, align = 'center') {
    const c = ctx();
    chart._font(weight, size, size >= 12 ? -0.12 : 0.054);
    c.fillStyle = color; c.textBaseline = 'alphabetic';
    chart._tnum(t, x, chart._mid(y, size), align);
  }
  function solid(x1, x2, y, col) {
    const c = ctx(); c.save(); c.strokeStyle = col; c.lineWidth = 1; const yy = chart._snap(y, 1);
    c.beginPath(); c.moveTo(x1, yy); c.lineTo(x2, yy); c.stroke(); c.restore();
  }

  /* бейджи слева — у каждого объекта свой; возвращают x острия */
  // TP / SL: [TP|100›] — залитая метка, тёмное тело с лотами
  function tpslBadge(y, kind, lots) {
    const c = ctx(); const L = COL[kind]; chart._font(600, 12, -0.12);
    const t = String(lots); const wc = Math.max(22, chart._tnumWidth(t) + 10); const x0 = 4; const wl = 22;
    const xe = badgePath(c, x0, y, wl + wc, 4); c.fillStyle = L.fill; c.fill();
    innerPath(c, x0 + wl, x0 + wl + wc, y); c.fillStyle = BODY; c.fill();
    text(L.lbl, x0 + wl / 2, y, 12, 600, '#FFFFFF');
    text(t, x0 + wl + wc / 2 + 1, y, 12, 600, L.txt);
    return xe;
  }
  // заявка: контур стороны, число ордеров у группы или лоты. Всегда
  // аутлайновый — при выделении, нажатии и перетаскивании не заливается
  // (меняется только сама линия)
  // стоп-заявка — контур пунктиром: сработает, когда цена дойдёт до линии
  function orderBadge(y, side, t, stop = false) {
    const T = toneOf(null, side); const c = ctx();
    chart._font(500, 12, -0.12); const w = Math.max(14, chart._tnumWidth(t) + 8);
    const xe = badgePath(c, 4.5, y, w, 4);
    c.fillStyle = BG; c.fill(); c.strokeStyle = T.line; c.lineWidth = 1;
    if (stop) c.setLineDash([2, 2]);
    c.stroke(); c.setLineDash([]);
    text(t, 4.5 + w / 2 + 1, y, 12, 500, T.txt);
    return xe;
  }
  // лоты на бейдже заявки: частично исполненная — «10/30»
  const orderText = (o, lots) => (o.filled ? `${o.filled}/${lots}` : String(lots));
  // в отправке — бледнее, пока биржа не ответила
  const SENDING = 0.45;
  // новая заявка — такой же аутлайновый бейдж с лотами
  function draftBadge(y, side, lots, stop) {
    return orderBadge(y, side, String(lots || 0), stop);
  }

  /** Проценты у шкалы нажатой линии — как .Line.Position.Results у алерта. */
  function pctOf(v, right, unit = '%', t = `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2).replace('.', ',')}`) {
    chart._font(400, 10, 0);
    const tw = chart._tnumWidth(t);
    return { text: t, tw, right, unit, left: right - (2 + tw + 2 + 8 + 2), color: v >= 0 ? TONE.pos.pct : TONE.neg.pct };
  }
  /* PnL в рублях (настройка «PnL позиции в %» выключена) — полностью,
     до копеек, с разрядами: «+12 345,67» */
  const rubText = (v) => `${v >= 0 ? '+' : '−'}${fmtPrice(Math.abs(v), 2, true)}`;
  const pnlPct = () => !!chart.look.pnlPct;
  // результат на нажатой линии TP / SL: рубли или %
  const pctText = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2).replace('.', ',')}%`;
  /* Плашка результата справа от бейджа — как у позиции: подложка
     rgba(26,26,31,.8), 9 / Regular, зелёным в плюсе, красным в минусе.
     Возвращает правый край. */
  function pnlChip(x, y, v, s) {
    const c = ctx();
    chart._font(400, 9, 0.054); const cw = chart._tnumWidth(s) + 6;
    chart._roundRect(x, y - 8, cw, 16, 4); c.fillStyle = 'rgba(26,26,31,.8)'; c.fill();
    text(s, x + cw / 2, y, 9, 400, v >= 0 ? COL.tp.txt : COL.sl.txt);
    return x + cw;
  }
  /** Результат уровня TP / SL по настройке «PnL позиции в %»: [число, текст]. */
  const levelResult = (o) => (pnlPct() ? [o.pct(), pctText(o.pct())] : [o.money(), `${rubText(o.money())}\u2009₽`]);
  const resultOf = (o, right) => (o.money && !pnlPct() ? pctOf(o.money(), right, '₽', rubText(o.money())) : pctOf(o.pct(), right));

  /**
   * Линия объекта в состоянии state. o: { id, y, price, tone, badge(y) → x,
   * pct: () → число }. dim — множитель прозрачности (призрак, «другие»).
   */
  function drawLine(o, state, dim = 1, band = true) {
    const { y, tone: T } = o;
    if (!visible(y)) return;
    const c = ctx(); c.save(); c.globalAlpha *= dim;
    const right = chart.plotW;
    const badgeLeft = chart.w - 2 - 46;
    if (state === 'default') {
      const xe = o.badge(y);
      c.save(); c.globalAlpha *= ALERT_DEFAULT;
      chart._dashed(xe + 2, y, right, y, T.line, [1, 2]);
      c.restore();
      c.restore();
      return;
    }
    const pressed = state === 'pressed';
    // у TP / SL результат — плашкой у бейджа (активная и перетаскиваемая
    // линия, как PnL позиции); у заявки на шкале остаётся % от рынка
    const chip = o.money && (pressed || state === 'selected');
    const pct = pressed && !o.money ? resultOf(o, right) : null;
    // сдвинутая линия — без своей подложки: фон один, между старым и новым местом
    if (band) {
      const bandH = pressed ? LINE_H : 8;
      c.fillStyle = T.tint;
      chart._roundRect(0, y - bandH / 2, right, bandH, 4);
      c.fill();
    }
    let xe = o.badge(y);
    if (chip) { const [v, s] = levelResult(o); xe = pnlChip(xe + 4, y, v, s); }
    const end = pct ? pct.left : right;
    if (state === 'selected') {
      // drag handle 16 × 2.5 посередине свободной части линии, отступ 4
      const hx = (xe + right) / 2 - 8;
      chart._dashed(xe + 2, y, hx - 4, y, T.line, [1, 1]);
      chart._dashed(hx + 20, y, end, y, T.line, [1, 1]);
      c.fillStyle = T.line;
      chart._roundRect(hx, y - 1.25, 16, 2.5, 1.25);
      c.fill();
    } else chart._dashed(xe + 2, y, end, y, T.line, [1, 1]);
    if (pct) {
      c.fillStyle = pct.color; c.textBaseline = 'alphabetic';
      chart._font(400, 10, 0); chart._tnum(pct.text, pct.left + 2, chart._mid(y, 10), 'left');
      chart._font(400, 11, -0.055); c.textAlign = 'center'; c.fillText(pct.unit, pct.right - 2 - 4, chart._mid(y, 11));
    }
    // бейдж цены на шкале: у выделенной — обводка, у нажатой — залит
    if (pressed) {
      chart._roundRect(badgeLeft, y - LINE_H / 2, 46, LINE_H, 4);
      c.fillStyle = T.fill; c.fill();
      text(fmtPrice(o.price, 2), badgeLeft + 23, y, 9, 400, DS['text-ondark-default']);
    } else chart._pill(badgeLeft, y, 46, T.line, fmtPrice(o.price, 2));
    c.restore();
  }

  /** Сдвинутый, но не подтверждённый объект: призрак, полоса между ценами, линия на новом месте. */
  function drawWithGhost(oldO, newO, state, dim) {
    if (newO && oldO && newO.price !== oldO.price) {
      const y1 = oldO.y; const y2 = newO.y;
      const c = ctx(); c.save(); c.globalAlpha *= dim;
      c.fillStyle = newO.tone.area; c.fillRect(0, Math.min(y1, y2), chart.plotW, Math.abs(y2 - y1));
      c.restore();
    }
    const moved = !!(oldO && newO && newO.price !== oldO.price);
    if (oldO && (!newO || moved)) drawLine(oldO, 'default', dim * GHOST);
    if (newO) drawLine(newO, state, dim, !moved);
  }

  const lastP = () => cur();
  const fromLast = (p) => ((p - lastP()) / lastP()) * 100;
  // состояние линии: активная — selected / pressed, остальные в группе
  // выделенного — related (подсветка без ручки), прочие — default
  let grp = new Set();
  const lineState = (lid) => (!grp.has(lid) ? 'default' : lid === activeLine ? (drag?.lid === lid ? 'pressed' : 'selected') : 'related');
  // у выделенной позиции её TP / SL — часть правки: не гаснут
  const dimOf = (id) => (selId && selId !== id && !grp.has(id) ? ALERT_OTHERS : 1);

  function levelLine(lv, price, lots, idForPct = lv.id) {
    return {
      id: lv.id, y: chart.yOf(price), price, tone: toneOf(lv.kind),
      badge: (y) => tpslBadge(y, lv.kind, lots), pct: () => pctAt(idForPct, price), money: () => pnlAt(idForPct, price, lots),
    };
  }

  /* позиция: [лоты›] + результат, зелёный в плюсе, красный в минусе.
     По умолчанию в рублях, полностью до копеек («+12 345,67 ₽»).
     «PnL позиции в %» в настройках графика — в процентах, как раньше. */
  function drawPosition() {
    const y = chart.yOf(POS.entry); if (!visible(y)) return;
    const pc = pctAt(null, cur()); const rub = pnlAt(null, cur(), POS.lots);
    const up = (pnlPct() ? pc : rub) >= 0;
    // бейдж, линия и подложка — сторона позиции (лонг зелёный, шорт
    // красный); результат в % — своим цветом: в плюсе или в минусе
    const long = POS.side === 'long';
    const fill = long ? COL.tp.fill : COL.sl.fill;
    const c = ctx(); c.save();
    const on = selId === POS_ID;
    if (selId && !on) c.globalAlpha *= ALERT_OTHERS;
    // выделенная позиция — подложка 8 цвета результата, как у выделенной линии
    if (on) { c.fillStyle = (long ? TONE.pos : TONE.neg).tint; chart._roundRect(0, y - 4, chart.plotW, 8, 4); c.fill(); }
    const b = chart._badge(4, y, String(POS.lots), fill, '#FFFFFF', 12, 600, -0.12, 1);
    const s = pnlPct() ? pctText(pc) : `${rubText(rub)}\u2009₽`;
    const xr = pnlChip(b.right + 4, y, up ? 1 : -1, s);
    solid(xr + 2, chart.plotW, y, long ? 'rgba(30,169,119,.6)' : 'rgba(232,65,68,.6)');
    c.restore();
  }
  function drawOrders() {
    const sel = orderById(selId);
    // невыделенные одной цены — одним бейджем с числом ордеров
    const g = new Map();
    for (const o of POS.orders) {
      if (o === sel) continue;
      const e = eff(o.id, o);
      const k = o.side + e.price; const G = g.get(k) || { side: o.side, price: e.price, n: 0, lots: 0, ids: [] };
      G.n++; G.lots += e.lots; G.ids.push(o); g.set(k, G);
    }
    for (const G of g.values()) {
      const one = G.ids[0];
      const line = (price) => ({ id: one.id, y: chart.yOf(price), price, tone: toneOf(null, G.side), badge: (y) => orderBadge(y, G.side, G.n > 1 ? String(G.n) : orderText(one, G.lots), otype(one) === 'stop'), pct: () => fromLast(price) });
      const moved = G.n === 1 && dirtyOne(one.id, one);
      drawWithGhost(moved ? line(one.price) : null, line(G.price), 'default', dimOf(one.id) * (one.status === 'sending' ? SENDING : 1));
    }
    // TP / SL заявок — тонкими линиями с лотами заявки; у выделенной — ярче
    for (const o of POS.orders) {
      const e = eff(o.id, o);
      for (const k of ['tp', 'sl']) {
        const v = e[k]; if (v == null) continue;
        const d = o === sel ? 1 : selId ? ALERT_OTHERS * 0.6 : 0.8;
        drawLine({ id: `${o.id}-${k}`, y: chart.yOf(v), price: v, tone: toneOf(k), badge: (y) => tpslBadge(y, k, e.lots), pct: () => pctAt(o.id, v), money: () => pnlAt(o.id, v, e.lots) }, lineState(`${o.id}:${k}`), d);
      }
    }
    if (sel) {
      const e = eff(sel.id, sel);
      const line = (price, lots, stop) => ({ id: sel.id, y: chart.yOf(price), price, tone: toneOf(null, sel.side), badge: (y) => orderBadge(y, sel.side, orderText(sel, lots), stop), pct: () => fromLast(price) });
      drawWithGhost(line(sel.price, sel.lots, sel.type === 'stop'), line(e.price, e.lots, otype(sel) === 'stop'), lineState(sel.id), sel.status === 'sending' ? SENDING : 1);
    }
  }
  function drawDraft() {
    if (!draft) return;
    const on = selId === 'draft';
    if (draft.type === 'limit') {
      const p = draft.price;
      const mk = (q) => ({ id: 'draft', y: chart.yOf(q), price: q, tone: toneOf(null, draft.side), badge: (y) => draftBadge(y, draft.side, draft.lots, typeAt(draft.side, q) === 'stop'), pct: () => fromLast(q) });
      // v.4 «перетаскивание»: на месте, где заявку поставили, — призрак,
      // между ценами — полоса стороны
      drawWithGhost(on && draft.origin != null ? mk(draft.origin) : null, mk(p), lineState('draft'), on ? 1 : ALERT_OTHERS);
    }
    // TP / SL новой заявки — тонкими линиями, двигаются из формы
    for (const k of ['tp', 'sl']) {
      if (draft[k] == null) continue;
      const v = draft[k];
      drawLine({ id: `draft-${k}`, y: chart.yOf(v), price: v, tone: toneOf(k), badge: (y) => tpslBadge(y, k, draft.lots), pct: () => pctAt('draft', v), money: () => pnlAt('draft', v, draft.lots) }, lineState(`draft:${k}`), on ? 1 : ALERT_OTHERS);
    }
  }

  const layer = {
    drawOver() {
      if (!POS || !chart.series) return;
      const c = ctx(); c.save(); c.beginPath(); c.rect(0, 0, chart.w, chart.priceH); c.clip();
      grp = new Set(groupLines().map((l) => l.lid));
      drawPosition();
      drawOrders();
      // линии выделенной группы — последними, поверх соседей
      const levels = [...POS.levels].sort((a, b) => grp.has(a.id) - grp.has(b.id));
      for (const lv of levels) {
        const e = eff(lv.id, lv);
        drawWithGhost(levelLine(lv, lv.price, lv.lots), e.price == null ? null : levelLine(lv, e.price, e.lots), lineState(lv.id), dimOf(lv.id));
      }
      // ещё не выставленная пара уровня — пунктиром, пока правку не подтвердили
      for (const lv of POS.levels) {
        const p = pairOf(lv);
        if (p.lv) continue;
        const e = edits.get(`new:${lv.id}`);
        if (e?.price != null) drawLine(levelLine({ id: `new:${lv.id}`, kind: p.kind }, e.price, e.lots ?? lv.lots, lv.id), lineState(`new:${lv.id}`), 1);
      }
      // TP / SL, включённые в шторке позиции и ещё не подтверждённые
      for (const k of ['tp', 'sl']) {
        if (firstLv(k)) continue;
        const e = edits.get(`pos:${k}`);
        if (e?.price != null) drawLine(levelLine({ id: `pos:${k}`, kind: k }, e.price, e.lots ?? POS.lots, POS_ID), lineState(`pos:${k}`), 1);
      }
      drawDraft();
      c.restore();
    },
    // цены, которые автомасштаб держит в кадре
    scalePrices() {
      if (!POS) return null;
      const a = [POS.entry, ...POS.levels.map((l) => l.price)];
      for (const e of edits.values()) if (e.price != null) a.push(e.price);
      if (draft) { if (draft.type === 'limit') a.push(draft.price); if (draft.tp != null) a.push(draft.tp); if (draft.sl != null) a.push(draft.sl); }
      const o = orderById(selId); if (o) a.push(eff(o.id, o).price);
      return a;
    },
  };
  chart.trade = layer;

  /* ── Жесты (вызывает src/app.js) ─────────────────────────── */
  /** Объект под пальцем: TP / SL, ордер, линия новой заявки. */
  /** Линия группы выделенного под пальцем (или null). */
  function groupLineAt(p) {
    let best = null; let bd = HIT;
    for (const l of groupLines()) { const d = Math.abs(p.y - chart.yOf(l.price)); if (d < bd) { bd = d; best = l; } }
    return best;
  }
  function objectAt(p) {
    if (!POS || p.x > chart.plotW) return null;
    pendingLine = null;
    // сначала — линии выделенной группы: тап по её TP / SL делает их активными
    const own = selId && groupLineAt(p);
    if (own) { pendingLine = own.lid; return selId; }
    let best = null; let bd = HIT; let bestLine = null;
    const test = (id, price, lid = id) => { if (price == null) return; const d = Math.abs(p.y - chart.yOf(price)); if (d < bd) { bd = d; best = id; bestLine = lid; } };
    if (draft) {
      if (draft.type === 'limit') test('draft', draft.price);
      for (const k of ['tp', 'sl']) test('draft', draft[k], `draft:${k}`);
    }
    for (const l of POS.levels) test(POS_ID, eff(l.id, l).price, l.id);
    for (const o of POS.orders) {
      const e = eff(o.id, o);
      test(o.id, e.price);
      for (const k of ['tp', 'sl']) test(o.id, e[k], `${o.id}:${k}`);
    }
    test(POS_ID, POS.entry, null);   // последней: на равном расстоянии уступает уровням
    pendingLine = bestLine;
    return best;
  }

  /** Палец опустился на линию выделенной группы — тянем её (позицию — нет). */
  function down(p) {
    if (!selId || p.x > chart.plotW) return false;
    const l = groupLineAt(p); if (!l) return false;
    // другая линия группы стала активной — тулбар (корзина, цвет ✓) и шторка за ней
    const changed = activeLine !== l.lid;
    activeLine = l.lid;
    if (changed) onChange();
    drag = { id: selId, lid: l.lid, sy: p.y, y0: chart.yOf(l.price), moved: false };
    chart.invalidate();   // состояние pressed — сразу под пальцем, как у алерта
    return true;
  }
  function move(p) {
    if (!drag) return false;
    const dy = p.y - drag.sy;
    if (!drag.moved && Math.abs(dy) < SLOP) return true;
    drag.moved = true;
    setLinePrice(drag.lid, chart.priceAt(drag.y0 + dy));
    onChange();
    return true;
  }
  function up() { const d = drag; drag = null; chart.invalidate(); if (d?.moved) onChange(); return !!d; }

  return {
    initPositions,
    get selected() { return selId; },
    get account() { return accIdx; },
    get position() { return POS; },
    get hasDraft() { return !!draft; },
    get dragging() { return !!drag; },
    set onChange(fn) { onChange = fn; },
    set onEvent(fn) { onEvent = fn; },
    setAccount(i) { if (i !== accIdx) usePos(i); },
    accountName: (i = accIdx) => ACCS[i].n,
    list, get, dirty, objectAt, select, leave,
    setPrice, setLots, setPair, setDraft, setOpt, checkOrder, setDraftLevel, setOrderLevel, setPosLevel, addLevel, toggleLevel, clearAll, revert, commit, place, remove, createDraft,
    lotsUsed, lotsOk, posDirtyKinds, freeLots,
    // вид активной линии выделенного (tp / sl / main) — цвет кнопки
    get activeKind() { return groupLines().find((l) => l.lid === activeLine)?.kind ?? null; },
    // активная линия выделенного: у позиции — id её TP / SL (или pos:tp)
    get activeLine() { return activeLine; },
    get activeLevel() { return selId === POS_ID && levelById(activeLine) ? activeLine : null; },
    down, move, up,
    pnlAt, pctAt, roiOf, priceFromRoi, roiMax, roiMin, validLevel, sideHint, baseOf,
    // для проверок
    _debug: () => ({ POS, selId, draft, edits: [...edits], levels: POS.levels.map((l) => ({ id: l.id, kind: l.kind, y: chart.yOf(eff(l.id, l).price ?? l.price) })), orders: POS.orders.map((o) => ({ id: o.id, y: chart.yOf(eff(o.id, o).price) })) }),
  };
}
