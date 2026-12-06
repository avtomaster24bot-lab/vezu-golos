/* ВЕЗУ — груз: калькулятор «Сколько стоит». Отдельный модуль: подключается к app.js только через window.VGHost.
   Формула и тарифы — из калькулятора «Купил — Привёз» (kupil-privez/js/config.js, RATES):
     база  = min + max(0, км − inc) × ставка_за_км          (по типу поездки: по городу / пригород / межгород)
     итого = база + грузчики × 4 000 ₸, округление до 500 ₸ («Math.round(x / 500) × 500», как в источнике).
   Тоннаж: для 1 т — ровно формула источника; для остальных min и ставка км масштабируются так же, как в
   config.js PRICE_EST (base и perKm выбранного тоннажа к значениям «до 1 т»). Грузчики от тоннажа не зависят.
   Тарифы по городам: единые, пока владелец не задал свои в VG_CFG.CALC.cities['Город'] (те же поля, что и в RATES).
   Это только ориентир, итог согласуют клиент и водитель. */
(function () {
  'use strict';
  var CFG = window.VG_CFG || {};
  var DEF = {
    round: 500,
    rates: {
      city: { min: 5000, inc: 5, km: 250 },
      suburb: { min: 10000, inc: 10, km: 300 },
      inter: { min: 15000, inc: 0, km: 200 },
      loader: 4000
    },
    cities: {},
    autoKind: { cityMaxKm: 20, suburbMaxKm: 60 }
  };
  var C = (function () {
    var u = CFG.CALC || {}, o = {};
    o.round = u.round || DEF.round;
    o.rates = {}; ['city', 'suburb', 'inter'].forEach(function (k) { o.rates[k] = Object.assign({}, DEF.rates[k], (u.rates || {})[k] || {}); });
    o.rates.loader = (u.rates && u.rates.loader != null) ? u.rates.loader : DEF.rates.loader;
    o.cities = u.cities || {};
    o.autoKind = Object.assign({}, DEF.autoKind, u.autoKind || {});
    return o;
  })();
  var KINDS = [['city', 'По городу'], ['suburb', 'Пригород'], ['inter', 'Межгород']];
  var EST = CFG.PRICE_EST || {};

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function fmt(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸'; }
  function nb(s) { return String(s).replace(/ /g, '\u00a0'); }
  function H() { return window.VGHost || null; }

  /* ---------- формула ---------- */
  function ratesFor(city) {
    var ov = C.cities[city] || null, r = {};
    ['city', 'suburb', 'inter'].forEach(function (k) { r[k] = Object.assign({}, C.rates[k], ov && ov[k] || {}); });
    r.loader = ov && ov.loader != null ? ov.loader : C.rates.loader;
    return r;
  }
  function tonFactor(tons) {
    var t = EST.tons || {}, a = t[tons], b = t[1000];
    if (!a || !b) return { min: 1, km: 1 };
    return { min: a.base / b.base, km: a.perKm / b.perKm };
  }
  function autoKind(km) { return km <= C.autoKind.cityMaxKm ? 'city' : (km <= C.autoKind.suburbMaxKm ? 'suburb' : 'inter'); }
  function r500(x) { return Math.round(x / C.round) * C.round; }
  /* o: {city, tons, km, kind?, loaders?} → {total, base, extra, kind, lines[]} или null, если км не заданы */
  function calc(o) {
    var km = Math.max(0, +o.km || 0);
    if (!km) return null;
    var kind = o.kind || autoKind(km), R = ratesFor(o.city || ''), K = R[kind] || R.city, f = tonFactor(+o.tons || 1000);
    var min = K.min * f.min, per = K.km * f.km, over = Math.max(0, km - (K.inc || 0));
    var base = min + over * per;
    var loaders = Math.max(0, +o.loaders || 0), extra = loaders * R.loader;
    var total = Math.max(C.round, r500(base + extra));
    var lines = [['Минимальный заказ' + (K.inc ? ' (первые ' + K.inc + ' км)' : ''), min]];
    if (over > 0) lines.push([Math.round(over * 10) / 10 + ' км × ' + fmt(per), over * per]);
    if (loaders) lines.push(['Грузчики: ' + loaders + ' × ' + fmt(R.loader), extra]);
    return { total: total, base: base, extra: extra, kind: kind, km: km, loaders: loaders, lines: lines };
  }

  /* ---------- общая оценка по маршруту: тот же расчёт вместо PRICE_EST там, где приложение само показывает «примерно» ---------- */
  function patchEstimate() {
    var R = window.VGRoute; if (!R || R.__calcPatched) return;
    var old = R.estimate; R.__calcPatched = true;
    R.estimate = function (tons, km) {
      var h = H(), c = calc({ city: (h && h.getCity()) || '', tons: tons, km: km });
      return c ? c.total : (old ? old(tons, km) : null);
    };
  }
  patchEstimate();

  /* ---------- прикреплённый расчёт ---------- */
  var cur = null;           /* {price, km, tons, city, kind, loaders} */
  var last = null;          /* введённое в окне */
  var known = {};           /* id заявки → {price, km} | null (для водителя) */
  function getCur() {
    if (cur) {
      var h = H(), st = h && h.state();
      if (st && (st.tons !== cur.tons || h.getCity() !== cur.city)) cur = null;   /* тоннаж/город сменили — расчёт устарел */
    }
    return cur;
  }
  function clear() { cur = null; }
  function sayCur() { var c = getCur(), h = H(); return c && h ? 'Ориентир по калькулятору ' + h.priceSay(c.price) + '.' : ''; }

  /* перед созданием заявки: отправляем черновик, триггер БД переносит его в заявку */
  function beforeCreate() {
    var h = H(), c = getCur();
    if (!h) return Promise.resolve();
    var args = { p_dev: h.devToken(), p_tonnage: c ? c.tons : 1000, p_city: c ? c.city : (h.getCity() || 'XX'), p_price: c ? c.price : null, p_km: c ? c.km : null };
    return h.rpc('vg_calc_draft', args).catch(function () {});
  }
  function fetchCalc(ids, key) {
    ids = (ids || []).filter(function (id) { return id && known[id] === undefined; });
    var h = H(); if (!ids.length || !h) return;
    ids.forEach(function (id) { known[id] = null; });
    h.rpc('vg_request_calc', { p_key: key || null, p_dev: key ? null : h.devToken(), p_ids: ids.slice(0, 60) }).then(function (m) {
      var got = false;
      ids.forEach(function (id) { if (m && m[id]) { known[id] = m[id]; got = true; } });
      if (got && (h.state().screen === 'd-feed' || h.state().screen === 'd-taken')) h.render();
    }).catch(function () { ids.forEach(function (id) { delete known[id]; }); });
  }
  function get(id) { return known[id] || null; }
  function line(id) {
    var k = known[id]; if (!k || !k.price) return '';
    return '<p class="calc-ref">📊 Ориентир по калькулятору: <b>≈ ' + esc(nb(fmt(k.price))) + '</b>' + (k.km != null ? ' · ' + esc(String(Math.round(k.km))) + ' км' : '') + '</p>';
  }
  function sayReq(id) { var k = known[id], h = H(); return k && k.price && h ? 'Ориентир по калькулятору ' + h.priceSay(k.price) : ''; }

  /* ---------- стили ---------- */
  (function () {
    var s = document.createElement('style');
    s.textContent = '.calc-open{width:100%;margin:0 0 14px}.calc-open small{display:block;font-weight:400;opacity:.8;font-size:14px;margin-top:2px}' +
      '.calc-ref{margin:6px 0 8px;color:#9ee6b5;font-size:16px}.calc .chips{margin:0 0 12px}.calc .inp{font-size:18px;padding:14px}' +
      '.calc select.inp{appearance:auto}.calc-sug{display:flex;flex-direction:column;gap:6px;margin:6px 0 10px}' +
      '.calc-res{background:#221c4a;border:1px solid var(--acc1);border-radius:18px;padding:14px 16px;margin:6px 0 12px}' +
      '.calc-res .big{font-size:30px;font-weight:800;margin:0}.calc-res ul{margin:8px 0 0;padding:0;list-style:none;font-size:15px;color:var(--mut)}' +
      '.calc-res li{display:flex;justify-content:space-between;gap:10px}.calc-res .fine{margin:8px 0 0}.calc-pt{color:var(--mut);font-size:14px;margin:-4px 0 10px}';
    document.head.appendChild(s);
  })();

  /* ---------- окно ---------- */
  var S = null, box = null;
  function chips(id, arr, sel, attr) {
    return '<div class="chips" id="' + id + '">' + arr.map(function (x) {
      return '<button type="button" class="qchip' + (String(x[0]) === String(sel) ? ' on' : '') + '" ' + attr + '="' + esc(x[0]) + '">' + esc(x[1]) + '</button>';
    }).join('') + '</div>';
  }
  function curKm() {
    var m = parseFloat(String(S.kmText || '').replace(',', '.'));
    if (isFinite(m) && m > 0) return Math.min(5000, Math.round(m * 10) / 10);
    return S.routeKm != null ? S.routeKm : null;
  }
  function result() {
    var km = curKm(), kind = S.kind || (km ? autoKind(km) : 'city');
    var c = km ? calc({ city: S.city, tons: S.tons, km: km, kind: kind, loaders: S.loaders }) : null;
    return { km: km, kind: kind, c: c };
  }
  function paint() {
    if (!box) return;
    var r = result(), el = box.querySelector('#cc-res'), ok = !!r.c;
    if (!r.c) {
      el.innerHTML = '<p class="big">—</p><p class="fine">' + (S.busy ? 'Считаем маршрут…' : 'Укажите «Откуда» и «Куда» или километры — покажу сумму') + '</p>';
    } else {
      el.innerHTML = '<p class="big" id="cc-sum">≈ ' + esc(nb(fmt(r.c.total))) + '</p>' +
        '<ul>' + r.c.lines.map(function (l) { return '<li><span>' + esc(l[0]) + '</span><b>' + esc(nb(fmt(l[1]))) + '</b></li>'; }).join('') + '</ul>' +
        '<p class="fine">' + esc(S.city) + ' · ' + esc(String(r.km).replace('.', ',')) + ' км · ' + esc(KINDS.filter(function (k) { return k[0] === r.kind; })[0][1].toLowerCase()) + '. Ориентир, не счёт: цену согласуете с водителем.</p>';
    }
    box.querySelectorAll('#cc-kind .qchip').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-kind') === r.kind); });
    var at = box.querySelector('#cc-attach'); if (at) at.disabled = !ok;
  }
  function sugList(which, items) {
    var el = box.querySelector('#cc-' + which + '-sug'); if (!el) return;
    el.innerHTML = '';
    (items || []).forEach(function (p) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-card'; b.textContent = p.addr;
      b.addEventListener('click', function () { setPoint(which, p); });
      el.appendChild(b);
    });
  }
  function setPoint(which, p) {
    S[which] = p; sugList(which, []);
    var inp = box.querySelector('#cc-' + which); if (inp) inp.value = p.addr || '';
    S.kmText = ''; var k = box.querySelector('#cc-km'); if (k) k.value = '';
    recalcRoute();
  }
  var seq = 0;
  function recalcRoute() {
    S.routeKm = null;
    if (!(S.from && S.to) || !window.VGRoute) { paint(); return; }
    var my = ++seq; S.busy = true; paint();
    VGRoute.route(S.from, S.to).then(function (r) {
      if (my !== seq) return;
      S.busy = false; S.routeKm = Math.round(r.km * 10) / 10; S.exact = r.exact; paint();
    });
  }
  var timers = {};
  function onType(which, v) {
    clearTimeout(timers[which]);
    S[which] = null; S.routeKm = null; paint();
    if (String(v).trim().length < 3 || !window.VGRoute) { sugList(which, []); return; }
    timers[which] = setTimeout(function () {
      VGRoute.search(v, S.city).then(function (a) { if (box) sugList(which, a); }).catch(function () { sugList(which, []); });
    }, 600);
  }
  function openCalc() {
    var h = H(); if (!h) return;
    var st = h.state(), c0 = getCur();
    S = last ? Object.assign({}, last) : { tons: 0, kind: null, loaders: 0, kmText: '', from: null, to: null, routeKm: null };
    S.city = h.getCity() || S.city || 'Караганда';
    S.tons = st.tons || S.tons || 1000;
    if (c0 && !S.kmText && !S.routeKm) { S.kmText = String(c0.km); S.loaders = c0.loaders; S.kind = c0.kind; }
    S.busy = false;
    var cities = h.cities.slice(); if (cities.indexOf(S.city) < 0) cities.unshift(S.city);
    var html = '<div class="calc">' +
      '<label class="fld"><span>Город</span><select class="inp" id="cc-city">' + cities.map(function (c) { return '<option' + (c === S.city ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select></label>' +
      '<p class="fld-lab">Тоннаж</p>' + chips('cc-tons', h.tons.map(function (t) { return [t.kg, t.label]; }), S.tons, 'data-t') +
      '<p class="fld-lab">🟢 Откуда</p><input class="inp" id="cc-from" autocomplete="off" placeholder="Улица, дом или место" value="' + esc(S.from ? S.from.addr : '') + '">' +
      '<div class="calc-sug" id="cc-from-sug"></div><button type="button" class="btn btn-card" id="cc-here">📍 Я здесь</button>' +
      '<p class="fld-lab">🏁 Куда</p><input class="inp" id="cc-to" autocomplete="off" placeholder="Улица, дом или место" value="' + esc(S.to ? S.to.addr : '') + '">' +
      '<div class="calc-sug" id="cc-to-sug"></div>' +
      '<label class="fld"><span>Или километры вручную</span><input class="inp" id="cc-km" inputmode="decimal" placeholder="Например: 12" value="' + esc(S.kmText || '') + '"></label>' +
      '<p class="fld-lab">Поездка</p>' + chips('cc-kind', KINDS, S.kind, 'data-kind') +
      '<p class="fld-lab">Грузчики</p>' + chips('cc-load', [[0, 'Не нужны'], [1, '1'], [2, '2'], [3, '3'], [4, '4']], S.loaders, 'data-l') +
      '<div class="calc-res" id="cc-res"></div>' +
      '<button type="button" class="btn btn-grad btn-xl" id="cc-attach">✅ Прикрепить к заявке</button>' +
      '<button type="button" class="btn btn-card btn-xl" id="cc-own">✏️ Поставить свою цену</button></div>';
    box = h.sheet('Сколько стоит', html);
    window.__vgCalcOpen = (window.__vgCalcOpen || 0) + 1;
    function pick(sel, attr, fn) {
      box.querySelectorAll(sel).forEach(function (b) { b.addEventListener('click', function () { fn(b.getAttribute(attr)); }); });
    }
    box.querySelector('#cc-city').addEventListener('change', function () { S.city = this.value; sugList('from', []); sugList('to', []); paint(); });
    pick('#cc-tons .qchip', 'data-t', function (v) { S.tons = +v; box.querySelectorAll('#cc-tons .qchip').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-t') === v); }); paint(); });
    pick('#cc-kind .qchip', 'data-kind', function (v) { S.kind = v; paint(); });
    pick('#cc-load .qchip', 'data-l', function (v) { S.loaders = +v; box.querySelectorAll('#cc-load .qchip').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-l') === v); }); paint(); });
    box.querySelector('#cc-from').addEventListener('input', function () { onType('from', this.value); });
    box.querySelector('#cc-to').addEventListener('input', function () { onType('to', this.value); });
    box.querySelector('#cc-km').addEventListener('input', function () { S.kmText = this.value; paint(); });
    box.querySelector('#cc-here').addEventListener('click', function () {
      var b = this; if (!window.VGRoute) return; b.disabled = true; b.textContent = 'Ищу…';
      VGRoute.myPos().then(function (p) { return VGRoute.reverse(p.lat, p.lng).then(function (a) { return { lat: p.lat, lng: p.lng, addr: a || 'Моё место' }; }); })
        .then(function (p) { setPoint('from', p); }, function (e) { h.toast(e.message); })
        .then(function () { b.disabled = false; b.textContent = '📍 Я здесь'; });
    });
    box.querySelector('#cc-attach').addEventListener('click', attach);
    box.querySelector('#cc-own').addEventListener('click', ownPrice);
    if (S.from && S.to && S.routeKm == null && !S.kmText) recalcRoute(); else paint();
  }
  function remember() { last = { tons: S.tons, kind: S.kind, loaders: S.loaders, kmText: S.kmText, from: S.from, to: S.to, routeKm: S.routeKm }; }
  function attach() {
    var h = H(), r = result(); if (!h || !r.c) return;
    var st = h.state(), screen = st.screen;
    if (S.city !== h.getCity()) h.setCity(S.city);
    st.tons = S.tons;
    if (S.from && S.to && !S.kmText && S.routeKm != null) {
      var pt = function (p) { return { lat: p.lat, lng: p.lng, addr: p.addr || '' }; };
      st.route = { from: pt(S.from), to: pt(S.to), km: S.routeKm, exact: S.exact };
    }
    st.price = r.c.total;
    cur = { price: r.c.total, km: r.km, tons: S.tons, city: S.city, kind: r.kind, loaders: S.loaders };
    remember(); var b = box; box = null; b.close();
    h.toast('Расчёт прикреплён к заявке: ≈ ' + fmt(r.c.total));
    var next = { 'c-confirm': 'c-confirm', 'c-cargo': null, 'c-route': 'c-price', 'c-price': null, 'c-phone': null }[screen];
    if (screen in { 'c-cargo': 1, 'c-price': 1, 'c-phone': 1 }) { h.render(); return; }
    h.go(next || 'c-cargo', false);
  }
  function ownPrice() {
    var h = H(); if (!h) return;
    var st = h.state(); if (!st.tons) st.tons = S.tons;
    cur = null; remember(); var b = box; box = null; b.close();
    h.go('c-price');
  }

  /* ---------- кнопка на клиентских экранах ---------- */
  var SCREENS = { 'c-tons': 1, 'c-route': 1, 'c-price': 1, 'c-confirm': 1 };
  function ensureButton() {
    var h = H(), app = document.getElementById('app'); if (!h || !app) return;
    var st = h.state(), want = h.role() === 'client' && SCREENS[st.screen] && !document.querySelector('.sheet');
    var old = app.querySelector('.calc-open');
    var c = getCur();
    var html = '💰 Сколько стоит' + (c ? '<small>Ориентир: ≈ ' + esc(nb(fmt(c.price))) + ' · ' + esc(String(Math.round(c.km))) + ' км ✓</small>' : '<small>Калькулятор доставки по городу</small>');
    if (!want) { if (old) old.remove(); return; }
    if (old) { if (old.innerHTML !== html) old.innerHTML = html; return; }
    var b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-card calc-open'; b.id = 'calc-open'; b.innerHTML = html;
    b.addEventListener('click', function () { h.unlock(); openCalc(); });
    var h1 = app.querySelector('h1'), lead = h1 && h1.nextElementSibling && h1.nextElementSibling.classList.contains('lead') ? h1.nextElementSibling : h1;
    if (lead) lead.insertAdjacentElement('afterend', b); else app.insertBefore(b, app.firstChild);
  }
  function init() {
    var app = document.getElementById('app'); if (!app || !H()) { return setTimeout(init, 200); }
    new MutationObserver(function () { ensureButton(); }).observe(app, { childList: true });
    ensureButton();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(init, 0); }); else setTimeout(init, 0);

  window.VGCalc = { calc: calc, ratesFor: ratesFor, tonFactor: tonFactor, autoKind: autoKind, cur: getCur, clear: clear, sayCur: sayCur,
    beforeCreate: beforeCreate, fetchCalc: fetchCalc, get: get, line: line, sayReq: sayReq, open: openCalc, ensure: ensureButton, patchEstimate: patchEstimate };
})();
