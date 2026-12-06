/* Админка ВЕЗУ Голос: вход через Telegram, проверка карточек, заявки. */
(function () {
  'use strict';
  var CFG = window.VG_CFG || {}, BASE = (CFG.SUPABASE_URL || '').replace(/\/$/, ''), KEY = CFG.SUPABASE_KEY || '';
  var TONS = { 500: 'До 500 кг', 1000: 'До 1 тонны', 2000: 'До 2 тонн', 3000: 'До 3 тонн', 5000: 'До 5 тонн' };
  var state = { session: null, tab: 'pending', pending: [], drivers: [], requests: [], changes: [], support: [], consents: null, log: [], openThread: '', threadMsgs: {}, err: '', notice: '', linked: false, bot: 'vezu_orders_bot', login: null, search: { drivers: '', requests: '' }, searchCaret: null };

  function ls(k, v) {
    try {
      if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null');
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v));
    } catch (e) { return null; }
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function $(id) { return document.getElementById(id); }
  function phoneDigits(s) {
    var d = String(s || '').replace(/\D/g, '');
    if (d.length && d[0] === '8') d = '7' + d.slice(1);
    if (d.length && d[0] !== '7') d = '7' + d;
    return d.slice(0, 11);
  }
  function fmtPhone(p) {
    var d = phoneDigits(p);
    if (!d) return '';
    var rest = d[0] === '7' ? d.slice(1) : d;
    var out = '+7';
    if (rest.length) out += ' ' + rest.slice(0, 3);
    if (rest.length > 3) out += ' ' + rest.slice(3, 6);
    if (rest.length > 6) out += ' ' + rest.slice(6, 8);
    if (rest.length > 8) out += ' ' + rest.slice(8, 10);
    return out;
  }
  function searchDigits(s) { return String(s || '').replace(/\D/g, ''); }
  function phoneVariants(d) {
    d = String(d || '');
    var out = [d];
    /* префикс 8/+7 снимаем только когда уже есть часть номера, иначе «87» не должно показать всех */
    if (d.length >= 4 && (d[0] === '8' || d[0] === '7')) {
      if (d[0] === '8') out.push('7' + d.slice(1));
      out.push(d.slice(1));
    }
    return out;
  }
  function phoneMatch(stored, query) {
    var q = searchDigits(query);
    if (!q) return true;
    var s = searchDigits(stored);
    var qv = phoneVariants(q), sv = phoneVariants(s), i, j;
    for (i = 0; i < qv.length; i++) {
      if (!qv[i]) continue;
      if (s.indexOf(qv[i]) >= 0) return true;
      for (j = 0; j < sv.length; j++) { if (sv[j].indexOf(qv[i]) >= 0) return true; }
    }
    return false;
  }
  function phoneOfDriver(d) {
    return [d && d.phone, d && d.pending && d.pending.phone].filter(Boolean).join(' ');
  }
  function filterByPhone(list, getPhone, q) {
    if (!searchDigits(q)) return list.slice();
    return (list || []).filter(function (x) { return phoneMatch(getPhone(x), q); });
  }
  function searchBox(kind, found) {
    var q = state.search[kind] || '';
    var has = !!searchDigits(q);
    var count = !has ? '' : (found ? ('Найдено: ' + found) : 'Ничего не найдено');
    return '<div class="admin-search">' +
      '<label class="admin-search-lab" for="adm-phone">Поиск по телефону</label>' +
      '<div class="admin-search-row">' +
      '<input class="inp" id="adm-phone" type="tel" inputmode="tel" autocomplete="off" placeholder="701 123, 8 701…, +7 (701)…" value="' + esc(q) + '">' +
      '<button type="button" class="admin-search-clear" id="adm-phone-clear"' + (q ? '' : ' hidden') + ' aria-label="Очистить поиск">✕</button>' +
      '</div>' +
      (has ? '<p class="admin-search-count" id="adm-phone-count">' + count + '</p>' : '') +
      '</div>';
  }

  function photoUrl(path) { return path ? BASE + '/storage/v1/object/public/vg_photos/' + path : ''; }
  function priceFmt(n) {
    if (n == null || n === '') return 'договорная';
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸';
  }
  function humanErr(m) {
    m = String(m || '');
    if (/no_session/.test(m)) return 'Сессия истекла, войдите снова';
    if (/not_approved/.test(m)) return 'Водитель ещё не одобрен';
    if (/busy/.test(m)) return 'У водителя уже есть заявка в работе';
    if (/already/.test(m)) return 'Заявка уже занята или закрыта';
    if (/need_price|bad_price/.test(m)) return 'Укажите цену от 500 ₸';
    if (/need_date|bad_date/.test(m)) return 'Укажите дату оплаты';
    if (/bad_add/.test(m)) return 'Не удалось продлить оплату';
    if (/phone_taken/.test(m)) return 'Этот телефон уже занят';
    if (/bad_phone/.test(m)) return 'Телефон нужен в формате +7 7XX XXX XX XX';
    if (/bad_field/.test(m)) return 'Это поле нельзя менять';
    if (/no_fields|no_changes/.test(m)) return 'Ничего не изменено';
    if (/bad_confirm/.test(m)) return 'Чтобы удалить, введите госномер или слово УДАЛИТЬ';
    if (/no_change/.test(m)) return 'Заявка на изменение не найдена';
    if (/bad_tonnage/.test(m)) return 'Тоннаж: 500, 1000, 2000, 3000 или 5000 кг';
    if (/bad_city/.test(m)) return 'Укажите город';
    if (/bad_text/.test(m)) return 'Введите текст';
    if (/violates check constraint/.test(m)) return 'Недопустимое значение (проверьте цену от 500 ₸, статус, тоннаж)';
    if (/Failed to fetch|NetworkError/i.test(m)) return 'Нет связи, попробуйте ещё раз';
    return m || 'Ошибка';
  }
  function rpc(fn, args) {
    return fetch(BASE + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { apikey: KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(args || {})
    }).then(function (r) {
      return r.text().then(function (t) {
        var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = t; }
        if (!r.ok) throw new Error(humanErr((j && (j.message || j.msg)) || t));
        return j;
      });
    });
  }
  function session() { return state.session; }
  function logout() { state.session = null; ls('vg-admin-session', null); render(); }


  var TON_LIST = [500, 1000, 2000, 3000, 5000];
  var ST_REQ = { open: 'Открыта', taken: 'В работе', delivered: 'Доставлена', done: 'Выполнена', cancelled: 'Отменена', expired: 'Истекла' };
  var ST_RESP = { pending: 'ждёт', accepted: 'принят', declined: 'отклонён', withdrawn: 'отозван', expired: 'истёк', superseded: 'заменён' };
  var FIELD_RU = { name: 'Имя', car: 'Автомобиль', phone: 'Телефон', plate: 'Госномер', tonnage_kg: 'Тоннаж', city: 'Город', photo_path: 'Фото' };

  var FIELD_ORDER = ['name', 'car', 'phone', 'plate', 'tonnage_kg', 'city', 'photo_path'];
  var FIELD_ALIASES = { full_name: 'name', driver_name: 'name', fio: 'name', car_model: 'car', car_name: 'car', auto: 'car', vehicle: 'car', car_brand: 'car' };
  function normFields(f) {
    var out = {};
    Object.keys(f || {}).forEach(function (k) { out[FIELD_ALIASES[k] || k] = f[k]; });
    return out;
  }
  function emptyVal(v) { return v == null || String(v).trim() === ''; }
  function fieldShow(k, v) {
    if (k === 'photo_path') return v ? '<img class="admin-thumb" src="' + esc(photoUrl(v)) + '" alt="">' : '<span class="chg-empty">нет</span>';
    if (emptyVal(v)) return '<span class="chg-empty">не указано</span>';
    if (k === 'phone') return esc(fmtPhone(v));
    if (k === 'tonnage_kg') return esc(TONS[v] || v);
    return esc(v);
  }
  function diffRows(cur, fields, ready) {
    if (ready && ready.length) return ready;
    var f = normFields(fields || {}), keys;
    keys = FIELD_ORDER.filter(function (k) { return Object.prototype.hasOwnProperty.call(f, k); });
    Object.keys(f).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
    return keys.map(function (k) { return { key: k, label: FIELD_RU[k] || k, from: cur ? cur[k] : null, to: f[k] }; })
      .filter(function (r) { return String(r.from == null ? '' : r.from) !== String(r.to == null ? '' : r.to); });
  }
  function changeDiffHtml(cur, fields, ready) {
    var rows = diffRows(cur || {}, fields || {}, ready);
    if (!rows.length) return '<p class="notice chg-miss">В заявке нет отличающихся полей.</p>';
    var shown = {};
    rows.forEach(function (r) { shown[r.key] = 1; });
    var rest = FIELD_ORDER.filter(function (k) { return !shown[k] && k !== 'photo_path'; });
    return '<div class="chg-list"><p class="chg-head">Что изменилось</p>' + rows.map(function (r) {
      return '<div class="chg-row" data-chg="' + esc(r.key) + '"><p class="chg-lab">' + esc(r.label || FIELD_RU[r.key] || r.key) + '</p>' +
        '<div class="chg-pair"><div class="chg-from"><span>Было</span><div>' + fieldShow(r.key, r.from) + '</div></div>' +
        '<div class="chg-arrow" aria-hidden="true">→</div>' +
        '<div class="chg-to"><span>Стало</span><div>' + fieldShow(r.key, r.to) + '</div></div></div></div>';
    }).join('') +
      (rest.length ? '<details class="admin-more"><summary>Остальные поля без изменений</summary><p class="admin-meta">' +
        rest.map(function (k) { return esc(FIELD_RU[k] || k) + ': ' + (emptyVal((cur || {})[k]) ? 'не указано' : fieldShow(k, cur[k])); }).join(' · ') +
        '</p></details>' : '') + '</div>';
  }
  function isRegPending(d) {
    return d.mod_status === 'pending' || d.mod_status === 'rejected';
  }
  function pendingChangeOf(d) {
    if (d.pending_change) return d.pending_change;
    if (!d.change_id || !state.changes) return null;
    var i, c;
    for (i = 0; i < state.changes.length; i++) {
      c = state.changes[i];
      if (c.id === d.change_id || (c.driver && c.driver.id === d.id)) return c;
    }
    return null;
  }
  function fmtDt(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' }); } catch (e) { return ''; }
  }
  function badge(st) {
    var map = { pending: 'На проверке', approved: 'Одобрен', rejected: 'Отклонён / исправить' };
    return '<span class="badge ' + esc(st || 'pending') + '">' + esc(map[st] || st || '') + '</span>';
  }
  function tonSelect(v, f) {
    return '<select class="inp" data-f="' + f + '">' + TON_LIST.map(function (t) {
      return '<option value="' + t + '"' + (+v === t ? ' selected' : '') + '>' + esc(TONS[t]) + '</option>';
    }).join('') + '</select>';
  }
  function selOpts(map, cur, f) {
    return '<select class="inp" data-f="' + f + '">' + Object.keys(map).map(function (k) {
      return '<option value="' + esc(k) + '"' + (k === cur ? ' selected' : '') + '>' + esc(map[k]) + '</option>';
    }).join('') + '</select>';
  }
  function photoOf(d) {
    var path = (d.pending && d.pending.photo_path) || d.photo_path;
    return path ? '<img class="admin-photo" src="' + esc(photoUrl(path)) + '" alt="Фото машины">' : '<p class="admin-meta">Фото ещё нет</p>';
  }
  function livePending(d) {
    var live = (d.phone ? fmtPhone(d.phone) : 'нет телефона') + ' · ' + (d.plate || 'без номера') + ' · ' + (TONS[d.tonnage_kg] || '') + ' · ' + (d.city || '');
    var p = d.pending;
    if (!p || !isRegPending(d)) return '<p class="admin-meta">' + esc(live) + '</p>';
    var pend = (p.phone ? fmtPhone(p.phone) : '') + ' · ' + (p.plate || '') + ' · ' + (TONS[p.tonnage_kg] || '') + ' · ' + (p.city || '');
    if (pend === live) return '<p class="admin-meta">' + esc(live) + '</p>';
    return '<p class="admin-meta">Сейчас: ' + esc(live) + '</p><p class="admin-meta">Новые данные: ' + esc(pend) + '</p>';
  }
  function driverForm(d) {
    var p = d.pending || {};
    return '<div class="fld-row">' +
      '<label class="fld"><span>Имя</span><input class="inp" data-f="name" value="' + esc(d.name || '') + '"></label>' +
      '<label class="fld"><span>Автомобиль</span><input class="inp" data-f="car" value="' + esc(d.car || '') + '"></label>' +
      '<label class="fld"><span>Телефон</span><input class="inp" data-f="phone" value="' + esc(fmtPhone(p.phone || d.phone)) + '"></label>' +
      '<label class="fld"><span>Госномер</span><input class="inp" data-f="plate" value="' + esc(p.plate || d.plate || '') + '"></label>' +
      '<label class="fld"><span>Город</span><input class="inp" data-f="city" value="' + esc(p.city || d.city || '') + '"></label>' +
      '<label class="fld"><span>Тоннаж</span>' + tonSelect(p.tonnage_kg || d.tonnage_kg, 'tonnage_kg') + '</label>' +
      '</div>';
  }
  function readPatch(card) {
    var get = function (f) { var el = card.querySelector('[data-f="' + f + '"]'); return el ? el.value : ''; };
    var tons = parseInt(get('tonnage_kg'), 10);
    return { phone: get('phone'), plate: get('plate'), city: get('city'), tonnage_kg: tons || null };
  }
  /* поля, изменённые админом относительно живой карточки */
  function driverEdits(card, d) {
    var get = function (f) { var el = card.querySelector('[data-f="' + f + '"]'); return el ? el.value : null; };
    var out = {};
    var nm = get('name'); if (nm != null && nm.trim() !== (d.name || '')) out.name = nm.trim();
    var cr = get('car'); if (cr != null && cr.trim() !== (d.car || '')) out.car = cr.trim();
    var ph = get('phone'); if (ph != null && phoneDigits(ph) !== phoneDigits(d.phone)) out.phone = ph;
    var pl = get('plate'); if (pl != null && pl.trim().toUpperCase() !== String(d.plate || '').toUpperCase()) out.plate = pl.trim();
    var ct = get('city'); if (ct != null && ct.trim() !== (d.city || '')) out.city = ct.trim();
    var tn = parseInt(get('tonnage_kg'), 10); if (tn && tn !== d.tonnage_kg) out.tonnage_kg = tn;
    var ms = get('mod_status'); if (ms && ms !== d.mod_status) out.mod_status = ms;
    var mr = get('mod_reason'); if (mr != null && mr !== (d.mod_reason || '')) out.mod_reason = mr;
    return out;
  }
  function fmtPaidDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Almaty' });
  }
  function dateInputValue(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Almaty' });
    } catch (e) { return ''; }
  }
  /* срок оплаты по датам Asia/Almaty: «до 06.12» — последний день 06.12 */
  function payLeft(d) {
    if (!d || !d.paid_until) return null;
    var t = new Date(d.paid_until); if (isNaN(t.getTime())) return null;
    function day(x) { return new Date(x).toLocaleDateString('en-CA', { timeZone: 'Asia/Almaty' }).split('-'); }
    var a = day(t), b = day(Date.now());
    return Math.round((Date.UTC(+a[0], a[1] - 1, +a[2]) - Date.UTC(+b[0], b[1] - 1, +b[2])) / 86400000);
  }
  function payBadge(d) {
    var l = payLeft(d);
    if (l === null) return '';
    var cls = l < 0 ? 'rejected' : (l <= 3 ? 'pending' : 'approved');
    var txt = l < 0 ? 'просрочено ' + (-l) + ' дн' : (l === 0 ? 'сегодня' : 'осталось ' + l + ' дн');
    return '<span class="badge ' + cls + '" data-pay-left="' + l + '">💳 ' + txt + '</span>';
  }
  var PAYF = [['all', 'Все'], ['sort', 'По сроку оплаты'], ['soon', 'Скоро оплата'], ['off', 'Не оплачено']];
  function payFilterList(list) {
    var f = state.payf || 'all';
    if (f === 'all') return list;
    var withL = list.map(function (d) { return { d: d, l: payLeft(d) }; }).filter(function (x) { return x.l !== null; });
    if (f === 'soon') withL = withL.filter(function (x) { return x.l >= 0 && x.l <= 3; });
    if (f === 'off') withL = withL.filter(function (x) { return x.l < 0; });
    withL.sort(function (a, b) { return a.l - b.l; });
    return withL.map(function (x) { return x.d; });
  }
  function payFilterBar() {
    var f = state.payf || 'all';
    var n = { soon: 0, off: 0 };
    state.drivers.forEach(function (d) { var l = payLeft(d); if (l === null) return; if (l < 0) n.off++; else if (l <= 3) n.soon++; });
    return '<div class="admin-tabs" id="payf-bar">' + PAYF.map(function (x) {
      return '<button type="button" class="btn ' + (f === x[0] ? 'btn-grad' : 'btn-card') + '" data-payf="' + x[0] + '">' + x[1] + (n[x[0]] ? ' <span class="tabn">' + n[x[0]] + '</span>' : '') + '</button>';
    }).join('') + '</div>';
  }
  function payIntentBadge(d) {
    var x = state.payIntents && state.payIntents[d.id];
    if (!x) return '';
    var when = '';
    try { when = new Date(x.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' }); } catch (e) {}
    return '<p class="admin-meta"><span class="badge pending" data-pay-intent>💬 Хочет оплатить: ' + (x.plan === 'year' ? 'год' : 'месяц') + '</span> ' + esc(when) + '</p>';
  }
  function loadPayIntents() {
    rpc('vg_admin_pay_intents', { p_session: session() }).then(function (m) {
      state.payIntents = m || {};
      if (state.tab === 'drivers' || state.tab === 'pending') render();
    }).catch(function () {});
  }
  function paidBlock(d) {
    return '<div class="paid-box">' + payIntentBadge(d) +
      '<p class="admin-meta" data-paid-label>Оплачено до: ' + esc(fmtPaidDate(d.paid_until) || 'не указана') + '</p>' +
      '<div class="paid-row">' +
      '<label class="fld"><span>Дата</span><input class="inp" type="date" data-f="paid_until" value="' + esc(dateInputValue(d.paid_until)) + '"></label>' +
      '<button type="button" class="btn btn-card" data-paid-add="month">+1 мес</button>' +
      '<button type="button" class="btn btn-card" data-paid-add="year">+1 год</button>' +
      '<button type="button" class="btn btn-grad" data-paid-set>Поставить дату</button>' +
      '</div></div>';
  }


  function driverCardHtml(d, withForm) {
    var reason = d.mod_reason ? '<p class="admin-meta">Комментарий: ' + esc(d.mod_reason) + '</p>' : '';
    var fix = d.fix ? '<p class="notice fixwait">✏️ Ждём исправления от водителя: ' + esc(d.fix.comment) + ' (' + esc(fmtDt(d.fix.at)) + ')</p>' : '';
    var info = payBadge(d) + '<p class="admin-meta">' + [
      d.name ? esc(d.name) : '', d.car ? esc(d.car) : '',
      'Telegram: ' + (d.tg_bound ? 'подключён' : 'нет'),
      'Push: ' + (d.subs || 0),
      d.rating && d.rating.n ? ('Оценка: ' + esc(d.rating.avg) + ' (' + d.rating.n + ')') : ''
    ].filter(Boolean).join(' · ') + '</p>';
    var more = '<details class="admin-more"><summary>Статус, блокировка</summary>' +
      '<div class="fld-row">' +
      '<label class="fld"><span>Статус карточки</span>' + selOpts({ pending: 'На проверке', approved: 'Одобрен', rejected: 'Отклонён' }, d.mod_status, 'mod_status') + '</label>' +
      '<label class="fld"><span>Комментарий водителю</span><input class="inp" data-f="mod_reason" maxlength="400" value="' + esc(d.mod_reason || '') + '"></label>' +
      '</div>' +
      '<label class="fld"><span>Причина блокировки</span><input class="inp" data-f="blocked_reason" maxlength="200" value="' + esc(d.blocked_reason || '') + '" placeholder="Например: жалобы клиентов"></label>' +
      '<button type="button" class="btn ' + (d.blocked ? 'btn-ok' : 'btn-no') + '" data-block="' + (d.blocked ? '0' : '1') + '">' + (d.blocked ? 'Снять блокировку' : 'Заблокировать водителя') + '</button>' +
      '</details>';
    return '<article class="admin-card" data-driver="' + esc(d.id) + '">' +
      badge(isRegPending(d) ? (d.mod_status === 'rejected' ? 'rejected' : 'pending') : d.mod_status) +
      (isRegPending(d) && (d.pending_review || d.pending) ? '<span class="badge pending">Есть правки</span>' : '') +
      (d.blocked ? '<span class="badge rejected">Заблокирован</span>' : '') +
      (pendingChangeOf(d) ? '<span class="badge pending">Заявка на изменение</span>' : '') +
      '<h2>' + esc(d.plate || 'Без номера') + '</h2>' +
      photoOf(d) +
      '<label class="btn btn-card admin-photo-up">📷 ' + (d.photo_path ? 'Заменить фото' : 'Загрузить фото') +
      '<input type="file" accept="image/*" data-admin-photo hidden></label>' +
      livePending(d) + info + reason + fix +
      (pendingChangeOf(d) ? '<div class="chg-on-card">' + changeDiffHtml(d, pendingChangeOf(d).fields, pendingChangeOf(d).diff) +
        '<button type="button" class="btn btn-card" data-open-change="' + esc(pendingChangeOf(d).id) + '">Открыть заявку на вкладке «Изменения»</button></div>' : '') +
      (withForm ? driverForm(d) : '') +
      paidBlock(d) + more +
      '<label class="fld"><span>Причина, если отклоняете или просите исправить</span>' +
      '<input class="inp" data-f="reason" maxlength="400" placeholder="Например: госномер не виден"></label>' +
      '<div class="admin-actions">' +
      '<button type="button" class="btn btn-ok" data-decide="ok">Одобрить</button>' +
      '<button type="button" class="btn btn-warn" data-decide="fix">Исправить</button>' +
      '<button type="button" class="btn btn-no" data-decide="no">Отклонить</button>' +
      '<button type="button" class="btn btn-card" data-driver-save>Сохранить правки</button>' +
      '<button type="button" class="btn btn-no" data-driver-delete>🗑 Удалить карточку</button>' +
      '</div></article>';
  }

  function requestCardHtml(r, drivers) {
    var st = r.status === 'taken' || r.status === 'delivered' ? 'В работе' : (r.status === 'done' ? 'Выполнена' : (r.status === 'cancelled' ? 'Отменена' : (r.status === 'expired' ? (r.done_note === 'auto: not delivered 12h' || r.cancel_reason === 'auto: not delivered 12h' ? 'Закрыта (не доставлена)' : 'Истекла') : 'Открыта')));
    var drv = r.driver ? (fmtPhone(r.driver.phone) + ' · ' + (r.driver.plate || '')) : 'ещё без водителя';
    var okDrivers = (drivers || []).filter(function (d) { return d.mod_status === 'approved' && d.photo_path; });
    var same = okDrivers.filter(function (d) { return d.city === r.city && d.tonnage_kg >= r.tonnage_kg; });
    var assign = '<div class="assign-row">' +
      '<select data-assign-driver><option value="">' + (r.status === 'open' ? 'Водитель…' : 'Переназначить на…') + '</option>' +
      (r.status === 'open' ? same : okDrivers).map(function (d) {
        return '<option value="' + esc(d.id) + '">' + esc((d.plate || '') + ' · ' + fmtPhone(d.phone) + ' · ' + (TONS[d.tonnage_kg] || '') + ' · ' + (d.city || '')) + '</option>';
      }).join('') + '</select>' +
      '<button type="button" class="btn btn-grad" data-assign>' + (r.status === 'open' ? 'Отправить в работу' : 'Переназначить') + '</button></div>';
    if (r.status === 'open' && !same.length) assign += '<p class="admin-meta">В этом городе нет одобренных машин нужного тоннажа.</p>';
    var resp = (r.responses || []).length ? '<details class="admin-more"><summary>Отклики водителей (' + r.responses.length + ')</summary>' +
      r.responses.map(function (x) {
        return '<div class="resp-row" data-response="' + esc(x.id) + '"><span>' + esc((x.plate || '') + ' · ' + fmtPhone(x.phone)) + '</span>' +
          '<input class="inp" data-rf="price_tenge" inputmode="numeric" value="' + esc(x.price_tenge == null ? '' : x.price_tenge) + '">' +
          selOpts(ST_RESP, x.status, 'status').replace('data-f=', 'data-rf=') +
          '<button type="button" class="btn btn-card" data-resp-save>Сохранить</button></div>';
      }).join('') + '</details>' : '';
    var edit = '<details class="admin-more"><summary>Править заявку</summary><div class="fld-row">' +
      '<label class="fld"><span>Телефон клиента</span><input class="inp" data-rq="phone" value="' + esc(fmtPhone(r.phone)) + '"></label>' +
      '<label class="fld"><span>Город</span><input class="inp" data-rq="city" value="' + esc(r.city || '') + '"></label>' +
      '<label class="fld"><span>Тоннаж</span>' + tonSelect(r.tonnage_kg, 'tonnage_kg').replace('data-f=', 'data-rq=') + '</label>' +
      '<label class="fld"><span>Груз</span><input class="inp" data-rq="cargo" value="' + esc(r.cargo || '') + '"></label>' +
      '<label class="fld"><span>Цена клиента, ₸</span><input class="inp" data-rq="price_tenge" inputmode="numeric" value="' + esc(r.price_tenge == null ? '' : r.price_tenge) + '"></label>' +
      '<label class="fld"><span>Согласованная цена, ₸</span><input class="inp" data-rq="agreed_price" inputmode="numeric" value="' + esc(r.agreed_price == null ? '' : r.agreed_price) + '"></label>' +
      '<label class="fld"><span>Откуда</span><input class="inp" data-rq="from_addr" value="' + esc(r.from_addr || '') + '"></label>' +
      '<label class="fld"><span>Куда</span><input class="inp" data-rq="to_addr" value="' + esc(r.to_addr || '') + '"></label>' +
      '<label class="fld"><span>Расстояние, км</span><input class="inp" data-rq="route_km" inputmode="decimal" value="' + esc(r.route_km == null ? '' : r.route_km) + '"></label>' +
      '<label class="fld"><span>Ориентир калькулятора, ₸</span><input class="inp" data-rq="calc_price" inputmode="numeric" value="' + esc(r.calc_price == null ? '' : r.calc_price) + '"></label>' +
      '<label class="fld"><span>Статус</span>' + selOpts(ST_REQ, r.status, 'status').replace('data-f=', 'data-rq=') + '</label>' +
      '<label class="fld"><span>Причина отмены</span><input class="inp" data-rq="cancel_reason" value="' + esc(r.cancel_reason || '') + '"></label>' +
      '</div><button type="button" class="btn btn-card" data-req-save>Сохранить правки заявки</button></details>';
    var quick = '<div class="admin-actions">' +
      (r.status !== 'cancelled' ? '<button type="button" class="btn btn-no" data-req-act="cancel">Отменить</button>' : '') +
      (r.status !== 'done' ? '<button type="button" class="btn btn-ok" data-req-act="close">Закрыть: выполнена</button>' : '') +
      (r.status !== 'open' ? '<button type="button" class="btn btn-card" data-req-act="reopen">Открыть снова</button>' : '') +
      '</div>';
    return '<article class="admin-card" data-request="' + esc(r.id) + '">' +
      '<h2>' + esc(st) + ' · ' + esc(r.city || '') + '</h2>' +
      '<p class="admin-meta">' + esc((r.cargo || 'груз не указан') + ' · ' + (TONS[r.tonnage_kg] || '') + ' · ' + priceFmt(r.agreed_price != null ? r.agreed_price : r.price_tenge)) + '</p>' +
      '<p class="admin-meta">Клиент: ' + esc(fmtPhone(r.phone)) + ' · создана ' + esc(fmtDt(r.created_at)) + (r.calc_price ? ' · калькулятор ≈ ' + esc(priceFmt(r.calc_price)) : '') + '</p>' +
      '<p class="admin-meta">Водитель: ' + esc(drv) + (r.cancel_reason ? ' · причина отмены: ' + esc(r.cancel_reason) : '') + '</p>' +
      assign + quick + resp + edit + '</article>';
  }

  function changeCardHtml(c) {
    var d = c.driver || {};
    var f = normFields(c.fields || {});
    var rows = changeDiffHtml(d, f, c.diff);
    var form = c.status === 'pending' ? '<details class="admin-more"><summary>Поправить перед одобрением</summary><div class="fld-row">' +
      ['name', 'car', 'plate', 'city'].filter(function (k) { return k in f; }).map(function (k) {
        return '<label class="fld"><span>' + esc(FIELD_RU[k]) + '</span><input class="inp" data-ed="' + k + '" value="' + esc(f[k]) + '"></label>';
      }).join('') +
      ('phone' in f ? '<label class="fld"><span>Телефон</span><input class="inp" data-ed="phone" value="' + esc(fmtPhone(f.phone)) + '"></label>' : '') +
      '</div></details>' +
      '<label class="fld"><span>Комментарий водителю</span><input class="inp" data-cm="comment" maxlength="400" placeholder="Необязательно"></label>' +
      '<div class="admin-actions"><button type="button" class="btn btn-ok" data-change-decide="ok">Одобрить</button>' +
      '<button type="button" class="btn btn-no" data-change-decide="no">Отклонить</button></div>' : '<p class="admin-meta">' + esc(c.status === 'approved' ? 'Одобрено' : (c.status === 'rejected' ? 'Отклонено' : 'Заменено новой заявкой')) +
      ' ' + esc(fmtDt(c.decided_at)) + (c.admin_comment ? ' · ' + esc(c.admin_comment) : '') + '</p>';
    return '<article class="admin-card" data-change="' + esc(c.id) + '"><h2>' + esc(d.plate || 'Без номера') + ' · ' + esc(fmtPhone(d.phone)) + '</h2>' +
      '<p class="admin-meta">' + esc(d.city || '') + ' · подана ' + esc(fmtDt(c.created_at)) + '</p>' +
      rows + form + '</article>';
  }

  function supportDeliveryHint(t, d) {
    var who = (t && t.driver) ? 'у водителя' : 'у клиента';
    var tg = !!(d && d.telegram) || !!(t && t.telegram);
    var push = !!(d && d.push) || !!(t && t.push);
    if (tg) return 'Telegram подключён — ответ уйдёт в приложение и в Telegram' + (push ? ', и как уведомление на телефоне' : '');
    return 'Telegram не подключён ' + who + ' — ответ придёт только в приложение' + (push ? ' и как уведомление на телефоне' : '');
  }
  function supportDeliveryNotice(d) {
    d = d || {};
    var parts = ['в приложение'];
    if (d.telegram) parts.push('в Telegram');
    if (d.push) parts.push('как уведомление на телефоне');
    if (!d.telegram) return 'Ответ сохранён ' + parts.join(' и ') + '. В Telegram не отправили: нет привязанного чата.';
    return 'Ответ отправлен: ' + parts.join(', ') + '.';
  }
  function supportCardHtml(t) {
    var who = t.driver ? ('🚚 ' + [t.driver.name, fmtPhone(t.driver.phone), t.driver.plate, t.driver.city].filter(Boolean).join(' · '))
      : ('👤 Клиент' + (t.client_phone ? ' ' + fmtPhone(t.client_phone) : '') + (t.client_city ? ' · ' + t.client_city : ''));
    var open = state.openThread === t.id;
    var msgs = '';
    var hint = supportDeliveryHint(t, t.delivery);
    if (open) {
      var list = state.threadMsgs[t.id] || [];
      var ph = t.telegram
        ? 'Напишите ответ — он придёт в приложение и в Telegram'
        : 'Напишите ответ — он придёт только в приложение (Telegram не подключён)';
      msgs = '<div class="adm-thread">' + (list.length ? list.map(function (m) {
        return '<div class="adm-msg ' + (m.dir === 'in' ? 'in' : 'out') + '">' + esc(m.body) + '<small>' + (m.dir === 'in' ? 'Пользователь' : 'Вы (' + esc(m.via) + ')') + ' · ' + esc(fmtDt(m.at)) + (m.request_id ? ' · заявка ' + esc(String(m.request_id).slice(0, 8)) : '') + '</small></div>';
      }).join('') : '<p class="admin-meta">Загружаем…</p>') + '</div>' +
        '<label class="fld"><span>Ответ</span><textarea class="inp suptext" data-sup-text rows="3" maxlength="2000" placeholder="' + esc(ph) + '"></textarea></label>' +
        '<button type="button" class="btn btn-grad" data-sup-send>Отправить ответ</button>';
    }
    return '<article class="admin-card" data-thread="' + esc(t.id) + '">' +
      (t.unread ? '<span class="badge pending">Новых: ' + t.unread + '</span>' : '') +
      '<h2>' + esc(who) + '</h2>' +
      '<p class="admin-meta">' + esc(fmtDt(t.last_at)) + ' · ' + esc(t.last_text || '') + '</p>' +
      '<p class="admin-meta" data-sup-ch>' + esc(hint) + '</p>' +
      '<button type="button" class="btn btn-card" data-sup-open>' + (open ? 'Свернуть' : 'Открыть переписку') + '</button>' + msgs + '</article>';
  }

  function consentsHtml() {
    var c = state.consents;
    if (!c) return '<p class="admin-empty">Загружаем…</p>';
    var byv = Object.keys((c.summary && c.summary.by_version) || {}).map(function (v) { return esc(v) + ': ' + c.summary.by_version[v]; }).join(' · ');
    return '<article class="admin-card"><h2>Согласия на обработку данных</h2><p class="admin-meta" id="consent-summary">Всего: ' + ((c.summary && c.summary.total) || 0) + (byv ? ' · ' + byv : '') + '</p>' +
      '<p class="admin-meta">Только просмотр: правятся согласия не должны. Последние записи:</p>' +
      '<table class="admin-diff"><thead><tr><th>Устройство</th><th>Версия</th><th>Когда</th><th>Откуда</th></tr></thead><tbody>' +
      (c.rows || []).map(function (r) { return '<tr><td>' + esc(r.who) + '…</td><td>' + esc(r.version) + '</td><td>' + esc(fmtDt(r.at)) + '</td><td>' + esc(r.source || '') + '</td></tr>'; }).join('') +
      '</tbody></table></article>';
  }
  function logHtml() {
    if (!state.log.length) return '<p class="admin-empty">Пока пусто.</p>';
    return state.log.map(function (l) {
      return '<article class="admin-card"><h2>' + esc(l.action) + '</h2><p class="admin-meta">' + esc(fmtDt(l.at)) + ' · ' + esc(l.target_type || '') + ' ' + esc(String(l.target_id || '').slice(0, 8)) + (l.note ? ' · ' + esc(l.note) : '') + '</p>' +
        (l.after ? '<pre class="admin-pre">' + esc(JSON.stringify(l.after)) + '</pre>' : '') + '</article>';
    }).join('');
  }

  function loginHtml() {
    var linkBox = state.login
      ? '<p class="lead">Откройте бота @' + esc(state.bot) + ' и подтвердите вход. Окно можно не закрывать — войдём сами.</p>' +
        '<a class="btn btn-grad btn-xl" href="' + esc(state.login.url) + '" target="_blank" rel="noopener">Открыть Telegram</a>'
      : '<p class="lead">Вход только для владельца сайта, через бота @' + esc(state.bot) + '.</p>' +
        '<button type="button" class="btn btn-grad btn-xl" id="tglogin">Войти через Telegram</button>';
    var bindBox = state.linked
      ? '<p class="fine">Telegram админа уже подключён. Можно войти ссылкой выше или командой /admin в боте.</p>'
      : '<p class="lead">Сначала подключите Telegram админа — заявки на проверку будут приходить в этот чат.</p>' +
        '<button type="button" class="btn btn-card btn-xl" id="tglink">Подключить Telegram</button>' +
        (state.bindUrl ? '<p class="lead"><a href="' + esc(state.bindUrl) + '" target="_blank" rel="noopener">Открыть ссылку подключения</a></p>' : '');
    return '<div class="login-box"><h1>Админка <span>ВЕЗУ — груз</span></h1>' +
      (state.notice ? '<p class="notice">' + esc(state.notice) + '</p>' : '') +
      (state.err ? '<p class="err">' + esc(state.err) + '</p>' : '') +
      bindBox + linkBox +
      '<p class="fine">Сессия держится 30 дней. Команда /admin в @' + esc(state.bot) + ' тоже выдаёт ссылку для входа.</p></div>';
  }

  function counts() {
    var pend = state.drivers.filter(isRegPending).length;
    var sup = state.support.reduce(function (a, t) { return a + (t.unread || 0); }, 0);
    var openReq = state.requests.filter(function (r) { return r.status === 'open' && r.city !== 'Тестополь-ВЕЗУ'; }).length;
    return { pending: pend, changes: state.changes.length, support: sup, open: openReq };
  }
  var LIMITS = { requests: 30, drivers: 30, support: 30 };
  function lim(k) { return LIMITS[k]; }
  function moreBtn(k, total) {
    return total > LIMITS[k] ? '<button type="button" class="btn btn-card" data-more="' + k + '">Показать ещё (' + (total - LIMITS[k]) + ')</button>' : '';
  }
  function appHtml() {
    var c = counts();
    var tabs = '<div class="admin-tabs">' +
      [['pending', 'На проверке', c.pending], ['changes', 'Изменения', c.changes], ['drivers', 'Водители', 0], ['requests', 'Заявки', c.open],
        ['support', 'Поддержка', c.support], ['consents', 'Согласия', 0], ['log', 'Журнал', 0]].map(function (t) {
        return '<button type="button" class="btn ' + (state.tab === t[0] ? 'btn-grad' : 'btn-card') + '" data-tab="' + t[0] + '" id="tab-' + t[0] + '">' + t[1] + (t[2] ? ' <span class="tabn">' + t[2] + '</span>' : '') + '</button>';
      }).join('') + '</div>';
    var body = '';
    var pendingDrivers = state.drivers.filter(isRegPending);
    if (state.tab === 'pending') {
      body = pendingDrivers.length ? pendingDrivers.map(function (d) { return driverCardHtml(d, true); }).join('') : '<p class="admin-empty" id="pending-empty">Нет карточек на проверке.</p>';
    } else if (state.tab === 'changes') {
      body = state.changes.length ? state.changes.map(changeCardHtml).join('') : '<p class="admin-empty" id="changes-empty">Нет заявок на изменение профиля.</p>';
    } else if (state.tab === 'drivers') {
      var drvList = payFilterList(filterByPhone(state.drivers, phoneOfDriver, state.search.drivers));
      var drvQ = !!searchDigits(state.search.drivers);
      body = payFilterBar() + searchBox('drivers', drvList.length) + (drvList.length
        ? drvList.slice(0, lim('drivers')).map(function (d) { return driverCardHtml(d, true); }).join('') + moreBtn('drivers', drvList.length)
        : ('<p class="admin-empty" id="drivers-empty">' + (drvQ ? 'Ничего не найдено' : 'Пока нет водителей.') + '</p>'));
    } else if (state.tab === 'requests') {
      var reqList = filterByPhone(state.requests, function (r) { return r.phone; }, state.search.requests);
      var reqQ = !!searchDigits(state.search.requests);
      body = searchBox('requests', reqList.length) + (reqList.length
        ? reqList.slice(0, lim('requests')).map(function (r) { return requestCardHtml(r, state.drivers); }).join('') + moreBtn('requests', reqList.length)
        : ('<p class="admin-empty" id="requests-empty">' + (reqQ ? 'Ничего не найдено' : 'Заявок нет.') + '</p>'));
    } else if (state.tab === 'support') {
      body = state.support.length ? state.support.slice(0, lim('support')).map(supportCardHtml).join('') + moreBtn('support', state.support.length) : '<p class="admin-empty" id="support-empty">Сообщений в поддержку пока нет.</p>';
    } else if (state.tab === 'consents') {
      body = consentsHtml();
    } else {
      body = logHtml();
    }
    return '<h1>Админка <span>ВЕЗУ — груз</span></h1>' +
      (state.notice ? '<p class="notice admin-status" id="admin-notice">' + esc(state.notice) + '</p>' : '') +
      (state.err ? '<p class="err" id="admin-err">' + esc(state.err) + '</p>' : '') +
      tabs + body +
      '<button type="button" class="btn btn-glass" id="logout">Выйти</button>';
  }

  /* Админ загружает фото водителя: уменьшаем до JPEG ≤ 1280 px и отправляем в vg-photo (mode admin). */
  function shrinkPhoto(file) {
    return new Promise(function (ok, bad) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var max = 1280, w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, max / Math.max(w, h));
        var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        var q = 0.82, data = c.toDataURL('image/jpeg', q);
        while (data.length * 0.75 > 390 * 1024 && q > 0.4) { q -= 0.1; data = c.toDataURL('image/jpeg', q); }
        ok(data);
      };
      img.onerror = function () { URL.revokeObjectURL(url); bad(new Error('Не удалось прочитать фото')); };
      img.src = url;
    });
  }
  function adminDeletePhotos(driverId) {
    var fn = (window.VG_CFG && VG_CFG.PHOTO_FN) || (BASE + '/functions/v1/vg-photo');
    return fetch(fn, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: (window.VG_CFG && VG_CFG.SUPABASE_KEY) || '' },
      body: JSON.stringify({ mode: 'admin-delete', session: session(), driver: driverId }) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !j.ok) throw new Error(j.error === 'no_session' ? 'Сессия истекла, войдите заново' : 'Не удалось удалить фото' + (j.error ? ' (' + j.error + ')' : ''));
        return j;
      });
    });
  }
  function adminPhoto(driverId, file) {
    var fn = (window.VG_CFG && VG_CFG.PHOTO_FN) || (BASE + '/functions/v1/vg-photo');
    return shrinkPhoto(file).then(function (image) {
      return fetch(fn, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: (window.VG_CFG && VG_CFG.SUPABASE_KEY) || '' },
        body: JSON.stringify({ mode: 'admin', session: session(), driver: driverId, image: image }) });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !j.photo) throw new Error(j.error === 'no_session' ? 'Сессия истекла, войдите заново' : 'Фото не загрузилось' + (j.error ? ' (' + j.error + ')' : ''));
        return j;
      });
    });
  }

  function render() {
    var app = $('app');
    var keep = {};
    document.querySelectorAll('details.admin-more[open]').forEach(function (d) {
      var c = d.closest('[data-driver],[data-request],[data-change]');
      if (c) keep[(c.getAttribute('data-driver') || c.getAttribute('data-request') || c.getAttribute('data-change')) + '|' + (d.querySelector('summary') || {}).textContent] = 1;
    });
    app.innerHTML = state.session ? appHtml() : loginHtml();
    document.querySelectorAll('details.admin-more').forEach(function (d) {
      var c = d.closest('[data-driver],[data-request],[data-change]');
      if (c && keep[(c.getAttribute('data-driver') || c.getAttribute('data-request') || c.getAttribute('data-change')) + '|' + (d.querySelector('summary') || {}).textContent]) d.open = true;
    });
    bind();
  }

  function fail(e) { if (/Сессия истекла|no_session/.test(e.message)) { failSess(e); return; } state.err = e.message; state.notice = ''; render(); }
  function done(msg) { state.notice = msg; state.err = ''; loadAll(); }
  function num(v) { v = String(v == null ? '' : v).replace(/\s/g, '').replace(',', '.'); return v === '' ? null : Number(v); }

  function bind() {
    var login = $('tglogin'); if (login) login.addEventListener('click', startLogin);
    var link = $('tglink'); if (link) link.addEventListener('click', connectTelegram);
    var out = $('logout'); if (out) out.addEventListener('click', logout);
    document.querySelectorAll('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () { state.tab = b.getAttribute('data-tab'); state.err = ''; state.notice = ''; loadTab(); });
    });
    document.querySelectorAll('[data-open-change]').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-open-change');
        state.tab = 'changes'; state.err = ''; state.notice = '';
        loadAll();
        setTimeout(function () {
          var el = document.querySelector('[data-change="' + id + '"]');
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 400);
      });
    });
    var phoneInp = $('adm-phone');
    if (phoneInp) {
      if (state.searchCaret != null) {
        try { phoneInp.setSelectionRange(state.searchCaret, state.searchCaret); } catch (e) {}
        phoneInp.focus();
        state.searchCaret = null;
      }
      phoneInp.addEventListener('input', function () {
        if (state.tab === 'drivers' || state.tab === 'requests') {
          state.search[state.tab] = phoneInp.value;
          state.searchCaret = phoneInp.selectionStart;
          render();
        }
      });
    }
    var phoneClr = $('adm-phone-clear');
    if (phoneClr) {
      phoneClr.addEventListener('click', function () {
        if (state.tab === 'drivers' || state.tab === 'requests') state.search[state.tab] = '';
        state.searchCaret = 0;
        render();
      });
    }
    document.querySelectorAll('[data-payf]').forEach(function (b) {
      b.addEventListener('click', function () { state.payf = b.getAttribute('data-payf'); render(); });
    });
    document.querySelectorAll('[data-more]').forEach(function (b) {
      b.addEventListener('click', function () { LIMITS[b.getAttribute('data-more')] += 30; render(); });
    });
    document.querySelectorAll('[data-decide]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-driver]'); if (!card) return;
        decide(card.getAttribute('data-driver'), b.getAttribute('data-decide'), card);
      });
    });
    document.querySelectorAll('[data-driver-save]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-driver]'); if (!card) return;
        var id = card.getAttribute('data-driver');
        var d = state.drivers.filter(function (x) { return x.id === id; })[0]; if (!d) return;
        var f = driverEdits(card, d);
        if (!Object.keys(f).length) { state.err = 'Ничего не изменено'; render(); return; }
        rpc('vg_admin_driver_update', { p_session: session(), p_driver: id, p_fields: f }).then(function () { done('Сохранено'); }).catch(fail);
      });
    });
    document.querySelectorAll('[data-admin-photo]').forEach(function (inp) {
      inp.addEventListener('change', function () {
        var card = inp.closest('[data-driver]'); var file = inp.files && inp.files[0];
        if (!card || !file) return;
        state.notice = 'Загружаю фото…'; state.err = '';
        adminPhoto(card.getAttribute('data-driver'), file).then(function () { done('Фото обновлено'); }).catch(fail);
      });
    });
    document.querySelectorAll('[data-driver-delete]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-driver]'); if (!card) return;
        var id = card.getAttribute('data-driver');
        var d = state.drivers.filter(function (x) { return x.id === id; })[0] || {};
        var plate = d.plate || 'без номера';
        if (!window.confirm('Удалить карточку водителя ' + plate + ' навсегда? Восстановить будет нельзя')) return;
        var typed = window.prompt('Чтобы удалить навсегда, введите госномер ' + plate + ' или слово УДАЛИТЬ');
        if (typed == null || !String(typed).trim()) return;
        adminDeletePhotos(id)
          .then(function () {
            return rpc('vg_admin_driver_delete', { p_session: session(), p_driver: id, p_confirm: typed });
          })
          .then(function () { done('Карточка удалена навсегда'); })
          .catch(fail);
      });
    });
    document.querySelectorAll('[data-block]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-driver]'); if (!card) return;
        var on = b.getAttribute('data-block') === '1';
        var why = (card.querySelector('[data-f="blocked_reason"]') || {}).value || '';
        var f = { blocked: on }; if (on) f.blocked_reason = why || 'Заблокирован администратором';
        rpc('vg_admin_driver_update', { p_session: session(), p_driver: card.getAttribute('data-driver'), p_fields: f }).then(function () { done(on ? 'Водитель заблокирован' : 'Блокировка снята'); }).catch(fail);
      });
    });
    document.querySelectorAll('[data-assign]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-request]'); if (!card) return;
        var sel = card.querySelector('[data-assign-driver]');
        assign(card.getAttribute('data-request'), sel && sel.value, b.textContent.indexOf('Переназначить') >= 0);
      });
    });
    document.querySelectorAll('[data-req-act]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-request]'); if (!card) return;
        var act = b.getAttribute('data-req-act'), arg = {};
        if (act === 'cancel') {
          var why = window.prompt('Причина отмены (увидят участники):', 'Отменено администратором');
          if (why === null) return;
          arg.reason = why;
        }
        rpc('vg_admin_request_action', { p_session: session(), p_request: card.getAttribute('data-request'), p_action: act, p_arg: arg })
          .then(function () { done(act === 'cancel' ? 'Заявка отменена' : (act === 'close' ? 'Заявка закрыта как выполненная' : 'Заявка открыта снова')); }).catch(fail);
      });
    });
    document.querySelectorAll('[data-req-save]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-request]'); if (!card) return;
        var id = card.getAttribute('data-request');
        var r = state.requests.filter(function (x) { return x.id === id; })[0]; if (!r) return;
        var f = {};
        card.querySelectorAll('[data-rq]').forEach(function (el) {
          var k = el.getAttribute('data-rq'), v = el.value, cur = r[k];
          if (['price_tenge', 'agreed_price', 'route_km', 'calc_price', 'tonnage_kg'].indexOf(k) >= 0) {
            var n = num(v); if ((n == null ? null : n) !== (cur == null ? null : Number(cur))) f[k] = n;
          } else if (k === 'phone') {
            if (phoneDigits(v) !== phoneDigits(cur)) f[k] = v;
          } else {
            var t = String(v).trim(); if (t !== String(cur == null ? '' : cur)) f[k] = t === '' ? null : t;
          }
        });
        if (!Object.keys(f).length) { state.err = 'Ничего не изменено'; render(); return; }
        rpc('vg_admin_request_update', { p_session: session(), p_request: id, p_fields: f }).then(function () { done('Заявка сохранена'); }).catch(fail);
      });
    });
    document.querySelectorAll('[data-resp-save]').forEach(function (b) {
      b.addEventListener('click', function () {
        var row = b.closest('[data-response]'); if (!row) return;
        var f = {}, pr = num(row.querySelector('[data-rf="price_tenge"]').value);
        if (pr != null) f.price_tenge = pr;
        f.status = row.querySelector('[data-rf="status"]').value;
        rpc('vg_admin_response_update', { p_session: session(), p_response: row.getAttribute('data-response'), p_fields: f }).then(function () { done('Отклик сохранён'); }).catch(fail);
      });
    });
    document.querySelectorAll('[data-change-decide]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-change]'); if (!card) return;
        var kind = b.getAttribute('data-change-decide'), edit = {};
        card.querySelectorAll('[data-ed]').forEach(function (el) { edit[el.getAttribute('data-ed')] = el.value; });
        var com = (card.querySelector('[data-cm="comment"]') || {}).value || '';
        rpc('vg_admin_profile_change_decide', { p_session: session(), p_id: card.getAttribute('data-change'), p_decide: kind, p_comment: com || null, p_edit: kind === 'ok' && Object.keys(edit).length ? edit : null })
          .then(function () { done(kind === 'ok' ? 'Изменения применены, водитель уведомлён' : 'Изменения отклонены, водитель уведомлён'); }).catch(fail);
      });
    });
    document.querySelectorAll('[data-sup-open]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-thread]'); if (!card) return;
        var id = card.getAttribute('data-thread');
        if (state.openThread === id) { state.openThread = ''; render(); return; }
        state.openThread = id; render(); loadThread(id);
      });
    });
    document.querySelectorAll('[data-sup-send]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-thread]'); if (!card) return;
        var id = card.getAttribute('data-thread'), ta = card.querySelector('[data-sup-text]');
        var text = (ta.value || '').trim(); if (!text) { state.err = 'Введите текст ответа'; render(); return; }
        b.disabled = true;
        rpc('vg_admin_support_reply', { p_session: session(), p_thread: id, p_body: text }).then(function (r) {
          state.threadMsgs[id] = (r && r.messages) || [];
          var deliv = (r && r.delivery) || {};
          var row = (state.support || []).filter(function (x) { return x.id === id; })[0];
          if (row) { row.telegram = !!deliv.telegram; row.push = !!deliv.push; row.delivery = deliv; }
          state.notice = supportDeliveryNotice(deliv); state.err = '';
          return rpc('vg_admin_support_list', { p_session: session() }).then(function (l) { state.support = l || []; render(); });
        }).catch(fail);
      });
    });
    document.querySelectorAll('[data-paid-add]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-driver]'); if (!card) return;
        setPaidUntil(card.getAttribute('data-driver'), { p_add: b.getAttribute('data-paid-add') });
      });
    });
    document.querySelectorAll('[data-paid-set]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-driver]'); if (!card) return;
        var inp = card.querySelector('[data-f="paid_until"]');
        var ymd = inp && inp.value;
        if (!ymd) { state.err = 'Укажите дату оплаты'; render(); return; }
        setPaidUntil(card.getAttribute('data-driver'), { p_paid_until: ymd + 'T00:00:00+05:00' });
      });
    });
  }

  function loadThread(id) {
    rpc('vg_admin_support_thread', { p_session: session(), p_thread: id }).then(function (r) {
      state.threadMsgs[id] = (r && r.messages) || [];
      state.support.forEach(function (t) {
        if (t.id === id) {
          t.unread = 0;
          if (r && r.delivery) { t.delivery = r.delivery; t.telegram = !!r.delivery.telegram; t.push = !!r.delivery.push; }
        }
      });
      render();
    }).catch(fail);
  }

  function startLogin() {
    state.err = '';
    rpc('vg_admin_login_start', {}).then(function (r) {
      state.login = r;
      render();
      pollLogin(r.nonce);
    }).catch(function (e) { state.err = e.message; render(); });
  }
  var pollTimer = 0;
  function pollLogin(nonce) {
    clearInterval(pollTimer);
    var n = 0;
    pollTimer = setInterval(function () {
      n++;
      if (n > 90) { clearInterval(pollTimer); state.err = 'Время входа истекло, нажмите ещё раз'; render(); return; }
      rpc('vg_admin_login_poll', { p_nonce: nonce }).then(function (r) {
        if (r && r.ok && r.session) {
          clearInterval(pollTimer);
          state.session = r.session;
          ls('vg-admin-session', r.session);
          state.login = null;
          state.notice = 'Вход выполнен';
          loadAll();
        }
      }).catch(function () {});
    }, 2000);
  }
  function redeem(nonce) {
    rpc('vg_admin_login_poll', { p_nonce: nonce }).then(function (r) {
      if (r && r.ok && r.session) {
        state.session = r.session;
        ls('vg-admin-session', r.session);
        state.notice = 'Вход выполнен';
        history.replaceState({}, '', location.pathname + location.hash);
        loadAll();
      } else if (r && r.status === 'wait') {
        state.login = { nonce: nonce, url: 'https://t.me/vezu_orders_bot?start=vglogin_' + nonce };
        render();
        pollLogin(nonce);
      } else {
        state.err = 'Ссылка входа устарела. Войдите заново.';
        render();
      }
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function connectTelegram() {
    state.err = '';
    rpc('vg_admin_tg_link', { p_session: session() }).then(function (r) {
      state.bindUrl = r && r.url;
      state.bot = (r && r.bot) || state.bot;
      state.notice = 'Откройте ссылку в Telegram в течение 30 минут и нажмите Start.';
      render();
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function decide(id, kind, card) {
    var patch = readPatch(card);
    var reason = (card.querySelector('[data-f="reason"]') || {}).value || '';
    state.err = '';
    rpc('vg_admin_decide', {
      p_session: session(), p_driver: id, p_decide: kind,
      p_reason: reason || null, p_patch: kind === 'ok' ? patch : null
    }).then(function () {
      done(kind === 'ok' ? 'Карточка одобрена' : (kind === 'fix' ? 'Запрос на исправление отправлен водителю' : 'Отклонено'));
    }).catch(fail);
  }
  function assign(reqId, driverId, re) {
    if (!driverId) { state.err = 'Выберите водителя'; render(); return; }
    var p = re ? rpc('vg_admin_request_action', { p_session: session(), p_request: reqId, p_action: 'reassign', p_arg: { driver: driverId } })
      : rpc('vg_admin_assign', { p_session: session(), p_request: reqId, p_driver: driverId, p_price: null });
    p.then(function () { done(re ? 'Заявка переназначена' : 'Заявка отправлена в работу'); }).catch(fail);
  }
  function setPaidUntil(id, args) {
    state.err = '';
    var body = { p_session: session(), p_driver: id };
    if (args && args.p_add) body.p_add = args.p_add;
    if (args && args.p_paid_until) body.p_paid_until = args.p_paid_until;
    rpc('vg_admin_set_paid_until', body).then(function (d) {
      var when = d && d.paid_until ? fmtPaidDate(d.paid_until) : '';
      done(when ? ('Оплачено до ' + when) : 'Дата оплаты обновлена');
    }).catch(fail);
  }
  function loadTab() {
    render();
    if (state.tab === 'consents') {
      rpc('vg_admin_consents', { p_session: session(), p_limit: 100 }).then(function (c) { state.consents = c; render(); }).catch(failSess);
      render(); return;
    }
    if (state.tab === 'log') {
      rpc('vg_admin_log_list', { p_session: session(), p_limit: 100 }).then(function (l) { state.log = l || []; render(); }).catch(failSess);
      render(); return;
    }
    loadAll();
  }
  function loadAll() {
    loadPayIntents();
    Promise.all([
      rpc('vg_admin_drivers_full', { p_session: session() }),
      rpc('vg_admin_requests_full', { p_session: session(), p_days: 14 }),
      rpc('vg_admin_profile_changes', { p_session: session(), p_status: 'pending' }),
      rpc('vg_admin_support_list', { p_session: session() })
    ]).then(function (arr) {
      state.drivers = arr[0] || [];
      state.requests = arr[1] || [];
      state.changes = arr[2] || [];
      state.support = arr[3] || [];
      (function () {
        var map = {};
        state.changes.forEach(function (c) {
          if (c && c.driver && c.driver.id) map[c.driver.id] = c;
        });
        state.drivers.forEach(function (d) {
          if (!d.pending_change && map[d.id]) d.pending_change = map[d.id];
        });
      })();
      render();
      if (state.tab === 'support' && state.openThread) loadThread(state.openThread);
      if (state.tab === 'consents' || state.tab === 'log') loadTab();
    }).catch(failSess);
  }
  function failSess(e) {
    if (/Сессия истекла|no_session/.test(e.message)) { logout(); state.err = 'Сессия истекла, войдите снова'; render(); return; }
    state.err = e.message; render();
  }

  function boot() {
    var q = new URLSearchParams(location.search);
    var login = q.get('login');
    var tabQ = q.get('tab');
    if (tabQ && ['pending', 'changes', 'drivers', 'requests', 'support', 'consents', 'log'].indexOf(tabQ) >= 0) state.tab = tabQ;
    if (/^[0-9a-f-]{36}$/.test(q.get('thread') || '')) state.openThread = q.get('thread');
    state.session = ls('vg-admin-session');
    rpc('vg_admin_tg_status', {}).then(function (st) {
      state.linked = !!(st && st.linked);
      state.bot = (st && st.bot) || 'vezu_orders_bot';
      if (login && /^[a-f0-9]{32}$/.test(login)) { redeem(login); return; }
      if (state.session) {
        return rpc('vg_admin_session_ok', { p_session: state.session }).then(function () { loadAll(); setInterval(function () { if (state.session && !document.hidden && (state.tab === 'support' || state.tab === 'requests' || state.tab === 'pending')) loadAll(); }, 30000); }).catch(function () {
          state.session = null; ls('vg-admin-session', null); render();
        });
      }
      render();
    }).catch(function () { render(); });
  }
  boot();
})();
