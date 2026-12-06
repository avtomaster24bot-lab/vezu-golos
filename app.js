/* ВЕЗУ Голос: один экран — одно действие, голос или большая кнопка. */
(function () {
  'use strict';
  var CFG = window.VG_CFG || {}, BASE = (CFG.SUPABASE_URL || '').replace(/\/$/, ''), KEY = CFG.SUPABASE_KEY || '';
  var SITE = CFG.SITE || (location.origin + location.pathname.replace(/[^/]*$/, ''));
  var TONS = [
    { kg: 500, label: 'До 500 кг', say: 'до пятисот килограмм', keys: '500 пятисот пятьсот полтонны пол тонны' },
    { kg: 1000, label: 'До 1 тонны', say: 'до одной тонны', keys: '1 1000 тонна тонну тонны одну одна единица' },
    { kg: 2000, label: 'До 2 тонн', say: 'до двух тонн', keys: '2 2000 две двух два' },
    { kg: 3000, label: 'До 3 тонн', say: 'до трёх тонн', keys: '3 3000 три трех трёх третья' },
    { kg: 5000, label: 'До 5 тонн', say: 'до пяти тонн', keys: '5 5000 пять пятью' }
  ];
  var CARGO = [
    { id: 'мебель', label: '🛋 Мебель', say: 'мебель', keys: 'мебель диван шкаф кровать стол кресло' },
    { id: 'стройматериалы', label: '🧱 Стройматериалы', say: 'стройматериалы', keys: 'строй материал кирпич цемент доски бетон' },
    { id: 'переезд', label: '🚚 Переезд', say: 'переезд', keys: 'переезд переехать квартир офис вещей' },
    { id: 'техника', label: '📺 Техника', say: 'техника', keys: 'техника холодильник стирал телевизор плита' },
    { id: 'другое', label: '📦 Другое', say: 'другое', keys: 'другое прочее ещё еще' }
  ];
  var PRICE_CHIPS = [5000, 10000, 15000];
  var CITIES = ['Караганда', 'Алматы', 'Астана', 'Шымкент', 'Актобе', 'Тараз', 'Павлодар', 'Усть-Каменогорск', 'Семей', 'Атырау', 'Костанай', 'Кызылорда', 'Уральск', 'Петропавловск', 'Актау', 'Туркестан', 'Кокшетау', 'Талдыкорган', 'Экибастуз', 'Темиртау', 'Сарань', 'Балхаш', 'Жезказган', 'Риддер', 'Конаев', 'Каскелен', 'Степногорск', 'Жанаозен', 'Талгар'];
  var UA = navigator.userAgent || '';
  var IS_ANDROID = /Android/i.test(UA);
  var IS_FIREFOX = /Firefox|FxiOS/i.test(UA);
  var IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var params = new URLSearchParams(location.search);
  var FOCUS_REQ = /^[0-9a-f-]{36}$/i.test(params.get('req') || '') ? params.get('req') : '';
  if (params.get('role') === 'driver' || params.get('role') === 'client') { try { localStorage.setItem('vg-role', JSON.stringify(params.get('role'))); } catch (e) {} }
  var WAIT = params.has('wait') || params.has('t') ? Math.max(3, Math.min(180, +(params.get('wait') || params.get('t') || 180))) : (CFG.WAIT_SEC || 180);

  function ls(k, v) {
    try {
      if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null');
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v));
    } catch (e) { return null; }
  }
  var VG_KEEP = {
    'vg-key': 1, 'vg-dev': 1, 'vg-role': 1, 'vg-city': 1, 'vg-city-prompted': 1,
    'vg-muted': 1, 'vg-installed': 1, 'vg-push-asked': 1, 'vg-client-phone': 1, 'vg-state-v1': 1,
    'vg-feed-seen': 1, 'vg-alerts-hide': 1, 'vg-pay-remind-day': 1, 'vg-tts-hint': 1, 'vg-brave-hint': 1, 'vg-tg-link': 1, 'vg-tgc-link': 1,
    'vg-consent': 1, 'vg-rate-dismissed': 1
  };
  function wipeJobLocal() {
    ls('vg-active-req', null);
    ls('vg-seen-offers', null);
    if (typeof state !== 'undefined' && state) {
      state.seenOffers = {};
      state.offers = [];
      state.match = null;
    }
  }
  function isLiveRequest(r) {
    if (!r || !r.id || r.stale) return false;
    if (r.status === 'cancelled' || r.status === 'expired' || r.status === 'done') return false;
    return r.status === 'open' || r.status === 'taken' || r.status === 'delivered';
  }
  function activeFrom(r) {
    if (!r) return null;
    if (r.active && r.active.id) return r.active;
    if (isLiveRequest(r)) return r;
    return null;
  }
  function rateFrom(r) {
    if (!r) return null;
    if (r.rate && r.rate.id) return r.rate;
    if (r.status === 'done' && !r.rating && r.id) return r;
    return null;
  }
  function isRateDismissed(id) {
    var a = ls('vg-rate-dismissed') || [];
    return !!id && a.indexOf(id) >= 0;
  }
  function dismissRate(id) {
    if (!id) { ls('vg-rate-pending', null); return; }
    var a = ls('vg-rate-dismissed') || [];
    if (a.indexOf(id) < 0) a.push(id);
    if (a.length > 20) a = a.slice(-20);
    ls('vg-rate-dismissed', a);
    ls('vg-rate-pending', null);
  }
  function needsRate(r) {
    return !!(r && r.id && r.status === 'done' && !r.rating && !r.stale && !isRateDismissed(r.id));
  }
  function armRateOffer(r) {
    state.req = r;
    if (r && r.driver) state.match = r.driver;
    state.reqStatus = 'done';
    ls('vg-rate-pending', { id: r.id });
    persistActive();
  }
  function purgeStaleLocal() {
    try {
      if (ls('vg-state-v1') === 1) return;
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (k && k.indexOf('vg-') === 0 && !VG_KEEP[k]) localStorage.removeItem(k);
      }
      ls('vg-state-v1', 1);
    } catch (e) {}
  }
  purgeStaleLocal();
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function $(id) { return document.getElementById(id); }
  function rnd(n) {
    var a = new Uint8Array(n); crypto.getRandomValues(a);
    return btoa(String.fromCharCode.apply(null, a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function driverKey() { var k = ls('vg-key'); if (!k) { k = rnd(32); ls('vg-key', k); } return k; }
  function devToken() { var k = ls('vg-dev'); if (!k) { k = 'cd' + rnd(16); ls('vg-dev', k); } return k; }
  function phoneDigits(s) {
    var d = String(s || '').replace(/\D/g, '');
    if (d.length && d[0] === '8') d = '7' + d.slice(1);
    if (d.length && d[0] !== '7') d = '7' + d;
    return d.slice(0, 11);
  }
  function normPhone(s) {
    var d = phoneDigits(s);
    return /^77[0-9]{9}$/.test(d) ? d : '';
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
  function siteUrl(query) {
    var u = SITE || '';
    if (u && u.charAt(u.length - 1) !== '/') u += '/';
    if (query) u += (query.charAt(0) === '?' ? query : '?' + query);
    return u;
  }
  function appReqUrl(reqId, role) {
    var q = [];
    if (reqId && /^[0-9a-f-]{36}$/i.test(String(reqId))) q.push('req=' + encodeURIComponent(reqId));
    if (role === 'driver' || role === 'client') q.push('role=' + role);
    return siteUrl(q.length ? ('?' + q.join('&')) : '');
  }
  function waAppFooter(reqId, role) {
    return 'Приложение ВЕЗУ — груз: ' + appReqUrl(reqId, role);
  }
  function waJoin(body, reqId, role) {
    var foot = waAppFooter(reqId, role);
    body = String(body || '').replace(/\s+$/g, '');
    return (body ? body + '\n\n' : '') + foot;
  }
  /* Начало сообщения в WhatsApp: откуда пишем и ссылка, дальше человек дописывает своё */
  function waIntro(reqId, role) {
    return 'Здравствуйте! Пишу из приложения ВЕЗУ — груз: ' + appReqUrl(reqId, role) + '\n\n';
  }
  function waHref(phone, text) {
    var p = phoneDigits(phone);
    if (!p) return '#';
    return 'https://wa.me/' + p + (text ? '?text=' + encodeURIComponent(text) : '');
  }
  function currentReqId() {
    return (state.req && state.req.id) || (state.taken && state.taken.id) || '';
  }

  function speakDigits(p) {
    p = normPhone(p) || '';
    return p ? p.split('').join(' ') : '';
  }
  function tonLabel(kg) { var t = TONS.filter(function (x) { return x.kg === kg; })[0]; return t ? t.label : (kg + ' кг'); }
  function tonSay(kg) { var t = TONS.filter(function (x) { return x.kg === kg; })[0]; return t ? t.say : ''; }
  function capItems(cap) { return (cap && Array.isArray(cap.items)) ? cap.items : []; }
  function capMax(cap) {
    if (!cap) return null;
    if (cap.max_kg != null) return +cap.max_kg;
    var m = 0;
    capItems(cap).forEach(function (x) { if (+x.kg > m) m = +x.kg; });
    return m || null;
  }
  function capHas(cap, kg) { var m = capMax(cap); return m != null && kg <= m; }
  function tonShort(kg) { return String(tonLabel(kg) || ('до ' + kg + ' кг')).replace(/^До\s+/i, 'до '); }
  function capListPhrase(cap) {
    var kgs = capItems(cap).map(function (x) { return +x.kg; }).filter(Boolean).sort(function (a, b) { return b - a; });
    var names = kgs.map(tonShort);
    if (!names.length) return '';
    if (names.length === 1) return names[0];
    return names.slice(0, -1).join(', ') + ' и ' + names[names.length - 1];
  }
  var CITY_PREP = {
    'Караганда': 'Караганде', 'Алматы': 'Алматы', 'Астана': 'Астане', 'Шымкент': 'Шымкенте',
    'Актобе': 'Актобе', 'Тараз': 'Таразе', 'Павлодар': 'Павлодаре', 'Усть-Каменогорск': 'Усть-Каменогорске',
    'Семей': 'Семее', 'Атырау': 'Атырау', 'Костанай': 'Костанае', 'Кызылорда': 'Кызылорде',
    'Уральск': 'Уральске', 'Петропавловск': 'Петропавловске', 'Актау': 'Актау', 'Туркестан': 'Туркестане',
    'Кокшетау': 'Кокшетау', 'Талдыкорган': 'Талдыкоргане', 'Экибастуз': 'Экибастузе', 'Темиртау': 'Темиртау',
    'Сарань': 'Сарани', 'Балхаш': 'Балхаше', 'Жезказган': 'Жезказгане', 'Риддер': 'Риддере',
    'Конаев': 'Конаеве', 'Каскелен': 'Каскелене', 'Степногорск': 'Степногорске', 'Жанаозен': 'Жанаозене',
    'Талгар': 'Талгаре', 'Тестополь-ВЕЗУ': 'Тестополе-ВЕЗУ'
  };
  function cityPrep(city) {
    city = String(city || '').trim();
    if (!city || city === 'вашем городе' || city === 'городе') return city || 'вашем городе';
    if (CITY_PREP[city]) return CITY_PREP[city];
    var dash = city.indexOf('-');
    if (dash > 0) {
      var a = city.slice(0, dash), b = city.slice(dash + 1);
      if (/^Усть$/i.test(a) || /^Ново$/i.test(a)) return a + '-' + cityPrep(b);
      return cityPrep(a) + '-' + b;
    }
    if (/поль$/i.test(city)) return city.slice(0, -1) + 'е';
    if (/[еёиыуюоэ]$/i.test(city)) return city;
    if (/[ая]$/i.test(city)) return city.slice(0, -1) + 'е';
    if (/[нмс]ь$/i.test(city)) return city.slice(0, -1) + 'и';
    if (/ь$/i.test(city)) return city.slice(0, -1) + 'е';
    if (/й$/i.test(city)) return city.slice(0, -1) + 'е';
    return city + 'е';
  }
  function inCity(city, start) {
    var s = 'в ' + cityPrep(city || 'вашем городе');
    return start ? (s.charAt(0).toUpperCase() + s.slice(1)) : s;
  }
  function capMismatchText(city, want, cap) {
    city = city || (cap && cap.city) || getCity() || 'вашем городе';
    var list = capListPhrase(cap);
    var wantL = String(tonLabel(want) || (want + ' кг')).replace(/^До\s+/i, '');
    if (!list) return inCity(city, true) + ' сейчас нет подключённых водителей. Заявку увидят, как только они появятся. Администратор уведомлён.';
    return inCity(city, true) + ' сейчас есть машины ' + list + '. На ' + wantL + ' пока нет.';
  }
  function loadCityCap(rerender) {
    var c = getCity();
    if (!c) { state.cityCap = null; return; }
    if (state.cityCap && state.cityCap.city === c && !rerender) return;
    rpc('vg_city_capacity', { p_city: c }).then(function (cap) {
      state.cityCap = cap;
      if (state.screen === 'c-tons' || state.screen === 'c-wait' || state.screen === 'c-confirm') render();
    }).catch(function () {});
  }
  function resendWithTons(kg) {
    unlockAudio();
    if (!kg || state.sending) return;
    state.tons = kg;
    state.reviewing = false;
    state.req = null;
    state.sentInfo = null;
    wipeJobLocal();
    sendRequest();
  }
  function sentOkHtml() {
    if (!(state.sentInfo && state.req && String(state.req.id).slice(0, 8) === state.sentInfo.id)) return '';
    var cap = state.sentInfo.capacity || state.cityCap;
    var drivers = state.sentInfo.drivers;
    var want = state.tons || (state.req && state.req.tonnage_kg);
    var mismatch = drivers === 0 && cap && cap.drivers > 0;
    var none = drivers === 0 && !(cap && cap.drivers > 0);
    var msg = '✅ Заявка №' + esc(state.sentInfo.id) + ' отправлена';
    if (mismatch) msg += '. ' + esc(capMismatchText(getCity() || (cap && cap.city), want, cap));
    else if (none) msg += '. Сейчас в вашем городе нет подключённых водителей — заявку увидят, как только они появятся. Администратор уведомлён.';
    else if (drivers > 0) msg += '. Подходящих водителей в городе: ' + drivers + '.';
    else msg += '.';
    var btns = '';
    if (mismatch && !state.sentInfo.keep) {
      btns = '<div class="cap-actions">' + capItems(cap).map(function (x) {
        return '<button type="button" class="btn btn-grad" data-resend-ton="' + x.kg + '">Отправить как ' + esc(tonLabel(x.kg)) + '</button>';
      }).join('') +
        '<button type="button" class="btn btn-glass" id="keepwait">Оставить заявку и ждать</button></div>';
    }
    return '<div class="notice sent-ok' + (mismatch ? ' sent-warn' : '') + '" id="sent-ok">' + msg + btns + '</div>';
  }
  function photoUrl(path) { return path ? BASE + '/storage/v1/object/public/vg_photos/' + path : ''; }
  function plural(n, one, few, many) {
    n = Math.abs(n) % 100; var n1 = n % 10;
    if (n > 10 && n < 20) return many;
    if (n1 === 1) return one;
    if (n1 >= 2 && n1 <= 4) return few;
    return many;
  }
  function ruTri(x, female) {
    var ones = ['', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'];
    var onesF = ['', 'одна', 'две', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'];
    var teens = ['десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
    var tens = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
    var hund = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];
    x = x % 1000;
    var s = hund[Math.floor(x / 100)] || '';
    var t = x % 100;
    if (t >= 10 && t < 20) return [s, teens[t - 10]].filter(Boolean).join(' ');
    return [s, tens[Math.floor(t / 10)], (female ? onesF : ones)[t % 10]].filter(Boolean).join(' ');
  }
  function ruNum(n) {
    n = Math.round(Math.abs(+n || 0));
    if (!n) return 'ноль';
    var mil = Math.floor(n / 1e6), th = Math.floor((n % 1e6) / 1000), rest = n % 1000, parts = [];
    if (mil) parts.push(ruTri(mil, false) + ' ' + plural(mil, 'миллион', 'миллиона', 'миллионов'));
    if (th) parts.push(ruTri(th, true) + ' ' + plural(th, 'тысяча', 'тысячи', 'тысяч'));
    if (rest) parts.push(ruTri(rest, false));
    return parts.join(' ');
  }
  function priceFmt(n) {
    if (n == null || n === '') return 'Цена договорная';
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸';
  }
  function priceSay(n) {
    if (n == null || n === '') return 'цена договорная';
    return ruNum(n) + ' тенге';
  }
  function parseRuInt(s) {
    var map = {
      ноль: 0, один: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
      десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15,
      шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
      двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90,
      сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800, девятьсот: 900
    };
    var parts = String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^а-я0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    var n = 0, cur = 0, got = false;
    parts.forEach(function (w) {
      if (/^\d+$/.test(w)) { cur += +w; got = true; return; }
      if (w === 'тысяча' || w === 'тысячи' || w === 'тысяч') { cur = (cur || 1) * 1000; n += cur; cur = 0; got = true; return; }
      if (w === 'миллион' || w === 'миллиона' || w === 'миллионов') { cur = (cur || 1) * 1e6; n += cur; cur = 0; got = true; return; }
      if (map[w] != null) { cur += map[w]; got = true; }
    });
    return got ? n + cur : null;
  }
  function parsePrice(s) {
    s = String(s || '').toLowerCase().replace(/ё/g, 'е');
    if (/договор/.test(s)) return { negotiable: true };
    var digits = s.replace(/[^\d]/g, '');
    if (digits.length >= 3 && digits.length <= 8 && !/[а-я]/.test(s.replace(/тенге|тнг|тг/g, ''))) return { n: +digits };
    var n = parseRuInt(s);
    if (n && n >= 500) return { n: n };
    if (digits.length >= 3 && digits.length <= 8) return { n: +digits };
    return null;
  }
  function parseCargo(s) {
    s = String(s || '').toLowerCase().replace(/ё/g, 'е');
    for (var i = 0; i < CARGO.length; i++) {
      var keys = CARGO[i].keys.split(' ');
      for (var k = 0; k < keys.length; k++) if (keys[k].length > 2 && s.indexOf(keys[k]) >= 0) return CARGO[i];
    }
    return null;
  }
  function reqSay(r) {
    var parts = [];
    if (r.tonnage_kg) parts.push(tonSay(r.tonnage_kg));
    if (r.cargo) parts.push(r.cargo);
    var rt = state && state.routes && state.routes[r.id];
    if (rt && rt.km != null) { var km = Math.round(rt.km); parts.push(km + ' ' + plural(km, 'километр', 'километра', 'километров')); }
    parts.push(priceSay(r.price_tenge));
    if (window.VGCalc && VGCalc.sayReq(r.id)) parts.push(VGCalc.sayReq(r.id));
    return 'Новая заявка: ' + parts.filter(Boolean).join(', ') + '.';
  }
  function tabOpen() { return document.visibilityState !== 'hidden'; }
  function humanErr(m) {
    m = String(m || '');
    if (/bad_phone/.test(m)) return 'Укажите телефон в формате +7 7XX XXX XX XX';
    if (/phone_taken/.test(m)) return 'Этот телефон уже зарегистрирован';
    if (/need_consent/.test(m)) return 'Нужно согласие на обработку данных';
    if (/already/.test(m)) return 'Заявку уже взяли или предложение уже рассмотрено';
    if (/bad_price|need_price/.test(m)) return 'Укажите цену от 500 ₸';
    if (/no_offer|no_request/.test(m)) return 'Заявка уже закрыта или не найдена';
    if (/busy/.test(m)) return 'Сначала завершите текущую заявку в работе';
    if (/need_reason/.test(m)) return 'Укажите короткую причину отмены';
    if (/bad_rating/.test(m)) return 'Поставьте оценку от 1 до 5';
    if (/forbidden/.test(m)) return 'Нельзя изменить эту заявку';
    if (/unpaid/.test(m)) return 'Оплатите сервис, чтобы взять заявку';
    if (/not_approved/.test(m)) return 'Профиль ещё на проверке. Когда одобрим — можно брать заявки';
    if (/no_driver|need_photo/.test(m)) return 'Сначала закончите регистрацию и фото машины';
    if (/rate_limited/.test(m)) return 'Слишком много попыток. Попробуйте через час';
    if (/not_linked/.test(m)) return 'Сначала подключите Telegram кнопкой «Получать заявки в Telegram»';
    if (/Failed to fetch|NetworkError|aborted/i.test(m)) return 'Нет связи, попробуйте ещё раз';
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

  var APP_VER = 'v52';
  (function () {
    var el = document.getElementById('vgver'); if (!el) return;
    el.textContent = 'версия ' + APP_VER;
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      var m = /v(\d+)/.exec(navigator.serviceWorker.controller.scriptURL || '');
      if (m && 'v' + m[1] !== APP_VER) el.textContent += ' (SW v' + m[1] + ', нажмите «Обновить»)';
    }
  })();
  /* ---------- голос ---------- */
  var muted = !!ls('vg-muted'), unlocked = false, voice = null, rec = null, listenOn = false;
  /* Лучший русский голос. Firefox Android отдаёт lang как ru_RU / rus / пустой
     и имена вроде «Русский»; без нормализации русский голос не находится, а
     lang=ru-RU без voice система читает языком движка (часто китайским). */
  var voicesAll = [];
  function voiceLang(v) {
    return String((v && (v.lang || v.langCode || v.language)) || '').toLowerCase().replace(/_/g, '-').trim();
  }
  function isRuVoice(v) {
    if (!v) return false;
    var lang = voiceLang(v), name = String(v.name || v.voiceURI || '');
    if (lang === 'rus' || /^ru(-|$)/.test(lang) || /^rus(-|$)/.test(lang)) return true;
    if (/русск|russian|russisch/i.test(name)) return true;
    return false;
  }
  function pickVoice() {
    if (!window.speechSynthesis) return;
    var all = []; try { all = speechSynthesis.getVoices() || []; } catch (e) {}
    if (all.length) voicesAll = all;
    var ru = voicesAll.filter(isRuVoice);
    function score(v) {
      var lang = voiceLang(v), n = String(v.name || ''), sc = 0;
      if (lang === 'ru-ru') sc += 8;
      else if (/^ru(-|$)/.test(lang)) sc += 6;
      else if (lang === 'rus' || /^rus(-|$)/.test(lang)) sc += 5;
      else if (/русск|russian/i.test(n)) sc += 6;
      if (/google/i.test(n)) sc += 4;
      if (v.localService) sc += 2;
      if (/(^|[^e])male|муж|pavel|dmitri|yuri|yury|andrei|andrey|filipp|vital|ruslan|georg/i.test(n) && !/female|жен/i.test(n)) sc += 1;
      return sc;
    }
    ru.sort(function (a, b) { return score(b) - score(a); });
    voice = ru[0] || null;
  }
  /* true — русский голос не подтверждён: в списке его нет, либо список пуст и после voiceschanged
     + ~1.5 с ничего не появилось. Тогда НЕ говорим вообще: на старых Android движок без русского
     читает кириллицу китайским голосом (и «И» в начале). */
  var T_LOAD = Date.now();
  /* список голосов ещё пуст и прошло < 1.5 с — ждём voiceschanged, пока не говорим */
  function voicesPending() {
    if (!window.speechSynthesis) return false;
    if (!voice) pickVoice();
    return !voice && voicesAll.length === 0 && Date.now() - T_LOAD <= 1500;
  }
  function noRuVoice() {
    if (!window.speechSynthesis) return false;
    if (!voice) pickVoice();
    if (voice) return false;
    if (voicesAll.length > 0) return true;
    return Date.now() - T_LOAD > 1500;
  }
  if (window.speechSynthesis) {
    pickVoice();
    try { speechSynthesis.addEventListener('voiceschanged', pickVoice); } catch (e) {
      try { speechSynthesis.onvoiceschanged = pickVoice; } catch (e2) {}
    }
    /* Firefox Android часто не шлёт voiceschanged — опрашиваем несколько секунд */
    if (IS_FIREFOX) {
      var _vp = 0, _vi = setInterval(function () {
        pickVoice();
        if (voice || ++_vp >= 12) clearInterval(_vi);
      }, 400);
    }
  }
  function unlockAudio() {
    if (unlocked) return;
    unlocked = true;
    try {
      var ac = new (window.AudioContext || window.webkitAudioContext)();
      var o = ac.createOscillator(), g = ac.createGain();
      g.gain.value = 0.0001; o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.05);
      if (ac.resume) ac.resume();
    } catch (e) {}
    if (!muted) speak(state.screen === 'role' ? 'Вы водитель или вам нужна перевозка?' : currentPrompt(), true);
  }
  /* Очередь голоса. Прочтение заявки перед отправкой (c-confirm) — «главная» фраза:
     фоновые объявления (опрос заявок, новые заявки в ленте, предложения) её не перебивают,
     а ждут конца. Фразы по нажатию пользователя по-прежнему говорятся сразу. */
  var spGen = 0, prioOn = false, prioTimer = null, deferredSay = [];
  function inGesture() {
    try {
      var ua = navigator.userActivation;
      return !ua || ua.isActive === undefined ? true : !!ua.isActive;
    } catch (e) { return true; }
  }
  function endPrio(gen, drop) {
    if (gen != null && gen !== spGen && prioOn) return;
    prioOn = false; clearTimeout(prioTimer);
    if (drop) deferredSay = [];
    if (!deferredSay.length) return;
    var q = deferredSay; deferredSay = [];
    setTimeout(function () { if (!prioOn) speak(q[q.length - 1].text, q[q.length - 1].force); }, 250);
  }
  /* Длинный текст режем на фразы: Chrome (особенно Android) обрывает или молча теряет
     одну длинную реплику, а несколько коротких подряд читает надёжно. */
  function speechChunks(text) {
    var parts = String(text).match(/[^.!?]+[.!?]*/g) || [String(text)];
    var out = [], cur = '';
    parts.forEach(function (p) {
      p = p.trim(); if (!p) return;
      if (cur && (cur + ' ' + p).length > 160) { out.push(cur); cur = p; } else cur = cur ? cur + ' ' + p : p;
    });
    if (cur) out.push(cur);
    return out.length ? out : [String(text)];
  }
  function ruVoice() {
    if (!voice) pickVoice();
    return voice;
  }
  /* Прочтение заявки: короткие фразы по очереди (следующая — по onend, со сторожем, если onend не пришёл).
     Одна длинная реплика на Android Chrome после cancel() играет обрывок («И») и умирает, а Chrome
     к тому же режет реплики примерно на 15 секундах. Своя очередь не отменяется ни перерисовкой,
     ни фоновыми фразами (они ждут конца — deferredSay). Второе касание «Прослушать» — стоп. */
  var qRefs = [], qActive = false;
  /* Для старых движков Android: тире и прочие «странные» символы убираем, фразы — по одному предложению (≤100 символов) */
  function speechClean(t) {
    return String(t).replace(/[—–]/g, ',').replace(/[«»"“”„]/g, '').replace(/[₸№#*_~^|<>\[\]{}\\\/]/g, ' ')
      .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\uFE0F]/gu, '').replace(/\s*,\s*,/g, ',').replace(/\s+/g, ' ').replace(/\s+([.,!?])/g, '$1').trim();
  }
  function readChunks(text) {
    var parts = speechClean(text).match(/[^.!?]+[.!?]*/g) || [speechClean(text)];
    var out = [];
    parts.forEach(function (p) {
      p = p.trim(); if (!p) return;
      while (p.length > 100) { /* длинное предложение режем по запятой/пробелу */
        var cut = p.lastIndexOf(',', 100); if (cut < 30) cut = p.lastIndexOf(' ', 100); if (cut < 30) cut = 100;
        out.push(p.slice(0, cut + (p.charAt(cut) === ',' ? 1 : 0)).trim()); p = p.slice(cut + 1).trim();
      }
      if (p) out.push(p);
    });
    /* совсем короткие обрывки («Если нет, исправьте.») склеиваем с соседом, но не длиннее 60 */
    var res = [];
    out.forEach(function (c) {
      var last = res[res.length - 1];
      if (last && (last.length < 24 || c.length < 24) && (last + ' ' + c).length <= 60) res[res.length - 1] = last + ' ' + c; else res.push(c);
    });
    return res.length ? res : [speechClean(text) || String(text)];
  }
  function setSayBtn(on) {
    var b = $('sayreq'); if (!b) return;
    b.textContent = on ? '⏹ Остановить' : '🔊 Прослушать заявку';
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  function stopQueue(keepSound) {
    spGen++; qActive = false; qRefs = [];
    prioOn = false; clearTimeout(prioTimer); deferredSay = [];
    if (!keepSound) { try { speechSynthesis.cancel(); } catch (e) {} }
    setSayBtn(false);
  }
  function speakQueue(text, force, opts) {
    var gen = ++spGen, chunks = readChunks(text), idx = 0, wd = null;
    prioOn = true; qActive = true; qRefs = [];
    clearTimeout(prioTimer);
    prioTimer = setTimeout(function () { if (gen === spGen) finish(); }, 8000 + String(text).length * 160);
    setSayBtn(true);
    var busy = false;
    try { busy = speechSynthesis.speaking || speechSynthesis.pending; } catch (e) {}
    try { if (busy) speechSynthesis.cancel(); } catch (e) {}
    function finish() {
      clearTimeout(wd);
      if (gen !== spGen) return;
      qActive = false; qRefs = []; setSayBtn(false);
      endPrio(gen);
    }
    function next(tries) {
      clearTimeout(wd);
      if (gen !== spGen) return;
      if (muted && !force) { finish(); return; }
      if (idx >= chunks.length) { finish(); return; }
      var t = chunks[idx], u = new SpeechSynthesisUtterance(t), done = false, started = false, v = ruVoice();
      u.lang = 'ru-RU'; u.rate = 1.02; u.pitch = 0.9;
      if (v) { try { u.voice = v; } catch (e) {} }
      qRefs.push(u); if (qRefs.length > 6) qRefs.shift();
      function adv(ok, delay) {
        if (done) return; done = true; clearTimeout(wd);
        if (ok) idx++;
        setTimeout(function () { next(0); }, delay);
      }
      u.onstart = function () { started = true; };
      u.onend = function () { if (gen === spGen) adv(true, 60); };
      u.onerror = function (e) {
        if (gen !== spGen) return;
        var er = e && e.error;
        if (er === 'interrupted' || er === 'canceled') return; /* нас отменил сторож — он сам продолжит */
        if (er === 'language-unavailable' || er === 'synthesis-failed') { if (IS_ANDROID) ttsHint(er === 'language-unavailable' ? 'нет русского голоса' : ''); }
        adv(true, 150);
      };
      try { if (speechSynthesis.paused) speechSynthesis.resume(); } catch (e) {}
      try { speechSynthesis.speak(u); } catch (e) { adv(true, 100); return; }
      window.__vgSpoke = (window.__vgSpoke || 0) + 1;
      /* сторож: не начала говорить за 2 с — один повтор; не закончила вовремя — идём дальше */
      wd = setTimeout(function () {
        if (done || gen !== spGen) return;
        var sp = false; try { sp = speechSynthesis.speaking; } catch (e) {}
        if (!started && !sp && !tries) {
          done = true; try { speechSynthesis.cancel(); } catch (e) {}
          setTimeout(function () { next(1); }, 400);
          return;
        }
        wd = setTimeout(function () {
          if (done || gen !== spGen) return;
          done = true; try { speechSynthesis.cancel(); } catch (e) {}
          idx++; setTimeout(function () { next(0); }, 400);
        }, 1500 + t.length * 130);
      }, 2000);
    }
    /* касание: если было тихо — первая фраза сразу, в этом же обработчике; если что-то звучало —
       после cancel() ждём 400 мс (speak сразу после cancel() на Android Chrome теряется) */
    if (busy) setTimeout(function () { next(0); }, 400); else next(0);
    return true;
  }
  /* Голос. По нажатию пользователя (жест) — cancel() и speak() синхронно, без таймеров и очередей:
     Chrome на Android разрешает речь надёжно только прямо в обработчике касания.
     Фоновые фразы (опросы, новые заявки) во время прочтения заявки ждут его конца. */
  function speak(text, force, opts) {
    if (window.VGConsent && !VGConsent.ok()) return;
    opts = opts || {};
    if (!text || (muted && !force)) return false;
    if (!tabOpen()) return false;
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return false;
    var gesture = inGesture();
    /* Голоса известны, а русского нет — чужим голосом не читаем, подсказываем открыть в Chrome */
    if (voicesPending()) {
      setTimeout(function () { speak(text, force, opts); }, Math.max(100, 1550 - (Date.now() - T_LOAD)));
      return true;
    }
    if (noRuVoice()) { ttsHint('нет русского голоса'); return false; }
    /* Пока открыт микрофон, Android глушит голос: по касанию — закрываем микрофон и говорим,
       фоновые фразы — после закрытия микрофона */
    if (recState && recState !== 'idle') {
      if (gesture || opts.prio) hardStopRec();
      else { recDeferred = { text: text, force: force }; return false; }
    }
    if (prioOn && !opts.prio) {
      if (state.screen !== 'c-confirm') endPrio(null, true);
      else { deferredSay.push({ text: text, force: force }); if (deferredSay.length > 3) deferredSay.shift(); return false; }
    }
    if (opts.prio) return speakQueue(text, force, opts);
    var gen = ++spGen;
    prioOn = !!opts.prio; clearTimeout(prioTimer);
    if (prioOn) prioTimer = setTimeout(function () { endPrio(gen); }, 4000 + String(text).length * 110);
    var busy = false;
    try { busy = speechSynthesis.speaking || speechSynthesis.pending; } catch (e) {}
    try { if (busy) speechSynthesis.cancel(); } catch (e) {}
    /* Android: одна фраза целиком — ровно как у работающих оповещений водителя. На ПК режем на части. */
    var chunks = IS_ANDROID ? [String(text)] : speechChunks(text), started = false;
    function say(retry) {
      if (gen !== spGen) return; /* уже сказали что-то новее — старую фразу не произносим */
      var v = ruVoice();
      try { if (speechSynthesis.paused) speechSynthesis.resume(); } catch (e) {}
      chunks.forEach(function (t, i) {
        var u = new SpeechSynthesisUtterance(t);
        u.lang = 'ru-RU'; u.rate = 1.02; u.pitch = 0.9;
        if (v) { try { u.voice = v; } catch (e) {} }
        u.onstart = function () { started = true; };
        u.onerror = function (e) {
          var er = e && e.error;
          if (er === 'synthesis-failed' || er === 'language-unavailable' || er === 'voice-unavailable' || er === 'audio-hardware') {
            if (IS_ANDROID) ttsHint(er === 'language-unavailable' ? 'нет русского голоса' : '');
          }
        };
        if (i === chunks.length - 1) u.onend = function () { if (opts.prio && gen === spGen) endPrio(gen); };
        /* держим ссылку: иначе Chrome может собрать utterance сборщиком мусора и фраза оборвётся/не начнётся */
        window.__vgUtt = (window.__vgUtt || []).concat([u]).slice(-12);
        try { speechSynthesis.speak(u); } catch (e) {}
      });
      window.__vgSpoke = (window.__vgSpoke || 0) + 1;
    }
    /* Если что-то звучало — cancel() и пауза 400 мс
       (Chrome на Android теряет speak() сразу после cancel()); если тихо — говорим сразу.
       Разрешение касания в Chrome действует ~5 с, так что пауза его не теряет. */
    if (!busy) say(false); else setTimeout(function () { say(false); }, 400);
    return true;
  }
  /* Разрешение браузера на звук даёт любое касание экрана. После перезагрузки до касания голос
     может быть заблокирован — тогда во всплывающей карточке есть кнопка «Озвучить». */
  var speechPrimed = false;
  function primeSpeech(ev) {
    if (speechPrimed || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    speechPrimed = true;
    try { if (speechSynthesis.paused) speechSynthesis.resume(); } catch (e) {}
    /* Касание кнопки само что-то скажет — пустая фраза перед ней на Android глушит настоящую */
    var t = ev && ev.target && ev.target.closest ? ev.target.closest('button, a, input, label, select, textarea') : null;
    if (t) return;
    try {
      if (!speechSynthesis.speaking && !speechSynthesis.pending) {
        var u = new SpeechSynthesisUtterance(' '); u.volume = 0; u.lang = 'ru-RU'; speechSynthesis.speak(u);
      }
    } catch (e) {}
  }
  function speechAllowed() {
    if (speechPrimed || unlocked) return true;
    var ua = navigator.userActivation;
    return !ua || !!ua.hasBeenActive;
  }
  document.addEventListener('pointerdown', primeSpeech, true);
  document.addEventListener('keydown', primeSpeech, true);
  function chime() {
    if (!tabOpen()) return;
    try {
      var ac = new (window.AudioContext || window.webkitAudioContext)();
      if (ac.resume) ac.resume();
      [880, 1174, 1568].forEach(function (f, i) {
        var o = ac.createOscillator(), g = ac.createGain();
        o.frequency.value = f; o.type = 'triangle';
        g.gain.setValueAtTime(0.0001, ac.currentTime);
        g.gain.exponentialRampToValueAtTime(0.18, ac.currentTime + 0.02 + i * 0.16);
        g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.22 + i * 0.16);
        o.connect(g); g.connect(ac.destination);
        o.start(ac.currentTime + i * 0.16); o.stop(ac.currentTime + 0.28 + i * 0.16);
      });
    } catch (e) {}
  }
  function inAppBrowser() {
    return !!(window.TelegramWebviewProxy || window.TelegramWebview ||
      /Telegram|FBAN|FBAV|FB_IAB|FBIOS|Instagram|Line\/|MicroMessenger|VKClient|OKApp|; wv\)/i.test(UA));
  }
  function isWebApkBrowser() {
    if (!IS_ANDROID || inAppBrowser()) return false;
    if (/SamsungBrowser/i.test(UA)) return true;
    if (/YaBrowser|YaApp|OPR\/|Opera|EdgA|Edg\/|UCBrowser|MiuiBrowser|HeyTap|Brave/i.test(UA)) return false;
    return /Chrome\//i.test(UA);
  }

  function parseTons(s) {
    s = String(s || '').toLowerCase().replace(/ё/g, 'е');
    if (/5\s*т|пяти т|пять т|до пяти/.test(s) && !/500|пятьсот/.test(s)) return 5000;
    if (/3\s*т|трех|трёх|три т/.test(s)) return 3000;
    if (/2\s*т|двух|две т|два т/.test(s)) return 2000;
    if (/1\s*т|одна т|одну т|тонна|тонну/.test(s) && !/2|3|5|двух|трех|пяти/.test(s)) return 1000;
    if (/500|пятьсот|пол\s*тон/.test(s)) return 500;
    for (var i = TONS.length - 1; i >= 0; i--) {
      var keys = TONS[i].keys.split(' ');
      for (var k = 0; k < keys.length; k++) if (keys[k].length > 1 && s.indexOf(keys[k]) >= 0) return TONS[i].kg;
    }
    return 0;
  }
  function parsePhoneSpeech(s) {
    var map = { ноль: '0', нуль: '0', один: '1', раз: '1', два: '2', две: '2', три: '3', четыре: '4', пять: '5', шесть: '6', семь: '7', восемь: '8', девять: '9' };
    var t = String(s || '').toLowerCase().replace(/ё/g, 'е');
    Object.keys(map).forEach(function (w) { t = t.replace(new RegExp(w, 'g'), ' ' + map[w] + ' '); });
    return normPhone(t);
  }
  function parseRole(s) {
    s = String(s || '').toLowerCase().replace(/ё/g, 'е');
    if (/водител|шофер|шофёр|газел|машинист/.test(s)) return 'driver';
    if (/перевозк|клиент|заказ|ищу|нужна|грузить|груз /.test(s) || s === 'груз') return 'client';
    return '';
  }

  /* ---------- микрофон ----------
     Одна короткая сессия распознавания на одно касание (continuous=false), без автоперезапуска.
     На Android Chrome микрофон и синтез речи делят аудиофокус: пока распознавание открыто, голос
     молчит, а если голос звучит при старте — распознавание зависает и onend не приходит.
     Поэтому: перед стартом гасим голос; ответ обрабатываем только ПОСЛЕ закрытия сессии;
     второе касание, тишина 8 с, ошибка или зависание — всегда закрывают сессию и гасят кнопку. */
  var recState = 'idle', recTimers = [], recDeferred = null, recSession = 0;
  function micUi(on) {
    var m = $('mic'); if (!m) return;
    m.classList.toggle('on', !!on);
    m.setAttribute('aria-pressed', on ? 'true' : 'false');
    m.setAttribute('aria-label', on ? 'Остановить микрофон' : 'Говорить');
    var h = $('mic-hint');
    if (h) h.textContent = on ? 'Слушаю… говорите. Нажмите ещё раз, чтобы остановить.' : 'Нажмите микрофон и скажите ответ — или нажмите кнопку на экране';
  }
  function recClear() { recTimers.forEach(clearTimeout); recTimers = []; }
  function hardStopRec() {
    recClear();
    var r = rec; rec = null; recSession++;
    if (r) {
      r.onresult = r.onend = r.onerror = r.onstart = r.onspeechend = r.onnomatch = null;
      try { r.abort(); } catch (e) {}
    }
    var was = recState !== 'idle';
    recState = 'idle'; listenOn = false; micUi(false);
    window.__vgRec = 'idle';
    if (was && recDeferred) { var d = recDeferred; recDeferred = null; setTimeout(function () { speak(d.text, d.force); }, 300); }
  }
  function micDeniedHelp() {
    sheet('Разрешите микрофон',
      '<p class="lead">Браузер не дал доступ к микрофону.</p>' +
      '<ol class="fine" style="text-align:left;line-height:1.5">' +
      '<li>Нажмите на значок слева от адреса сайта (замок или ⓘ).</li>' +
      '<li>«Разрешения» → «Микрофон» → «Разрешить».</li>' +
      '<li>Если не помогло: Настройки Android → Приложения → Chrome → Разрешения → Микрофон → Разрешить.</li></ol>' +
      '<p class="fine">Можно и без микрофона — просто нажимайте кнопки на экране.</p>');
  }
  function speakingNow() {
    try { return !!(window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending)); } catch (e) { return false; }
  }
  function startListen() {
    if (window.VGConsent && !VGConsent.ok()) return;
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast('Голосовой ввод в этом браузере не поддерживается. Нажмите кнопку на экране.'); return; }
    unlocked = true; speechPrimed = true;
    if (IS_BRAVE && recState === 'idle') { hardStopRec(); srBroken('brave'); openInChromeSheet('brave'); return; }
    /* второе касание — стоп; UI гасим сразу, не дожидаясь onend (на Android он может не прийти) */
    if (recState !== 'idle') { hardStopRec(); return; }
    var wait = 0;
    if (speakingNow()) { try { stopQueue(); } catch (e) { try { speechSynthesis.cancel(); } catch (e2) {} spGen++; endPrio(null, true); } wait = 350; }
    recState = 'starting'; listenOn = true; micUi(true); window.__vgRec = 'starting';
    var my = ++recSession, got = '', interim = '';
    var begin = function () {
      if (my !== recSession) return;
      var r = new SR(); rec = r;
      r.lang = 'ru-RU'; r.continuous = false; r.interimResults = true; r.maxAlternatives = 3;
      r.onstart = function () { if (my === recSession) { recState = 'listening'; window.__vgRec = 'listening'; } };
      r.onresult = function (ev) {
        if (my !== recSession) return;
        for (var i = ev.resultIndex || 0; i < ev.results.length; i++) {
          var res = ev.results[i];
          var tx = ''; try { tx = res[0].transcript || ''; } catch (e) {}
          if (res && res.isFinal !== false) got = tx || got; else if (tx) interim = tx;
        }
        if (got) { try { r.stop(); } catch (e) {} finish(); }
      };
      r.onspeechend = function () { try { r.stop(); } catch (e) {} };
      r.onnomatch = function () { if (my === recSession) toast('Не расслышал. Нажмите микрофон и повторите.'); };
      r.onerror = function (e) {
        if (my !== recSession) return;
        var er = e && e.error;
        if (IS_BRAVE || (er === 'service-not-allowed' && IS_ANDROID) || false) { hardStopRec(); srBroken('brave'); openInChromeSheet(IS_BRAVE ? 'brave' : 'other'); return; }
        if (er === 'not-allowed' || er === 'service-not-allowed') { hardStopRec(); micDeniedHelp(); return; }
        if (er === 'no-speech') toast('Не услышал. Нажмите микрофон и говорите сразу.');
        else if (er === 'audio-capture') toast('Микрофон занят или недоступен. Нажмите кнопку на экране.');
        else if (er === 'network') toast('Нет интернета для распознавания речи. Нажмите кнопку на экране.');
        else if (er && er !== 'aborted') toast('Микрофон не сработал. Нажмите кнопку на экране.');
        finish();
      };
      r.onend = function () { if (my === recSession) finish(); };
      /* микрофон так и не включился за 4 с (Brave, Android WebView и т.п.) — закрываем и подсказываем */
      recTimers.push(setTimeout(function () {
        if (my === recSession && recState === 'starting') { hardStopRec(); toast('Микрофон не включился в этом браузере'); if (IS_ANDROID) srBroken('other'); }
      }, 4000));
      /* тишина 8 с — стоп; 12 с — закрываем принудительно */
      recTimers.push(setTimeout(function () { if (my === recSession) { try { r.stop(); } catch (e) {} } }, 8000));
      recTimers.push(setTimeout(function () { if (my === recSession) finish(); }, 12000));
      try { r.start(); } catch (e) { hardStopRec(); toast('Не удалось включить микрофон'); }
    };
    var done = false;
    function finish() {
      if (done || my !== recSession) return;
      done = true;
      var t = got || interim;
      hardStopRec();
      /* ответ — только после закрытия микрофона, чтобы голос следующего шага не молчал */
      if (t) setTimeout(function () { onVoice(t); }, 250);
    }
    if (wait) setTimeout(begin, wait); else begin();
  }
  /* Нет распознавания речи — прячем микрофон, остаются кнопки и клавиатура */
  (function () {
    if (window.SpeechRecognition || window.webkitSpeechRecognition) return;
    var row = document.querySelector('.mic-row'); if (row) row.hidden = true;
    var h = $('mic-hint'); if (h) h.textContent = 'Голосовой ввод в этом браузере недоступен — выбирайте кнопки и вводите с клавиатуры.';
  })();
  /* Brave: распознавание речи не работает (start() зависает/ошибка), голоса синтеза скрыты защитой
     от отпечатков — голос молчит. Прячем микрофон и предлагаем открыть сайт в Chrome. */
  var IS_BRAVE = false;
  try { IS_BRAVE = !!(navigator.brave && typeof navigator.brave.isBrave === 'function'); } catch (e) {}
  function chromeIntentUrl() {
    var u = location.href.replace(/#.*$/, '');
    return 'intent://' + location.host + location.pathname + location.search +
      '#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=' + encodeURIComponent(u) + ';end';
  }
  function copyLink() {
    var u = location.href.replace(/#.*$/, '');
    var ok = function () { toast('Ссылка скопирована — вставьте её в Chrome'); };
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(u).then(ok, function () { window.prompt('Скопируйте ссылку:', u); }); return; } } catch (e) {}
    window.prompt('Скопируйте ссылку:', u);
  }
  function openInChromeSheet(why) {
    window.__vgBraveSheet = (window.__vgBraveSheet || 0) + 1;
    var box = sheet(why === 'brave' ? 'В Brave голос и микрофон не работают' : 'Голосовой ввод здесь не работает',
      '<p class="lead">' + (why === 'brave'
        ? 'Браузер Brave блокирует распознавание речи и голос. Откройте ВЕЗУ в Chrome — там всё работает.'
        : 'Этот браузер не даёт распознавать речь. Откройте ВЕЗУ в Chrome или вводите кнопками и клавиатурой.') + '</p>' +
      (IS_ANDROID ? '<a class="btn btn-grad" id="open-chrome" href="' + esc(chromeIntentUrl()) + '">Открыть в Chrome</a>' : '') +
      '<button type="button" class="btn btn-card" id="copy-link" style="margin-top:10px">📋 Скопировать ссылку</button>' +
      '<p class="fine">Без голоса тоже можно: выбирайте кнопки и вводите с клавиатуры.</p>');
    var el = (box && box.el) || document;
    var c = el.querySelector('#copy-link'); if (c) c.addEventListener('click', copyLink);
  }
  function srBroken(why) {
    var row = document.querySelector('.mic-row'); if (row) row.hidden = true;
    var h = $('mic-hint');
    if (h) {
      h.innerHTML = (why === 'brave' ? 'В Brave голос и микрофон не работают. ' : 'Голосовой ввод в этом браузере не работает. ') +
        '<button type="button" class="vgchk" id="open-chrome-hint">Открыть в Chrome</button>';
      var b = $('open-chrome-hint'); if (b) b.addEventListener('click', function () { openInChromeSheet(why); });
    }
  }
  function maybeBraveBanner() {
    if (!IS_BRAVE) return;
    srBroken('brave');
    var last = +ls('vg-brave-hint') || 0;
    if (Date.now() - last < 24 * 3600 * 1000) return;
    ls('vg-brave-hint', Date.now());
    setTimeout(function () { openInChromeSheet('brave'); }, 600);
  }
  if (IS_BRAVE) {
    try { navigator.brave.isBrave().then(function (b) { if (b) maybeBraveBanner(); }, function () { maybeBraveBanner(); }); } catch (e) { maybeBraveBanner(); }
  }

  /* Подсказка, если на телефоне нет русского голоса или синтез не работает */
  var ttsHintShown = false; try { ttsHintShown = sessionStorage.getItem('vg-tts-hint-s') === '1'; } catch (e) {}
  var TTS_PLAY = 'https://play.google.com/store/apps/details?id=com.google.android.tts';
  function ttsStepsHtml() {
    return '<ol class="fine" style="text-align:left;line-height:1.5">' +
      '<li>Настройки телефона → «Система» (или «Общие настройки»).</li>' +
      '<li>«Язык и ввод» → «Преобразование текста в речь» (синтез речи).</li>' +
      '<li>Предпочитаемый движок: «Google» (Speech Services by Google).</li>' +
      '<li>⚙️ рядом с движком → «Установка голосовых данных» → «Русский» → скачать; язык синтеза — Русский.</li>' +
      '<li>Проверьте громкость мультимедиа.</li></ol>' +
      '<a class="btn btn-card" id="tts-play" href="' + TTS_PLAY + '" target="_blank" rel="noopener" style="margin-top:8px">Скачать «Синтез речи Google» в Play Маркете</a>';
  }
  /* force=true — по касанию кнопки («Прослушать заявку», «Проверить голос»): показываем всегда;
     иначе (автоголос) — не чаще одного раза за сеанс */
  function ttsHint(why, force) {
    if (muted && !force) return;
    if (IS_BRAVE && !force) return; /* в Brave уже есть своя подсказка «откройте в Chrome» */
    if (!force) {
      if (ttsHintShown) return;
      if (typeof sheetLive !== 'undefined' && sheetLive) return; /* не поверх другого окна */
    }
    ttsHintShown = true; try { sessionStorage.setItem('vg-tts-hint-s', '1'); } catch (e) {}
    window.__vgTtsHint = why || 'tts';
    var ff = !!IS_FIREFOX, noRu = why === 'нет русского голоса' || why === 'firefox';
    var lead = ff
      ? 'В Firefox голос берётся из настроек телефона: Настройки → Специальные возможности → Синтез речи → Язык: Русский, или откройте в Chrome.'
      : (noRu ? 'На этом телефоне не найден русский голос, поэтому приложение молчит (иначе текст читался бы по-китайски). Установите русский голос — это 2 минуты:' : 'Телефон не смог прочитать текст вслух.');
    var box = sheet(ff ? 'Голос в Firefox' : (noRu ? 'Нет русского голоса' : 'Нет голоса на телефоне'),
      '<p class="lead">' + lead + '</p>' +
      (ff ? '' : ttsStepsHtml()) +
      (IS_ANDROID ? '<a class="btn btn-grad" id="tts-chrome" href="' + esc(chromeIntentUrl()) + '" style="margin-top:8px">Открыть в Chrome</a>' : '') +
      '<button type="button" class="btn btn-card" id="tts-copy" style="margin-top:10px">📋 Скопировать ссылку</button>' +
      (ff ? '<p class="fine" style="margin-top:10px">Пока язык синтеза не русский, Firefox может читать «по-китайски». В этом случае лучше открыть сайт в Chrome.</p>' : ''));
    var el = (box && box.el) || document;
    var c = el.querySelector('#tts-copy'); if (c) c.addEventListener('click', copyLink);
  }
  function checkRuVoices() {
    if (!window.speechSynthesis || muted) return;
    try { pickVoice(); } catch (e) {}
    if (noRuVoice()) ttsHint(IS_FIREFOX ? 'firefox' : 'нет русского голоса');
  }
  setTimeout(checkRuVoices, 2500);

  /* «Проверить голос»: панель всегда открывается (все ошибки ловим), в Firefox без
     подтверждённого русского голоса не говорим — иначе системный TTS может читать по-китайски. */
  function voiceCheck() {
    if (voicesPending()) { setTimeout(voiceCheck, Math.max(100, 1550 - (Date.now() - T_LOAD))); return; }
    var SS = null, all = [], ru = [], ev = { start: false, end: false, error: '' }, box = null, waited = false, threw = '';
    try {
      try { if (typeof recState !== 'undefined' && recState && recState !== 'idle') hardStopRec(); } catch (e) {}
      SS = window.speechSynthesis;
      try { pickVoice(); } catch (e) {}
      try { all = (voicesAll && voicesAll.length ? voicesAll : (SS && SS.getVoices()) || []) || []; } catch (e) { all = voicesAll || []; }
      ru = all.filter(isRuVoice);
      var canSpeak = !muted && !noRuVoice() && SS && window.SpeechSynthesisUtterance;
      if (canSpeak) {
        var busyC = false;
        try { busyC = !!(SS.speaking || SS.pending); if (busyC) SS.cancel(); } catch (e) {}
        try { stopQueue(); } catch (e) { spGen++; }
        var u = new SpeechSynthesisUtterance('Проверка голоса. Если вы это слышите, голос работает.');
        u.lang = 'ru-RU'; u.rate = 1;
        var vv = ruVoice(); if (vv) { try { u.voice = vv; } catch (e) {} }
        u.onstart = function () { ev.start = true; try { draw(); } catch (e) {} };
        u.onend = function () { ev.end = true; try { draw(); } catch (e) {} };
        u.onerror = function (e) { ev.error = (e && e.error) || 'error'; try { draw(); } catch (e2) {} };
        window.__vgUtt = (window.__vgUtt || []).concat([u]).slice(-12);
        var go1 = function () { try { SS.speak(u); } catch (e) { ev.error = 'speak: ' + (e && e.message || e); try { draw(); } catch (e2) {} } };
        if (busyC) setTimeout(go1, 150); else go1();
      } else if (noRuVoice()) {
        ev.error = ev.error || 'no-ru-voice';
      }
    } catch (e) { threw = String((e && e.message) || e); }
    try {
      box = sheet('Проверка голоса', '<div id="vchk" class="fine" style="text-align:left;line-height:1.6"></div>');
    } catch (e) {
      threw = (threw ? threw + '; ' : '') + 'sheet: ' + ((e && e.message) || e);
      try {
        var fb = document.createElement('div'); fb.className = 'sheet'; fb.id = 'vchk-fb';
        fb.innerHTML = '<div class="box"><h2>Проверка голоса</h2><div id="vchk" class="fine"></div><button type="button" class="btn btn-glass" data-close>Закрыть</button></div>';
        document.body.appendChild(fb);
        fb.addEventListener('click', function (ev2) { if (ev2.target.getAttribute('data-close') != null) fb.remove(); });
        box = { el: fb };
      } catch (e2) {}
    }
    setTimeout(function () { waited = true; try { draw(); } catch (e) {} }, 2000);
    function yn(b) { return b ? '✅ да' : '❌ нет'; }
    function browserName() {
      if (IS_BRAVE) return 'Brave ⚠️ — голос и микрофон в нём не работают, откройте в Chrome';
      if (IS_FIREFOX) return 'Firefox';
      if (/Chrome\//.test(UA) && !/Edg\//.test(UA)) return 'Chrome';
      return 'другой';
    }
    function voiceLines() {
      if (!all.length) return 'нет (список пуст)';
      return all.slice(0, 12).map(function (v, i) {
        return (i + 1) + '. «' + esc(v.name || '—') + '» lang=' + esc(v.lang || '∅') + (isRuVoice(v) ? ' ← русский' : '');
      }).join('<br>');
    }
    function draw() {
      var el = null;
      try { el = (box && box.el && box.el.querySelector) ? box.el.querySelector('#vchk') : document.getElementById('vchk'); } catch (e) {}
      if (!el) return;
      var ffBad = IS_FIREFOX && (noRuVoice() || (waited && !ev.start));
      var bad = !SS || ev.error || (waited && !ev.start) || ffBad;
      var hint = '';
      if (IS_FIREFOX && bad) {
        hint = '<p class="lead" style="margin-top:10px">В Firefox голос берётся из настроек телефона: Настройки → Специальные возможности → Синтез речи → Язык: Русский, или откройте в Chrome.</p>' +
          (IS_ANDROID ? '<a class="btn btn-grad" href="' + esc(chromeIntentUrl()) + '" style="margin-top:8px">Открыть в Chrome</a>' : '') +
          '<button type="button" class="btn btn-card" id="vchk-copy" style="margin-top:8px">📋 Скопировать ссылку</button>';
      } else if (bad) {
        hint = '<p class="lead" style="margin-top:10px">' + (noRuVoice() ? 'Русский голос не найден — приложение молчит, чтобы не читать по-китайски.' : 'Телефон не произносит текст.') + ' Как исправить:</p>' + ttsStepsHtml() +
          (IS_BRAVE || !/Chrome\//.test(UA) ? '<a class="btn btn-grad" href="' + esc(chromeIntentUrl()) + '" style="margin-top:8px">Открыть в Chrome</a>' : '');
      }
      el.innerHTML =
        '<b>Версия:</b> ' + esc(APP_VER) + '<br>' +
        '<b>Браузер:</b> ' + browserName() + '<br>' +
        '<b>Синтез речи в браузере:</b> ' + yn(!!SS) + '<br>' +
        '<b>Голосов:</b> ' + all.length + ', <b>русских:</b> ' + ru.length + (voice ? ' — выбран: ' + esc(voice.name) + ' [' + esc(voice.lang || '∅') + ']' : '') + '<br>' +
        '<b>Список:</b><br>' + voiceLines() + '<br>' +
        '<b>Звук в приложении:</b> ' + (muted ? '🔇 выключен (нажмите 🔇 вверху справа)' : '🔊 включён') + '<br>' +
        '<b>Микрофон:</b> ' + (typeof recState !== 'undefined' && recState && recState !== 'idle' ? 'был включён — выключен' : 'выключен') + '<br>' +
        '<b>Начал говорить:</b> ' + (ev.start ? '✅ да' : (waited ? '❌ нет' : '…')) +
        ' · <b>закончил:</b> ' + (ev.end ? '✅' : '—') +
        (ev.error ? '<br><b>Ошибка:</b> ' + esc(ev.error) : '') +
        (threw ? '<br><b>Сбой проверки:</b> ' + esc(threw) : '') +
        hint +
        '<p class="fine">Сделайте скриншот этого окна и отправьте нам.</p>';
      var cp = el.querySelector('#vchk-copy');
      if (cp && !cp._b) { cp._b = 1; cp.addEventListener('click', function () { try { copyLink(); } catch (e) {} }); }
    }
    try { draw(); } catch (e) {}
  }

  /* ---------- город ---------- */
  function getCity() { return ls('vg-city') || ''; }
  function setCity(c) {
    c = String(c || '').trim();
    if (!c) return;
    ls('vg-city', c);
    var b = $('citybtn'); if (b) b.textContent = c;
    if (state.me && state.role === 'driver') {
      rpc('vg_register_driver', { p_key: driverKey(), p_phone: state.me.phone, p_plate: state.me.plate || '', p_tonnage: state.me.tonnage_kg, p_city: c, p_consent: CFG.CONSENT || 'vg_driver_v1' })
        .then(function (m) { state.me = m; }).catch(function () {});
    } else {
      state.cityCap = null;
      loadCityCap(true);
    }
  }
  function openCitySheet() {
    var cur = getCity();
    var box = sheet('Город', '<div id="clist"></div><label class="fld"><span>Другой город</span><input class="inp" id="cityother" placeholder="Название"></label><button type="button" class="btn btn-grad" id="citygo">Выбрать</button>');
    var list = box.querySelector('#clist');
    CITIES.forEach(function (c) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'qchip' + (c === cur ? ' on' : ''); b.textContent = c;
      b.addEventListener('click', function () { setCity(c); box.close(); speak('Город ' + c); if (state.screen === 'd-feed') loadFeed(); else if (state.screen === 'd-profile' || state.screen === 'c-tons' || state.screen === 'c-confirm') render(); });
      list.appendChild(b);
    });
    box.querySelector('#citygo').addEventListener('click', function () {
      var v = (box.querySelector('#cityother').value || '').trim();
      if (v.length >= 2) { setCity(v); box.close(); if (state.screen === 'd-profile' || state.screen === 'c-tons' || state.screen === 'c-confirm') render(); }
    });
  }
  function ensureCity(done) {
    if (getCity()) return done();
    ls('vg-city-prompted', 1);
    var finish = function (c) { if (c) setCity(c); if (!getCity()) setCity('Караганда'); done(); };
    if (!navigator.geolocation) return openCitySheetFirst(done);
    navigator.geolocation.getCurrentPosition(function (pos) {
      var url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=ru&zoom=10&addressdetails=1&lat=' + pos.coords.latitude + '&lon=' + pos.coords.longitude;
      fetch(url).then(function (r) { return r.json(); }).then(function (j) {
        var a = (j && j.address) || {}, name = a.city || a.town || a.village || a.state || '';
        var hit = CITIES.filter(function (c) { return c.toLowerCase() === String(name).toLowerCase(); })[0];
        finish(hit || name);
      }).catch(function () { finish(''); });
    }, function () { openCitySheetFirst(done); }, { timeout: 4000, maximumAge: 600000 });
  }
  function openCitySheetFirst(done) {
    if (getCity()) return done();
    openCitySheet();
    // default visible in chip once they close without pick — Karaganda
    setTimeout(function () { if (!getCity()) { /* keep empty until pick, chip shows Город */ } }, 0);
    done();
  }

  /* ---------- UI helpers ---------- */
  function toast(t) {
    var n = document.createElement('div');
    n.setAttribute('role', 'status');
    n.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#1c1648;color:#fff;padding:12px 16px;border-radius:14px;z-index:60;max-width:90%';
    n.textContent = t; document.body.appendChild(n); setTimeout(function () { n.remove(); }, 2800);
  }
  /* Озвучка + всплывашка для каждого события по предложениям цены */
  function announce(text, sayText) {
    if (!text) return;
    toast(text);
    chime();
    speak(sayText || text);
  }
  var sheetLive = null;
  function closeAllSheets(opts) {
    opts = opts || {};
    var cur = sheetLive;
    sheetLive = null;
    document.querySelectorAll('.sheet').forEach(function (n) { n.style.pointerEvents = 'none'; n.remove(); });
    if (cur && cur._cleanup) cur._cleanup(opts);
  }
  /* Свои history.back() при закрытии окна: следующий popstate — наш, а не «Назад» пользователя.
     Иначе быстрое повторное открытие окна (касание фона → снова кнопка) путало историю, и
     «Назад» на Android уводил со страницы вместо закрытия окна. */
  var sheetBacks = [], sheetPopOurs = false;
  function sheetBackFresh() { var t = Date.now(); sheetBacks = sheetBacks.filter(function (x) { return t - x < 1500; }); return sheetBacks.length > 0; }
  window.addEventListener('popstate', function () { sheetPopOurs = sheetBackFresh(); if (sheetPopOurs) sheetBacks.shift(); });
  function sheet(title, html) {
    var reuse = !!(history.state && history.state.vgSheet) && !sheetBackFresh();
    closeAllSheets({ fromPop: true });
    var el = document.createElement('div'); el.className = 'sheet'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    el.innerHTML = '<div class="box"><h2>' + esc(title) + '</h2>' + html + '<button type="button" class="btn btn-glass" data-close style="margin-top:10px">Закрыть</button></div>';
    var closed = false, pushed = false;
    function onPop() { if (sheetPopOurs) { sheetPopOurs = false; return; } close({ fromPop: true }); }
    function onKey(e) { if (e.key === 'Escape') close(e); }
    function cleanup(opts) {
      opts = opts || {};
      window.removeEventListener('popstate', onPop);
      document.removeEventListener('keydown', onKey);
      if (pushed && !opts.fromPop) {
        pushed = false;
        try { sheetBacks.push(Date.now()); history.back(); } catch (err) {}
      }
    }
    function close(ev) {
      if (closed) return;
      closed = true;
      if (ev && ev.preventDefault) { ev.preventDefault(); ev.stopPropagation(); }
      el.style.pointerEvents = 'none';
      if (sheetLive && sheetLive.el === el) sheetLive = null;
      cleanup(ev && ev.fromPop ? { fromPop: true } : {});
      if (el.parentNode) el.remove();
    }
    function shouldClose(t) { return t === el || (t && t.closest && t.closest('[data-close]')); }
    el.addEventListener('pointerdown', function (e) {
      if (shouldClose(e.target)) { e.preventDefault(); e.stopPropagation(); close(e); }
    }, true);
    el.addEventListener('click', function (e) {
      if (shouldClose(e.target)) { e.preventDefault(); e.stopPropagation(); close(e); }
    }, true);
    document.body.appendChild(el);
    document.addEventListener('keydown', onKey);
    try {
      if (reuse || (history.state && history.state.vgSheet)) pushed = true;
      else { history.pushState({ vgSheet: true }, ''); pushed = true; }
    } catch (err) {}
    /* Firefox иногда шлёт popstate в том же такте, что и pushState, и сразу закрывает окно */
    setTimeout(function () { if (!closed) window.addEventListener('popstate', onPop); }, 50);
    var api = { el: el, close: close, _cleanup: cleanup, querySelector: function (s) { return el.querySelector(s); }, querySelectorAll: function (s) { return el.querySelectorAll(s); } };
    sheetLive = api;
    return api;
  }


  function fmtPaidDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Almaty' });
  }
  function subPriceFmt(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸';
  }
  /* Срок оплаты считаем по датам Asia/Almaty: «оплачено до 06.12» — последний рабочий день 06.12 */
  function almDay(d) { return new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Almaty' }); }
  function daysLeft(iso) {
    if (!iso) return null;
    var t = new Date(iso); if (isNaN(t.getTime())) return null;
    var a = almDay(t).split('-'), b = almDay(Date.now()).split('-');
    return Math.round((Date.UTC(+a[0], a[1] - 1, +a[2]) - Date.UTC(+b[0], b[1] - 1, +b[2])) / 86400000);
  }
  function payLeft() { return state.me ? daysLeft(state.me.paid_until) : null; }
  function isUnpaid() { var l = payLeft(); return l !== null && l < 0; }
  function dayWord(n) { n = Math.abs(n); var m = n % 100, k = n % 10; return (m > 10 && m < 20) ? 'дней' : (k === 1 ? 'день' : (k >= 2 && k <= 4 ? 'дня' : 'дней')); }
  function leftText(l) {
    if (l === null) return '';
    if (l < 0) return 'просрочено ' + (-l) + ' ' + dayWord(l);
    if (l === 0) return 'сегодня последний день';
    return 'осталось ' + l + ' ' + dayWord(l);
  }
  function subCardHtml() {
    var until = state.me && state.me.paid_until;
    var dateTxt = fmtPaidDate(until) || 'дата не указана';
    var l = daysLeft(until);
    var warn = l !== null && l < 0 ? '<p class="err" id="sub-off">Сервис отключён: заявки видно, но взять их нельзя, пока не оплатите.</p>'
      : (l !== null && l <= 3 ? '<p class="notice" id="sub-soon">Скоро оплата — не забудьте продлить.</p>' : '');
    return '<div class="sub-card' + (l !== null && l <= 3 ? ' sub-warn' : '') + '" id="sub-card">' +
      '<p class="fld-lab">Подписка</p>' +
      '<p class="sub-until" id="sub-until">Оплачено до ' + esc(dateTxt) + '</p>' +
      (l !== null ? '<p class="sub-left" id="sub-left">' + esc(leftText(l)) + '</p>' : '') + warn +
      '<button type="button" class="btn btn-grad btn-xl" id="paysvc">Оплатить сервис</button>' +
      '</div>';
  }
  /* чип в шапке: ≤3 дней или не оплачено; раз в день — голос и всплывашка */
  function updateSubChip() {
    var c = $('subchip'); if (!c) return;
    var l = state.role === 'driver' ? payLeft() : null;
    if (l === null || l > 3) { c.hidden = true; return; }
    c.hidden = false;
    c.textContent = l < 0 ? '⛔ Не оплачено' : (l === 0 ? '⏰ Оплата сегодня' : '⏰ Оплата: ' + l + ' ' + dayWord(l));
    c.classList.toggle('off', l < 0);
    var day = almDay(Date.now());
    if (ls('vg-pay-remind-day') !== day) {
      ls('vg-pay-remind-day', day);
      var t = l < 0 ? 'Сервис отключён, оплатите, чтобы брать заявки' : (l === 0 ? 'Сегодня последний день оплаты сервиса' : 'Оплата сервиса заканчивается: ' + leftText(l));
      announce(t, t);
    }
  }
  var subRefreshing = false;
  function refreshPaid() {
    if (state.role !== 'driver' || !state.me || !ls('vg-key') || subRefreshing) return;
    subRefreshing = true;
    rpc('vg_me', { p_key: driverKey() }).then(function (m) {
      subRefreshing = false;
      if (!m || !state.me) return;
      var was = isUnpaid();
      state.me.paid_until = m.paid_until;
      updateSubChip();
      if (was !== isUnpaid() && (state.screen === 'd-feed' || state.screen === 'd-profile')) render();
    }).catch(function () { subRefreshing = false; });
  }
  setInterval(function () { if (!document.hidden) refreshPaid(); }, 60000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshPaid(); });
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('[data-pay-need]');
    if (b) { e.preventDefault(); closeReqAlert(); openPaySheet(); }
  });
  function payNeedBtn() { return '<button type="button" class="btn btn-grad btn-xl" data-pay-need>Оплатите сервис, чтобы взять заявку</button>'; }
  function openPaySheet() {
    unlockAudio();
    var cfg = (window.VG_CFG && window.VG_CFG.SUBSCRIPTION) || {};
    var wa = String((window.VG_CFG && window.VG_CFG.PAY_WA) || '77714105797').replace(/\D/g, '');
    var month = cfg.month || 10000, year = cfg.year || 95000, save = cfg.save || (month * 12 - year);
    var m = state.me || {};
    var who = 'Госномер: ' + (m.plate || 'не указан') + '\nТелефон: ' + (fmtPhone(m.phone) || 'не указан') + '\nИмя: ' + (m.name || 'не указано');
    function msg(txt) { return 'Хочу пользоваться сервисом ВЕЗУ груз и оплатить ' + txt + '\n' + who; }
    var plans = {
      month: { label: 'Месяц — ' + subPriceFmt(month), text: msg('1 месяц (' + subPriceFmt(month) + ')') },
      year: { label: 'Год — ' + subPriceFmt(year), text: msg('1 год (' + subPriceFmt(year) + ')') }
    };
    function href(k) { return 'https://wa.me/' + wa + '?text=' + encodeURIComponent(plans[k].text); }
    var box = sheet('Оплатить сервис',
      '<p class="lead">Нажмите на срок — откроется WhatsApp с готовым сообщением. Отправьте его, и мы пришлём реквизиты для оплаты.</p>' +
      '<a class="btn btn-grad btn-xl plan" id="plan-month" data-plan="month" href="' + esc(href('month')) + '" target="_blank" rel="noopener">💬 ' + esc(plans.month.label) + '</a>' +
      '<a class="btn btn-grad btn-xl plan" id="plan-year" data-plan="year" href="' + esc(href('year')) + '" target="_blank" rel="noopener">💬 ' + esc(plans.year.label) + '<small class="plan-save">экономия ' + esc(subPriceFmt(save)) + '</small></a>' +
      '<p class="fine">Если WhatsApp не открылся — скопируйте текст и отправьте на +7 771 410 57 97.</p>' +
      '<div class="pay-steps"><button type="button" class="btn btn-card" id="pay-copy-month">📋 Скопировать: месяц</button>' +
      '<button type="button" class="btn btn-card" id="pay-copy-year">📋 Скопировать: год</button></div>'
    );
    function logIntent(k) {
      try { rpc('vg_pay_intent', { p_key: driverKey(), p_plan: k }).catch(function () {}); } catch (e) {}
    }
    box.el.querySelectorAll('a[data-plan]').forEach(function (a) {
      /* обычная ссылка target=_blank: браузер откроет WhatsApp сам; запись о намерении — отдельно, без ожидания */
      a.addEventListener('click', function () { logIntent(a.getAttribute('data-plan')); toast('Открываем WhatsApp…'); });
    });
    ['month', 'year'].forEach(function (k) {
      box.el.querySelector('#pay-copy-' + k).addEventListener('click', function () {
        var done = function () { toast('Текст скопирован'); logIntent(k); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(plans[k].text).then(done).catch(function () { fallbackCopy(plans[k].text); done(); });
        else { fallbackCopy(plans[k].text); done(); }
      });
    });
    function fallbackCopy(text) {
      var ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;left:-999px;top:0';
      document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove();
    }
  }

  /* ---------- установка и шаринг ---------- */
  var installEvt = null, installedFlag = !!ls('vg-installed');
  function standalone() {
    return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) ||
      navigator.standalone === true || /(?:\?|&)standalone=1(?:&|$)/.test(location.search);
  }
  function showInstallUi() {
    var inst = $('installbtn'), sh = $('sharebtn');
    var hideInst = standalone() || installedFlag;
    if (inst) inst.hidden = hideInst;
    if (sh) sh.hidden = !hideInst;
  }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; showInstallUi(); });
  window.addEventListener('appinstalled', function () { installEvt = null; installedFlag = true; ls('vg-installed', 1); showInstallUi(); toast('Готово! Иконка ВЕЗУ — груз на экране'); });
  function chromeIntent() {
    var u = new URL(SITE, location.href);
    return 'intent://' + u.host + u.pathname + u.search + u.hash + '#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=' + encodeURIComponent(u.href) + ';end';
  }
  function installHelp() {
    var html;
    if (inAppBrowser()) {
      html = '<ol><li>Сайт открыт внутри Telegram или WhatsApp — настоящее приложение отсюда не ставится.</li><li>Нажмите «Открыть в Chrome».</li><li>В Chrome: <b>⋮ → Установить приложение</b>.</li></ol>';
      if (IS_ANDROID) html += '<p><a class="btn btn-grad" href="' + chromeIntent() + '">Открыть в Chrome</a></p>';
    } else if (IS_ANDROID && !isWebApkBrowser()) {
      html = '<ol><li>В этом браузере получится только ярлык.</li><li>Чтобы поставить как приложение, откройте сайт в <b>Chrome</b>.</li><li>Затем <b>⋮ → Установить приложение</b>.</li></ol>';
      html += '<p><a class="btn btn-grad" href="' + chromeIntent() + '">Открыть в Chrome</a></p>';
    } else if (IS_IOS) {
      html = '<ol><li>Откройте сайт в Safari.</li><li>Нажмите «Поделиться».</li><li>«На экран „Домой“».</li></ol>';
    } else {
      html = '<ol><li>В Chrome нажмите <b>⋮</b> вверху справа.</li><li>Выберите <b>«Установить приложение»</b>.</li><li>Подтвердите установку — без значка браузера.</li></ol>';
    }
    sheet('Установить ВЕЗУ — груз', html);
  }
  function doInstall() {
    unlockAudio();
    if (inAppBrowser() || (IS_ANDROID && !isWebApkBrowser())) return installHelp();
    if (installEvt) {
      var ev = installEvt;
      ev.prompt();
      ev.userChoice.then(function (c) { if (c && c.outcome === 'accepted') { installedFlag = true; ls('vg-installed', 1); showInstallUi(); } });
    } else installHelp();
  }
  function qrSvg(text) {
    if (typeof qrcode !== 'function') return '';
    try {
      qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
      var q = qrcode(0, 'L'); q.addData(text, 'Byte'); q.make();
      var n = q.getModuleCount(), m = 2, path = '', r, c;
      for (r = 0; r < n; r++) for (c = 0; c < n; c++) if (q.isDark(r, c)) path += 'M' + (c + m) + ' ' + (r + m) + 'h1v1h-1z';
      var s = n + m * 2;
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + s + ' ' + s + '" shape-rendering="crispEdges"><rect width="' + s + '" height="' + s + '" fill="#fff"/><path d="' + path + '" fill="#0b0b1f"/></svg>';
    } catch (e) { return ''; }
  }
  function openShare() {
    unlockAudio();
    var url = SITE, text = 'ВЕЗУ — груз — найти грузовую машину голосом или кнопкой';
    var wa = 'https://wa.me/?text=' + encodeURIComponent(waJoin(text));
    var tg = 'https://t.me/share/url?url=' + encodeURIComponent(url) + '&text=' + encodeURIComponent(text);
    var s = sheet('Поделиться',
      '<div class="stack">' +
        '<a class="btn btn-wa btn-xl" target="_blank" rel="noopener" href="' + wa + '">WhatsApp</a>' +
        '<a class="btn btn-tg btn-xl" target="_blank" rel="noopener" href="' + tg + '">Telegram</a>' +
        '<button type="button" class="btn btn-card btn-xl" id="sh-link">Ссылка для браузера</button>' +
      '</div>' +
      '<div class="qr-box" id="sh-qr">' + qrSvg(url) + '</div>' +
      '<p class="fine" id="sh-url">' + esc(url) + '</p>');
    s.querySelector('#sh-link').addEventListener('click', function () {
      var go = function () { window.open(url, '_blank', 'noopener'); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () { toast('Ссылка скопирована'); go(); }, go);
      } else go();
    });
  }

  /* ---------- состояние и экраны ---------- */
  var state = { role: ls('vg-role') || '', screen: 'role', me: null, req: null, tons: 0, cargo: '', phone: ls('vg-client-phone') || '', photo: null, plate: '', err: '', notice: '', tick: 0, left: 0, feed: [], match: null, list: [], offers: [], seenIds: {}, seenDecisions: {}, seenOffers: ls('vg-seen-offers') || {}, price: undefined, waitExpired: false, taken: null, pendingOffer: null, restored: false, route: null, routes: {}, focusReq: FOCUS_REQ, tg: null, tgLink: null, pendingAlert: null };
  var tickTimer = 0, pollTimer = 0, feedTimer = 0, roleGen = 0;

  function isActiveWork(w) {
    return !!(w && w.id && (w.status === 'taken' || w.status === 'delivered') && !w.stale);
  }
  var CONFIRM_WAIT_MIN = 60;
  var CONFIRM_REMIND_MIN = 20;
  var TAKE_WAIT_H = 12;
  var TAKE_HINT_AFTER_H = 10;
  var UNDELIVERED_NOTE = 'auto: not delivered 12h';
  var UNDELIVERED_CLIENT = 'Водитель не отметил доставку за 12 часов, заявка закрыта. Если груз не доставлен — создайте заявку заново / напишите в поддержку';
  function confirmLeftMin(r) {
    r = r || {};
    if (!r.delivered_at) return CONFIRM_WAIT_MIN;
    var end = Date.parse(r.delivered_at) + CONFIRM_WAIT_MIN * 60 * 1000;
    var n = Math.ceil((end - Date.now()) / 60000);
    return n > 0 ? n : 0;
  }
  function confirmWaitText(r) {
    var n = confirmLeftMin(r);
    if (n <= 0) return 'Ждём подтверждения заказчика, сейчас закроется автоматически';
    return 'Ждём подтверждения заказчика, автоматически закроется через ' + n + ' мин';
  }
  function isAutoDone(r) {
    return !!(r && r.done_note === 'auto: confirm timeout 60m');
  }
  function isUndeliveredClosed(r) {
    if (!r || r.status !== 'expired') return false;
    var note = r.done_note || r.cancel_reason || '';
    return note === UNDELIVERED_NOTE;
  }
  function takeLeftMin(r) {
    r = r || {};
    if (!r.taken_at) return TAKE_WAIT_H * 60;
    var end = Date.parse(r.taken_at) + TAKE_WAIT_H * 3600 * 1000;
    var n = Math.ceil((end - Date.now()) / 60000);
    return n > 0 ? n : 0;
  }
  function takeHintText(r) {
    var n = takeLeftMin(r);
    if (n <= 0) return 'Отметьте «Доставил», иначе заявка сейчас закроется';
    return 'Отметьте «Доставил», иначе заявка закроется через ' + n + ' мин';
  }
  function shouldHintTake(r) {
    if (!r || r.status !== 'taken' || !r.taken_at) return false;
    return (Date.now() - Date.parse(r.taken_at)) / 3600000 >= TAKE_HINT_AFTER_H;
  }
  function maybeHintTake(r) {
    if (!shouldHintTake(r)) return;
    if (state.takeHinted === r.id) return;
    state.takeHinted = r.id;
    if (tabOpen()) { chime(); speak(takeHintText(r)); toast(takeHintText(r)); }
  }
  function maybeRemindConfirm(r) {
    if (!r || r.status !== 'delivered' || !r.delivered_at) return;
    var elapsed = (Date.now() - Date.parse(r.delivered_at)) / 60000;
    if (elapsed < CONFIRM_REMIND_MIN) return;
    if (state.confirmReminded === r.id) return;
    state.confirmReminded = r.id;
    if (tabOpen()) { chime(); speak('Напоминаем: подтвердите доставку'); toast('Подтвердите доставку'); }
  }
  function clearTaken() {
    state.taken = null;
    state.takenKind = null;
    renderBanner();
  }

  function markRole(role) {
    if (role !== 'driver') closeReqAlert();
    state.role = role; ls('vg-role', role);
    $('sw-drv').classList.toggle('on', role === 'driver');
    $('sw-cli').classList.toggle('on', role === 'client');
    $('sw-drv').setAttribute('aria-pressed', role === 'driver' ? 'true' : 'false');
    $('sw-cli').setAttribute('aria-pressed', role === 'client' ? 'true' : 'false');
    updateSubChip();
    var pb = $('profbtn');
    if (pb) {
      pb.hidden = role !== 'driver';
      pb.classList.toggle('on', role === 'driver' && state.screen === 'd-profile');
    }
  }
  function setRole(role, speakIt) {
    var gen = ++roleGen;
    markRole(role);
    if (!getCity()) openCitySheet();
    resumeLive({ poll: true, feed: role === 'driver', fromVisible: true });
    if (role === 'driver') {
      rpc('vg_me', { p_key: driverKey() }).then(function (m) {
        if (gen !== roleGen || state.role !== 'driver') return;
        state.me = m;
        updateSubChip();
        if (m && m.photo_path) refreshTg(false);
        rpc('vg_driver_active', { p_key: driverKey() }).then(function (w) {
          if (gen !== roleGen || state.role !== 'driver') return;
          if (isActiveWork(w)) {
            state.taken = w; go('d-taken', speakIt);
          } else {
            clearTaken();
            if (w && (w.status === 'done' || isUndeliveredClosed(w))) state.taken = w;
            if (m && m.photo_path && m.mod_status && m.mod_status !== 'approved') go('d-pending', speakIt);
            else if (m && m.photo_path) { go('d-feed', speakIt); loadFeed(); }
            else go('d-start', speakIt);
          }
          maybeAskPush(false);
        }).catch(function () {
          if (gen !== roleGen || state.role !== 'driver') return;
          if (m && m.photo_path && m.mod_status && m.mod_status !== 'approved') go('d-pending', speakIt);
          else if (m && m.photo_path) { go('d-feed', speakIt); loadFeed(); }
          else go('d-start', speakIt);
        });
      }).catch(function () {
        if (gen !== roleGen || state.role !== 'driver') return;
        go('d-start', speakIt);
      });
    } else if (hasStoredRequest()) {
      openActiveRequest(speakIt);
    } else if (needsRate(state.req)) {
      openRateOffer(speakIt);
    } else go('c-tons', speakIt);
  }

  function workPrompt(asClient) {
    var st = (state.req && state.req.status) || (state.taken && state.taken.status) || '';
    if (st === 'delivered') return asClient ? 'Водитель отметил доставку — подтвердите. ' + confirmWaitText(state.req || {}) + '.' : confirmWaitText(state.taken || state.req || {}) + '.';
    if (isUndeliveredClosed(state.req || state.taken) || st === 'expired') {
      if (isUndeliveredClosed(state.req || state.taken)) {
        return asClient ? UNDELIVERED_CLIENT : 'Заявка закрыта: вы не отметили доставку за 12 часов.';
      }
    }
    if (st === 'done') {
      if (isAutoDone(state.req || state.taken)) return asClient ? 'Заявка закрыта автоматически: вы не подтвердили доставку за 60 минут.' : 'Заявка закрыта автоматически: заказчик не подтвердил за 60 минут.';
      return asClient ? (state.req && state.req.rating ? 'Заявка выполнена. Спасибо за оценку.' : 'Заявка выполнена. Оцените водителя, если хотите.') : 'Клиент подтвердил: заявка выполнена.';
    }
    var party = asClient ? state.match : null;
    var phone = asClient ? (state.match && state.match.phone) : (state.taken && state.taken.client_phone);
    var plate = state.match && state.match.plate;
    if (asClient) return 'Заявка в работе. ' + (plate ? 'Водитель, машина ' + plate + ', едет. ' : '') + (phone ? 'Телефон ' + speakDigits(phone) : '');
    return 'Заявка в работе. Телефон клиента ' + (phone ? speakDigits(phone) : '');
  }
  function starsHtml(avg, n) {
    if (!n) return '';
    return '⭐ ' + (avg != null ? String(avg) : '') + (n ? ' · ' + n + ' ' + plural(n, 'оценка', 'оценки', 'оценок') : '');
  }
  function currentPrompt() {

    var m = {
      'role': 'Вы водитель или вам нужна перевозка?',
      'c-tons': (function () {
        var base = 'Какой тоннаж нужен? Чем больше тоннаж, тем дороже услуга.';
        var cap = state.cityCap, city = getCity() || (cap && cap.city);
        if (cap && cap.drivers > 0 && capListPhrase(cap)) return base + ' ' + inCity(city, true) + ' сейчас есть машины ' + capListPhrase(cap) + '.';
        if (cap && cap.drivers === 0) return base + ' ' + inCity(city || 'вашем городе', true) + ' сейчас нет подключённых водителей.';
        return base;
      })(),
      'c-cargo': 'Что везти? Мебель, стройматериалы, переезд, техника или свой вариант. Можно пропустить.',
      'c-route': 'Маршрут, если хотите: откуда и куда везти. Посчитаю километры и примерную цену. Можно пропустить.',
      'c-price': 'Ваша цена в тенге. Можно сказать голосом или выбрать договорную.',
      'c-phone': 'Назовите или введите ваш телефон и нажмите Далее. Заявку вы отправите на следующем шаге.',
      'c-confirm': confirmSay(),
      'c-wait': (function () {
        var cap = (state.sentInfo && state.sentInfo.capacity) || state.cityCap;
        var drivers = state.sentInfo && state.sentInfo.drivers;
        var want = state.tons || (state.req && state.req.tonnage_kg);
        if (drivers === 0 && cap && cap.drivers > 0) {
          return capMismatchText(getCity() || (cap && cap.city), want, cap) + ' Можно отправить другим тоннажем или оставить заявку и ждать.';
        }
        if (drivers === 0 && !(cap && cap.drivers > 0)) {
          return 'Ищем машину. Сейчас в вашем городе нет подключённых водителей. Заявку увидят, как только они появятся. Администратор уведомлён.';
        }
        return 'Ищем машину. Ждём отклик водителя.';
      })(),
      'c-offer': (state.offers[0] ? ('Водитель предлагает ' + priceSay(state.offers[0].price_tenge)) : 'Водитель предложил свою цену.'),
      'c-match': workPrompt(true),
      'c-reopen': 'Водитель отменил заявку. Отправьте водителям снова или закройте её.' + (state.req && state.req.cancel_reason ? ' Причина: ' + state.req.cancel_reason + '.' : ''),
      'c-list': state.offers.length ? 'Есть предложения по цене, и вот все машины города.' : 'Никто не откликнулся, вот все машины, звоните напрямую.',
      'd-start': 'Зарегистрируйтесь: телефон, фото машины с номером и тоннаж.',
      'd-phone': 'Назовите или введите ваш телефон.',
      'd-photo': 'Сфотографируйте машину так, чтобы был виден номер. Можно выбрать фото из галереи.',
      'd-tons': 'Какой тоннаж возите?',
      'd-consent': 'Подтвердите согласие: телефон и фото машины будут показаны клиентам.',
      'd-profile': 'Ваш профиль. Телефон, фото машины, госномер, тоннаж и город. Можно исправить и сохранить.',
      'd-feed': 'Заявки вашего города. Как появится новая — скажу.',
      'd-pending': (state.me && state.me.mod_status === 'rejected')
        ? ('Нужно исправить профиль. ' + (state.me.mod_reason || 'Проверьте данные и фото, затем сохраните ещё раз.'))
        : 'Профиль на проверке. Когда одобрим — появятся заявки.',
      'd-offer': state.pendingOffer ? ('Ждём ответа клиента на вашу цену, ' + priceSay(state.pendingOffer.price_tenge)) : 'Ждём ответа клиента.',
      'd-taken': workPrompt(false)
    };
    return m[state.screen] || '';
  }

  function go(screen, doSpeak) {
    state.screen = screen; state.err = '';
    render();
    var pb = $('profbtn');
    if (pb) pb.classList.toggle('on', state.role === 'driver' && screen === 'd-profile');
    if (['c-wait', 'c-offer', 'c-list'].indexOf(screen) >= 0) startTick();
    if (screen !== 'c-confirm' && (prioOn || qActive)) { if (qActive) stopQueue(doSpeak === false ? false : true); else endPrio(null, true); }
    if (screen === 'c-tons' || screen === 'c-confirm' || screen === 'c-wait') loadCityCap();
    if (doSpeak !== false) speak(currentPrompt(), false, { prio: screen === 'c-confirm' });
  }

  function tonsHtml(selected) {
    var cap = (state.role !== 'driver' && (state.screen === 'c-tons' || state.screen === 'c-confirm')) ? state.cityCap : null;
    var hint = '';
    if (cap) {
      if (cap.drivers > 0 && capListPhrase(cap)) {
        hint = '<p class="cap-hint" id="cap-hint">Сейчас ' + esc(inCity(getCity() || cap.city || 'городе')) + ' есть машины ' + esc(capListPhrase(cap)) + '.</p>';
      } else if (cap.drivers === 0) {
        hint = '<p class="cap-hint cap-none" id="cap-hint">' + esc(inCity(getCity() || cap.city || 'городе', true)) + ' сейчас нет подключённых водителей.</p>';
      }
    }
    return '<div class="tons stack">' + TONS.map(function (t) {
      var miss = cap && cap.drivers > 0 && !capHas(cap, t.kg);
      var ok = cap && capHas(cap, t.kg);
      return '<button type="button" class="btn btn-card btn-xl' + (selected === t.kg ? ' on' : '') + (miss ? ' ton-miss' : '') + (ok ? ' ton-ok' : '') + '" data-ton="' + t.kg + '">' +
        esc(t.label) + (miss ? '<small class="ton-flag miss">пока нет машин</small>' : (ok ? '<small class="ton-flag ok">есть машины</small>' : '')) + '</button>';
    }).join('') + '</div>' + hint + '<p class="caption">Чем больше тоннаж, тем дороже услуга</p>';
  }
  function confirmSay() {
    var cargo = state.cargo ? state.cargo : 'не указано';
    var rt = state.route, parts = ['Проверьте заявку.'];
    var city = getCity(); if (city) parts.push('Город: ' + city + '.');
    parts.push('Тоннаж: ' + (tonSay(state.tons) || 'не указан') + '.');
    parts.push('Что везти: ' + cargo + '.');
    if (hasRoute(rt)) {
      parts.push('Откуда: ' + (rt.from.addr || 'точка на карте') + '.');
      parts.push('Куда: ' + (rt.to.addr || 'точка на карте') + '.');
      if (rt.km != null) {
        var km = Math.round(rt.km);
        parts.push(km < 1 ? 'Маршрут меньше километра.' : 'Маршрут ' + km + ' ' + plural(km, 'километр', 'километра', 'километров') + '.');
        var est = routeEst();
        if (est && !(window.VGCalc && VGCalc.cur())) parts.push('Примерная цена по маршруту ' + priceSay(est) + '.');
      }
    }
    if (window.VGCalc && VGCalc.cur()) parts.push(VGCalc.sayCur());
    parts.push('Ваша цена: ' + priceSay(state.price) + '.');
    parts.push('Телефон: ' + speakDigits(state.phone) + '.');
    parts.push('Если всё верно — отправьте. Если нет — исправьте.');
    return parts.join(' ');
  }
  /* ---------- маршрут (необязательно) ---------- */
  function hasRoute(rt) { return !!(rt && rt.from && rt.to); }
  function routeEst() {
    var rt = state.route;
    if (!hasRoute(rt) || rt.km == null || !window.VGRoute) return null;
    return VGRoute.estimate(state.tons, rt.km);
  }
  function routeSummary() {
    var rt = state.route;
    if (!hasRoute(rt)) return 'не указан';
    return (rt.km != null && window.VGRoute ? VGRoute.fmtKm(rt.km) : '…') + ' · ' + (rt.from.addr || 'точка А') + ' → ' + (rt.to.addr || 'точка Б');
  }
  function routeScreenHtml() {
    var rt = state.route || {};
    var f = rt.from, t = rt.to;
    return '<h1>Маршрут <span>(необязательно)</span></h1>' +
      '<p class="lead">Откуда и куда везти — посчитаем километры и примерную цену. Адреса увидят водители.</p>' +
      '<div class="rt-fld"><p class="fld-lab">🟢 Откуда (загрузка)</p>' +
        '<button type="button" class="btn btn-card" id="rt-here">📍 Я здесь</button>' +
        '<input class="inp" id="rt-from-q" autocomplete="off" placeholder="Улица, дом или место" value="' + esc(f ? f.addr || '' : '') + '">' +
        '<div class="rt-sug" id="rt-from-sug"></div></div>' +
      '<div class="rt-fld"><p class="fld-lab">🏁 Куда (выгрузка)</p>' +
        '<input class="inp" id="rt-to-q" autocomplete="off" placeholder="Улица, дом или место" value="' + esc(t ? t.addr || '' : '') + '">' +
        '<div class="rt-sug" id="rt-to-sug"></div></div>' +
      '<p class="fine rt-hint" id="rt-hint">Или нажмите на карту, чтобы поставить точку «' + (rtActive === 'from' ? 'Откуда' : 'Куда') + '»</p>' +
      '<div class="rt-cmap" id="rt-cmap"></div>' +
      '<div class="rt-sum" id="rt-sum">' + routeSumHtml() + '</div>' +
      '<button type="button" class="btn btn-grad btn-xl" id="rt-next">Далее</button>' +
      '<button type="button" class="btn btn-glass" id="rt-skip">' + (hasRoute(rt) ? 'Без маршрута' : 'Пропустить') + '</button>';
  }
  function routeSumHtml() {
    var rt = state.route;
    if (!hasRoute(rt)) return '';
    if (rt.km == null) return '<p class="status">Считаем маршрут…</p>';
    var est = routeEst();
    return '<div class="rt-leg"><span class="sw sw-del"></span><span>Доставка</span><b id="rt-km">' + esc(VGRoute.fmtKm(rt.km)) + '</b></div>' +
      (est ? '<div class="rt-leg rt-tot"><span></span><span>Цена</span><b id="rt-est">примерно ' + esc(priceFmt(est)) + '</b></div>' : '');
  }
  var rtActive = 'from', rtTimers = {}, rtSeq = 0;
  function rtHint() {
    var h = $('rt-hint');
    if (h) h.textContent = 'Или нажмите на карту, чтобы поставить точку «' + (rtActive === 'from' ? 'Откуда' : 'Куда') + '»';
  }
  function setRoutePoint(which, p) {
    state.route = state.route || {};
    state.route[which] = p;
    state.route.km = null;
    var inp = $('rt-' + which + '-q'); if (inp) inp.value = p.addr || '';
    var sug = $('rt-' + which + '-sug'); if (sug) sug.innerHTML = '';
    rtActive = which === 'from' ? 'to' : (state.route.from ? 'to' : 'from');
    rtHint();
    var sum = $('rt-sum'); if (sum) sum.innerHTML = routeSumHtml();
    var sk = $('rt-skip'); if (sk && hasRoute(state.route)) sk.textContent = 'Без маршрута';
    var seq = ++rtSeq;
    VGRoute.clientDraw(state.route).then(function (r) {
      if (!r || seq !== rtSeq || !hasRoute(state.route)) return;
      state.route.km = Math.round(r.km * 10) / 10;
      state.route.exact = r.exact;
      var s2 = $('rt-sum'); if (s2) s2.innerHTML = routeSumHtml();
      var k = Math.round(r.km), est = routeEst();
      if (state.screen === 'c-route') speak('Маршрут ' + k + ' ' + plural(k, 'километр', 'километра', 'километров') + (est ? '. Примерно ' + priceSay(est) : ''));
    });
  }
  function bindRoute() {
    if (state.screen !== 'c-route' || !window.VGRoute) return;
    var city = getCity();
    var box = $('rt-cmap');
    var tap = function (lat, lng) {
      var which = rtActive;
      setRoutePoint(which, { lat: lat, lng: lng, addr: 'Точка на карте' });
      VGRoute.reverse(lat, lng).then(function (a) {
        if (a && state.route && state.route[which] && state.route[which].lat === lat) {
          state.route[which].addr = a;
          var inp = $('rt-' + which + '-q'); if (inp) inp.value = a;
        }
      });
    };
    VGRoute.centerFor(city).then(function (c) {
      return VGRoute.clientMap(box, c, tap);
    }).then(function () { if (state.route) VGRoute.clientDraw(state.route); })
      .catch(function () { if (box) box.innerHTML = '<p class="fine">Карта не загрузилась — можно ввести адрес</p>'; });
    ['from', 'to'].forEach(function (which) {
      var inp = $('rt-' + which + '-q'), sug = $('rt-' + which + '-sug');
      if (!inp) return;
      inp.addEventListener('focus', function () { rtActive = which; rtHint(); });
      inp.addEventListener('input', function () {
        clearTimeout(rtTimers[which]);
        var q = inp.value.trim();
        if (q.length < 3) { sug.innerHTML = ''; return; }
        rtTimers[which] = setTimeout(function () {
          sug.innerHTML = '<p class="fine">Ищем…</p>';
          VGRoute.search(q, city).then(function (a) {
            if (inp.value.trim() !== q) return;
            if (!a.length) { sug.innerHTML = '<p class="fine">Не нашли. Уточните адрес или нажмите на карту.</p>'; return; }
            sug.innerHTML = a.map(function (x, i) { return '<button type="button" class="rt-opt" data-i="' + i + '">' + esc(x.addr) + '</button>'; }).join('');
            sug.querySelectorAll('[data-i]').forEach(function (b) {
              b.addEventListener('click', function () { setRoutePoint(which, a[+b.getAttribute('data-i')]); });
            });
          }).catch(function () { sug.innerHTML = '<p class="fine">Поиск адреса недоступен. Нажмите на карту.</p>'; });
        }, 800);
      });
    });
    var here = $('rt-here');
    if (here) here.addEventListener('click', function () {
      unlockAudio();
      here.disabled = true; here.textContent = '📍 Определяем…';
      VGRoute.myPos().then(function (p) {
        here.disabled = false; here.textContent = '📍 Я здесь';
        setRoutePoint('from', { lat: p.lat, lng: p.lng, addr: 'Моё место' });
        VGRoute.reverse(p.lat, p.lng).then(function (a) {
          if (a && state.route && state.route.from && state.route.from.lat === p.lat) {
            state.route.from.addr = a; var inp = $('rt-from-q'); if (inp) inp.value = a;
          }
        });
      }).catch(function (e) { here.disabled = false; here.textContent = '📍 Я здесь'; toast(e.message); });
    });
    var nx = $('rt-next'); if (nx) nx.addEventListener('click', function () { routeNext(false); });
    var sk = $('rt-skip'); if (sk) sk.addEventListener('click', function () { routeNext(true); });
  }
  function routeNext(skip) {
    unlockAudio();
    if (skip) { state.route = null; rtActive = 'from'; }
    else if (state.route && !hasRoute(state.route)) {
      if (state.route.from || state.route.to) { toast('Укажите и «Откуда», и «Куда» — или нажмите «Пропустить»'); return; }
      state.route = null;
    } else if (hasRoute(state.route) && state.route.km == null) { toast('Считаем маршрут, секунду…'); return; }
    go(state.reviewing ? 'c-confirm' : 'c-price');
  }
  function routePayload() {
    var rt = state.route;
    if (!hasRoute(rt)) return null;
    var pt = function (p) { return { lat: +(+p.lat).toFixed(6), lng: +(+p.lng).toFixed(6), addr: String(p.addr || '').slice(0, 200) }; };
    return { from: pt(rt.from), to: pt(rt.to), km: rt.km };
  }
  function routeSlot(id) {
    var rt = id && state.routes[id];
    return rt ? '<div class="rt-slot" data-rslot="' + esc(id) + '"></div>' : '';
  }
  function fetchRoutes(ids) {
    if (window.VGCalc) VGCalc.fetchCalc(ids, driverKey()); /* ориентир по калькулятору (calc.js) */
    ids = (ids || []).filter(function (id) { return id && state.routes[id] === undefined; });
    if (!ids.length) return;
    ids.forEach(function (id) { state.routes[id] = null; });
    rpc('vg_request_routes', { p_key: driverKey(), p_dev: null, p_ids: ids.slice(0, 60) }).then(function (m) {
      var got = false;
      ids.forEach(function (id) { if (m && m[id]) { state.routes[id] = m[id]; got = true; } });
      if (got && (state.screen === 'd-feed' || state.screen === 'd-taken')) render();
    }).catch(function () { ids.forEach(function (id) { delete state.routes[id]; }); });
  }
  function confirmLines() {
    return [
      { step: 'c-tons', k: 'Тоннаж', v: tonLabel(state.tons) || 'не указан' },
      { step: 'c-cargo', k: 'Что везти', v: state.cargo || 'не указано' },
      { step: 'c-route', k: 'Маршрут', v: routeSummary() },
      { step: 'c-price', k: 'Цена', v: priceFmt(state.price) },
      { step: 'c-phone', k: 'Телефон', v: fmtPhone(state.phone) || 'не указан' }
    ];
  }

  function driverCard(d, opts) {
    opts = opts || {};
    var img = d.photo_path ? '<img src="' + esc(photoUrl(d.photo_path)) + '" alt="Машина">' : '<div class="ph"></div>';
    var tel = d.phone ? fmtPhone(d.phone) : '';
    return '<article class="card-drv">' + img +
      '<h2>' + esc(d.plate || 'Машина') + '</h2>' +
      '<p>' + esc(tonLabel(d.tonnage_kg)) + (d.city ? ' · ' + esc(d.city) : '') + (tel ? ' · ' + esc(tel) : '') +
        (d.rating_n ? ' · ' + esc(starsHtml(d.rating_avg, d.rating_n)) : '') + '</p>' +
      (d.phone ? '<div class="row-btns"><a class="btn btn-call" href="tel:+' + esc(d.phone) + '">Позвонить</a>' +
        '<a class="btn btn-wa" target="_blank" rel="noopener" href="' + esc(waHref(d.phone, waIntro(opts.reqId || currentReqId(), 'driver'))) + '">WhatsApp</a></div>' : '') +
      '</article>';
  }

  function offerCards(offers) {
    if (!offers || !offers.length) return '';
    return offers.map(function (o, i) {
      var img = o.photo_path ? '<img src="' + esc(photoUrl(o.photo_path)) + '" alt="Машина">' : '';
      return '<article class="card-drv offer-card" data-offer="' + esc(o.id) + '">' + img +
        '<h2>Водитель предлагает ' + esc(priceFmt(o.price_tenge)) + '</h2>' +
        '<p>' + esc(o.plate || 'Машина') + (o.tonnage_kg ? ' · ' + esc(tonLabel(o.tonnage_kg)) : '') +
        (i === 0 && offers.length > 1 ? ' · первое из ' + offers.length : '') + '</p>' +
        '<div class="row-btns"><button type="button" class="btn btn-ok" data-agree="' + esc(o.id) + '">Согласен</button>' +
        '<button type="button" class="btn btn-no" data-decline="' + esc(o.id) + '">Отказаться</button></div></article>';
    }).join('');
  }
  function feedCard(r) {
    var off = r.my_offer;
    var lines = [r.city || ''];
    if (r.cargo) lines.push(r.cargo);
    lines.push(priceFmt(r.price_tenge));
    var acts = '';
    if (isUnpaid()) {
      acts = (off && off.status === 'pending' ? '<p class="status">Ждём ответа клиента на ' + esc(priceFmt(off.price_tenge)) + '</p>' : '') + payNeedBtn();
    } else if (off && off.status === 'pending') {
      acts = '<p class="status">Ждём ответа клиента на ' + esc(priceFmt(off.price_tenge)) + '</p>' +
        '<button type="button" class="btn btn-card" data-counter="' + esc(r.id) + '">💬 Другая цена</button>' +
        '<button type="button" class="btn btn-warn" data-withdraw="' + esc(r.id) + '">Отозвать предложение</button>';
    } else {
      if (off && off.status === 'declined') acts += '<p class="notice">Клиент отказался от ' + esc(priceFmt(off.price_tenge)) + ' — предложите другую цену</p>';
      if (r.price_tenge != null) {
        acts += '<button type="button" class="btn btn-grad btn-xl" data-take-at="' + esc(r.id) + '" data-sum="' + esc(r.price_tenge) + '">✅ Беру за ' + esc(priceFmt(r.price_tenge)) + '</button>';
      }
      acts += '<button type="button" class="btn btn-card btn-xl" data-counter="' + esc(r.id) + '">💬 Своя цена</button>';
    }
    return '<article class="card-drv" id="rq-' + esc(r.id) + '"><h2>' + esc(tonLabel(r.tonnage_kg)) + '</h2><p>' + esc(lines.filter(Boolean).join(' · ')) + '</p>' + (window.VGCalc ? VGCalc.line(r.id) : '') + routeSlot(r.id) + acts + '</article>';
  }
  function isLivePendingOffer(r) {
    var off = r && r.my_offer;
    if (!off || off.status !== 'pending') return false;
    if (r.status && r.status !== 'open') return false;
    if (r.created_at && (Date.now() - Date.parse(r.created_at) > 24 * 3600 * 1000)) return false;
    if (off.created_at && (Date.now() - Date.parse(off.created_at) > 2 * 3600 * 1000)) return false;
    return true;
  }
  function feedOpenList(list) {
    return (list || []).filter(function (r) { return !isLivePendingOffer(r); });
  }
  function feedMineList(list) {
    return (list || []).filter(isLivePendingOffer);
  }
  var mineOffersOpen = false;
  function mineOfferCard(r) {
    var off = r.my_offer || {};
    var bits = [tonLabel(r.tonnage_kg)];
    if (r.cargo) bits.push(r.cargo);
    bits.push('ждём ответа на ' + priceFmt(off.price_tenge));
    return '<article class="card-drv card-mine"><p>' + esc(bits.filter(Boolean).join(' · ')) + '</p>' +
      '<button type="button" class="btn btn-card" data-counter="' + esc(r.id) + '">💬 Другая цена</button>' +
      '<button type="button" class="btn btn-warn" data-withdraw="' + esc(r.id) + '">Отозвать предложение</button></article>';
  }
  function mineOffersBlock(list) {
    if (!list.length) return '';
    return '<details class="mine-offers" id="mine-offers"' + (mineOffersOpen ? ' open' : '') + '>' +
      '<summary>Мои предложения (' + list.length + ')</summary>' +
      list.map(mineOfferCard).join('') +
      '</details>';
  }

  function cargoPriceLine(r) {
    r = r || state.req || {};
    var parts = [];
    if (r.cargo) parts.push(r.cargo);
    parts.push(priceFmt(r.agreed_price != null ? r.agreed_price : r.price_tenge));
    if (r.city) parts.push(r.city);
    return parts.join(' · ');
  }
  function clientWorkHtml() {
    var r = state.req || {};
    var d = state.match || r.driver || {};
    var st = r.status || 'taken';
    var title = st === 'delivered' ? 'Подтвердите <span>доставку</span>' : (isUndeliveredClosed(r) ? 'Заявка <span>закрыта</span>' : (st === 'done' ? (isAutoDone(r) ? 'Заявка <span>закрыта</span>' : 'Заявка <span>выполнена</span>') : 'Заявка <span>в работе</span>'));
    var lead = st === 'delivered' ? '<p class="notice" id="deliver-note">Водитель отметил доставку — подтвердите. Если не подтвердите, заявка закроется через ' + confirmLeftMin(r) + ' мин</p>' :
      (isUndeliveredClosed(r) ? '<p class="notice" id="undelivered-note">' + esc(UNDELIVERED_CLIENT) + '</p>' +
        '<button type="button" class="btn btn-grad btn-xl" id="newafterexp">Создать заявку заново</button>' :
      (st === 'done' ? (isAutoDone(r) ? '<p class="lead">Вы не подтвердили доставку за 60 минут — заявка закрыта автоматически. Можно оценить водителя</p>' : '<p class="lead">Можно оценить водителя</p>') : '<p class="lead">Водитель принял заявку и едет</p>'));
    var h = '<h1>' + title + '</h1>' + lead + '<p class="lead">' + esc(cargoPriceLine(r)) + '</p>' + driverCard(d);
    if (st === 'delivered') h += '<button type="button" class="btn btn-grad btn-xl" id="dodone">✅ Выполнено</button>';
    if (st === 'done' && !r.rating) {
      h += '<p class="lead">Оценить водителя, по желанию</p><div class="stars" id="ratestars">' +
        [1,2,3,4,5].map(function (n) { return '<button type="button" class="qchip star" data-star="' + n + '">' + '⭐'.repeat(n) + '</button>'; }).join('') +
        '</div><button type="button" class="btn btn-glass" id="skiprate">Закрыть / Новая заявка</button>';
    }
    if (st === 'done' && r.rating) {
      h += '<p class="notice">Ваша оценка: ' + '⭐'.repeat(r.rating) + '</p>' +
        '<button type="button" class="btn btn-grad btn-xl" id="skiprate">Закрыть / Новая заявка</button>';
    }
    if (st === 'taken' || st === 'delivered') h += '<button type="button" class="btn btn-warn btn-xl" id="cancelreq">Отменить</button>';
    return h;
  }
  function driverWorkHtml() {
    var t = state.taken || {};
    var st = t.status || (state.req && state.req.status) || '';
    if (!isActiveWork(t) && st !== 'done') {
      var closedLead = isUndeliveredClosed(t)
        ? 'Заявка закрыта: вы не отметили доставку за 12 часов.'
        : 'Эта заявка больше не в работе.';
      return '<h1>Заявка <span>закрыта</span></h1><p class="lead">' + esc(closedLead) + '</p>' +
        '<button type="button" class="btn btn-card" id="tofeed">К заявкам</button>';
    }
    var title = st === 'delivered' ? 'Ждём <span>подтверждения</span>' : (st === 'done' ? 'Заявка <span>выполнена</span>' : 'Заявка <span>в работе</span>');
    var lead = st === 'delivered' ? '<p class="lead" id="confirm-left">' + esc(confirmWaitText(t)) + '</p><p class="notice" id="feed-hold">Новые заявки появятся после завершения текущей</p>' :
      (st === 'done' ? (isAutoDone(t) ? '<p class="lead">Заказчик не подтвердил за 60 минут — заявка закрыта автоматически</p>' : '<p class="lead">Клиент подтвердил выполнение</p>') :
      ('<p class="lead">Позвоните клиенту и выполните перевозку</p>' + (shouldHintTake(t) ? '<p class="notice" id="take-hint">' + esc(takeHintText(t)) + '</p>' : '')));
    var h = '<h1>' + title + '</h1>' + lead;
    if (st === 'taken' || st === 'delivered') h += '<button type="button" class="btn btn-warn btn-xl" id="cancelreq">Отменить</button>';
    h += '<article class="card-drv"><h2>' + esc(fmtPhone(t.client_phone)) + '</h2><p>' +
      esc(cargoPriceLine(t)) + (t.tonnage_kg ? ' · ' + esc(tonLabel(t.tonnage_kg)) : '') + '</p>' +
      (t.client_phone ? '<div class="row-btns"><a class="btn btn-call" href="tel:+' + esc(t.client_phone) + '">Позвонить</a>' +
        '<a class="btn btn-wa" target="_blank" rel="noopener" href="' + esc(waHref(t.client_phone, waIntro(t.id || currentReqId(), 'client'))) + '">WhatsApp</a></div>' : '') +
      '</article>';
    h += (window.VGCalc ? VGCalc.line(t.id) : '') + routeSlot(t.id);
    if (st === 'taken') h += '<button type="button" class="btn btn-grad btn-xl" id="dodeliver">Доставил</button>';
    if (t.rating) h += '<p class="notice">Оценка клиента: ' + '⭐'.repeat(t.rating) + '</p>';
    h += '<button type="button" class="btn btn-card" id="tofeed">К заявкам</button>';
    return h;
  }

  function render() {
    var app = $('app'), h = '';
    if (state.screen === 'role') {
      h = '<h1>Вы <span>водитель</span> или нужна перевозка?</h1>' +
        '<div class="stack">' +
        '<button type="button" class="btn btn-grad btn-xl" data-role="driver">Я водитель</button>' +
        '<button type="button" class="btn btn-card btn-xl" data-role="client">Нужна перевозка</button>' +
        '</div>';
    } else if (state.screen === 'c-tons') {
      h = (state.notice ? '<p class="notice" id="cli-notice">' + esc(state.notice) + '</p>' : '') +
        '<h1>Какая <span>машина</span> нужна?</h1>' + tonsHtml();
    } else if (state.screen === 'c-cargo') {
      h = '<h1>Что <span>везти</span>?</h1><p class="lead">Выберите, скажите голосом или напишите</p>' +
        '<div class="stack">' + CARGO.map(function (c) {
          return '<button type="button" class="btn btn-card btn-xl" data-cargo="' + esc(c.id) + '">' + esc(c.label) + '</button>';
        }).join('') + '</div>' +
        '<label class="fld"><span>Свой вариант</span><input class="inp" id="cargo-txt" maxlength="120" placeholder="Например: пианино, окна…" value="' + esc(state.cargo || '') + '"></label>' +
        '<button type="button" class="btn btn-grad btn-xl" id="gocargo">Далее</button>' +
        '<button type="button" class="btn btn-glass" id="skipcargo">Пропустить</button>';
    } else if (state.screen === 'c-route') {
      h = routeScreenHtml();
    } else if (state.screen === 'c-price') {
      var est0 = routeEst();
      h = '<h1>Ваша цена, <span>₸</span></h1><p class="lead">Водитель подтвердит её или предложит свою</p>' +
        (est0 ? '<button type="button" class="btn btn-card rt-estbtn" data-price="' + est0 + '">💡 По маршруту ' + esc(VGRoute.fmtKm(state.route.km)) + ': примерно ' + esc(priceFmt(est0)) + '</button>' : '') +
        '<label class="fld"><span>Сумма, тенге</span><input class="inp" id="price" inputmode="numeric" pattern="[0-9]*" placeholder="10 000" value="' + esc(state.price ? String(state.price) : '') + '"></label>' +
        '<div class="chips">' + PRICE_CHIPS.map(function (n) {
          return '<button type="button" class="qchip' + (state.price === n ? ' on' : '') + '" data-price="' + n + '">' + esc(priceFmt(n)) + '</button>';
        }).join('') +
        '<button type="button" class="qchip' + (state.price === null ? ' on' : '') + '" data-price-neg="1">Цена договорная</button></div>' +
        '<button type="button" class="btn btn-grad btn-xl" id="goprice">Далее</button>';
    } else if (state.screen === 'c-phone') {
      h = '<h1>Ваш <span>телефон</span></h1><p class="lead">Чтобы водитель мог позвонить</p>' +
        '<label class="fld"><span>Телефон</span><input class="inp" id="phone" inputmode="tel" type="tel" placeholder="+7 7__ ___ __ __" value="' + esc(fmtPhone(state.phone)) + '"></label>' +
        '<button type="button" class="btn btn-grad btn-xl" id="gosend">Далее — проверить заявку</button><p class="fine">Заявка уйдёт водителям после кнопки «Отправить заявку» на следующем экране.</p>';
    } else if (state.screen === 'c-confirm') {
      h = '<h1>Проверьте <span>заявку</span></h1><p class="lead">Если всё верно — отправим водителям вашего города</p>' +
        '<div class="summary">' + confirmLines().map(function (x) {
          return '<button type="button" class="sum-row" data-fix="' + x.step + '"><span>' + esc(x.k) + '</span><b>' + esc(x.v) + '</b></button>';
        }).join('') + '</div>' +
        (routeEst() ? '<div class="rt-estbox" id="rt-estbox"><p>По маршруту <b>' + esc(VGRoute.fmtKm(state.route.km)) + '</b> — примерно <b>' + esc(priceFmt(routeEst())) + '</b></p>' +
          (state.price !== routeEst() ? '<button type="button" class="btn btn-card" id="rt-useest">Поставить ' + esc(priceFmt(routeEst())) + '</button>' : '<p class="fine">Ваша цена совпадает с примерной</p>') + '</div>' : '') +
        '<button type="button" class="btn btn-say" id="sayreq" aria-label="Прослушать заявку голосом">' + (qActive ? '⏹ Остановить' : '🔊 Прослушать заявку') + '</button>' +
        '<p style="text-align:center;margin:-4px 0 12px"><button type="button" class="vgchk" data-vgchk>🔈 Проверить голос</button></p>' +
        '<button type="button" class="btn btn-grad btn-xl" id="goconfirm">✅ Отправить заявку водителям</button>' +
        '<button type="button" class="btn btn-glass" id="fixreq">✏️ Исправить</button>' +
        clientAlertsBlock();
    } else if (state.screen === 'c-wait') {
      h = '<div class="search"><div class="radar" aria-hidden="true"></div>' +
        '<div class="clock" id="clock">' + esc(clockText()) + '</div><p class="status">Ищем машину…</p></div>' +
        sentOkHtml() +
        clientAlertsBlock() +
        '<button type="button" class="btn btn-warn" id="cancelreq">Отменить заявку</button>';
    } else if (state.screen === 'c-offer') {
      h = '<h1>Водитель <span>предлагает</span> цену</h1>' + offerCards(state.offers) +
        '<button type="button" class="btn btn-warn" id="cancelreq">Отменить заявку</button>';
    } else if (state.screen === 'c-match' && (state.match || (state.req && state.req.driver) || isUndeliveredClosed(state.req))) {
      h = clientWorkHtml();
    } else if (state.screen === 'c-reopen' && state.req) {
      var why = (state.req.cancel_reason || '').trim();
      h = '<h1>Водитель <span>отменил</span></h1>' +
        '<p class="notice">' + esc(why ? ('Причина: ' + why) : 'Заявка снова открыта. Можно отправить водителям ещё раз или закрыть.') + '</p>' +
        '<p class="lead">Водители вашего города снова смогут её увидеть, если отправите ещё раз.</p>' +
        '<button type="button" class="btn btn-grad btn-xl" id="rebroadcast">Отправить водителям снова</button>' +
        '<button type="button" class="btn btn-warn btn-xl" id="closereq">Закрыть заявку</button>';
    } else if (state.screen === 'c-list') {
      h = '<h1>Все <span>машины</span> города</h1>' +
        (state.offers.length ? offerCards(state.offers) : '<p class="lead">Никто не откликнулся — звоните напрямую</p>') +
        (state.list.length ? state.list.map(function (d) { return driverCard(d); }).join('') : (state.offers.length ? '' : '<p class="empty">В этом городе пока нет машин на такой тоннаж. Попробуйте позже или другой город.</p>')) +
        '<button type="button" class="btn btn-warn" id="cancelreq">Отменить заявку</button>';
    } else if (state.screen === 'd-start') {
      h = '<h1>Регистрация <span>водителя</span></h1><p class="lead">Телефон, фото машины с номером, тоннаж — и всё</p>' +
        '<button type="button" class="btn btn-grad btn-xl" id="dreg">Зарегистрироваться</button>';
    } else if (state.screen === 'd-phone') {
      h = '<h1>Ваш <span>телефон</span></h1>' +
        '<label class="fld"><span>Телефон</span><input class="inp" id="phone" inputmode="tel" type="tel" placeholder="+7 7__ ___ __ __" value="' + esc(fmtPhone(state.phone || (state.me && state.me.phone))) + '"></label>' +
        '<button type="button" class="btn btn-grad btn-xl" id="gonext">Далее</button>';
    } else if (state.screen === 'd-photo') {
      h = '<h1>Фото машины <span>с номером</span></h1><p class="lead">Снимите так, чтобы госномер был виден. Без людей в кадре.</p>' +
        '<div class="phav" id="phav">' + (state.photoUrl ? '<img src="' + esc(state.photoUrl) + '" alt="">' : 'Фото пока нет') + '</div>' +
        '<div class="photo-actions">' +
        '<label class="btn btn-card">📷 Снять фото<input id="photo-cam" type="file" accept="image/*" capture="environment" hidden></label>' +
        '<label class="btn btn-card">🖼 Из галереи<input id="photo-gal" type="file" accept="image/*" hidden></label>' +
        '</div>' +
        '<label class="fld"><span>Госномер (можно сказать голосом)</span><input class="inp" id="plate" placeholder="123ABC02" value="' + esc(state.plate || (state.me && state.me.plate) || '') + '"></label>' +
        '<button type="button" class="btn btn-grad btn-xl" id="gonext">Далее</button>';
    } else if (state.screen === 'd-tons') {
      h = '<h1>Какой <span>тоннаж</span> возите?</h1>' + tonsHtml() + '<p class="caption">Чем больше тоннаж, тем дороже услуга</p>';
    } else if (state.screen === 'd-consent') {
      h = '<h1>Почти <span>готово</span></h1>' +
        '<label class="consent"><input type="checkbox" id="cons"><span>Мне 18+. Согласен на обработку телефона, фото машины и госномера. <b>Телефон и фото будут показаны клиентам</b>, чтобы они могли позвонить. Подробнее в <a href="privacy.html" target="_blank" rel="noopener">политике</a>.</span></label>' +
        '<button type="button" class="btn btn-grad btn-xl" id="gosave">Готово</button>';
    } else if (state.screen === 'd-profile' && state.me) {
      var rate = (state.me.rating_n ? starsHtml(state.me.rating_avg, state.me.rating_n) : 'Пока нет оценок');
      var prev = state.photoUrl || (state.me.photo_path ? photoUrl(state.me.photo_path) : '');
      if (state.me.mod_status === 'approved') {
        /* одобренный водитель: данные меняются только заявкой админу (profile-edit.js), пока не одобрено — действуют прежние */
        var mp = state.me;
        h = '<h1>Мой <span>профиль</span></h1>' +
          (state.notice ? '<p class="notice" id="profsaved">' + esc(state.notice) + '</p>' : '') +
          '<div id="vg-profile-slot"></div>' +
          '<p class="lead rate-line">' + esc(rate) + '</p>' +
          '<div class="phav" id="phav">' + (prev ? '<img src="' + esc(prev) + '" alt="">' : 'Фото пока нет') + '</div>' +
          '<dl class="prof-sum" id="prof-sum">' +
          '<dt>Имя</dt><dd>' + esc(mp.name || 'не указано') + '</dd>' +
          '<dt>Автомобиль</dt><dd>' + esc(mp.car || 'не указан') + '</dd>' +
          '<dt>Госномер</dt><dd>' + esc(mp.plate || 'не указан') + '</dd>' +
          '<dt>Телефон</dt><dd>' + esc(fmtPhone(mp.phone)) + '</dd>' +
          '<dt>Тоннаж</dt><dd>' + esc(tonLabel(mp.tonnage_kg)) + '</dd>' +
          '<dt>Город</dt><dd>' + esc(mp.city || getCity() || '') + '</dd>' +
          '</dl>' +
          '<button type="button" class="btn btn-grad btn-xl" id="vg-profedit" data-vg-profile-edit>✏️ Редактировать профиль</button>' +
          '<p class="fine">Изменения уходят админу на проверку. Пока не одобрено, действуют прежние данные.</p>' +
          '<button type="button" class="btn btn-card btn-xl" data-vg-support>💬 Написать в поддержку</button>' +
          alertsProfile() +
          subCardHtml() +
          '<button type="button" class="btn btn-glass" id="backprof">Назад</button>';
      } else
      h = '<h1>Мой <span>профиль</span></h1>' +
        (state.notice ? '<p class="notice" id="profsaved">' + esc(state.notice) + '</p>' : '') +
        (state.me.mod_status === 'pending' ? '<p class="notice">Профиль на проверке</p>' : '') +
        (state.me.mod_status === 'rejected' ? '<p class="notice">Нужно исправить: ' + esc(state.me.mod_reason || 'проверьте данные и фото') + '</p>' : '') +
        (state.me.pending_review ? '<p class="notice">Изменения отправлены на проверку. Клиенты пока видят прежние данные.</p>' : '') +
        '<p class="lead rate-line">' + esc(rate) + '</p>' +
        '<label class="fld"><span>Телефон</span><input class="inp" id="phone" inputmode="tel" type="tel" placeholder="+7 7__ ___ __ __" value="' + esc(fmtPhone(state.phone || state.me.phone)) + '"></label>' +
        '<div class="phav" id="phav">' + (prev ? '<img src="' + esc(prev) + '" alt="">' : 'Фото пока нет') + '</div>' +
        '<div class="photo-actions">' +
        '<label class="btn btn-card">📷 Снять фото<input id="photo-cam" type="file" accept="image/*" capture="environment" hidden></label>' +
        '<label class="btn btn-card">🖼 Из галереи<input id="photo-gal" type="file" accept="image/*" hidden></label>' +
        '</div>' +
        '<label class="fld"><span>Госномер</span><input class="inp" id="plate" placeholder="123ABC02" value="' + esc(state.plate || state.me.plate || '') + '"></label>' +
        '<p class="fld-lab">Тоннаж</p>' + tonsHtml(state.tons || state.me.tonnage_kg) +
        '<p class="lead city-line">Город: <b>' + esc(getCity() || state.me.city || 'не выбран') + '</b></p>' +
        '<button type="button" class="btn btn-glass" id="profcity">Сменить город</button>' +
        alertsProfile() +
        subCardHtml() +
        '<button type="button" class="btn btn-grad btn-xl" id="saveprof">Сохранить</button>' +
        '<button type="button" class="btn btn-glass" id="backprof">Назад</button>';
    } else if (state.screen === 'd-pending') {
      var rej = state.me && state.me.mod_status === 'rejected';
      h = '<h1>' + (rej ? 'Нужно <span>исправить</span>' : 'Профиль <span>на проверке</span>') + '</h1>' +
        '<p class="notice">' + esc(rej
          ? ((state.me && state.me.mod_reason) || 'Проверьте данные и фото машины, затем сохраните ещё раз.')
          : 'Карточка отправлена владельцу сайта. Когда одобрим — сюда придут заявки вашего города.') + '</p>' +
        '<button type="button" class="btn btn-grad btn-xl" id="opengprof">Открыть профиль</button>';
    } else if (state.screen === 'd-feed') {
      var openFeed = feedOpenList(state.feed);
      var mineFeed = feedMineList(state.feed);
      h = '<h1>Заявки <span>сейчас</span></h1>' +
        (state.notice ? '<p class="notice" id="drv-notice">' + esc(state.notice) + '</p>' : '') +
        alertsStrip() +
        (openFeed.length ? openFeed.map(feedCard).join('') : (mineFeed.length ? '' : '<p class="empty">Пока заявок в вашем городе нет. Как появится — скажем голосом.</p>')) +
        mineOffersBlock(mineFeed);
    } else if (state.screen === 'd-offer' && state.pendingOffer) {
      h = '<h1>Ждём <span>ответа</span> клиента</h1>' +
        '<p class="price-big">' + esc(priceFmt(state.pendingOffer.price_tenge)) + '</p>' +
        '<p class="lead">Вы предложили свою цену. Скажем, когда клиент ответит. Цену можно менять сколько угодно раз.</p>' +
        '<button type="button" class="btn btn-card btn-xl" id="reoffer">💬 Другая цена</button>' +
        '<button type="button" class="btn btn-warn btn-xl" id="withdrawoff">Отозвать предложение</button>' +
        '<button type="button" class="btn btn-card" id="tofeed">К заявкам</button>';
    } else if (state.screen === 'd-taken' && state.taken) {
      h = driverWorkHtml();
    }
    if (state.err) {
      if (state.screen === 'c-confirm') h = '<p class="err err-top" id="send-err" role="alert">' + esc(state.err) + '</p>' + h;
      else h += '<p class="err">' + esc(state.err) + '</p>';
    }
    if (state.role === 'driver') {
      if (state.screen === 'd-feed') fetchRoutes((state.feed || []).map(function (r) { return r.id; }));
      if (state.screen === 'd-taken' && state.taken && state.taken.id) fetchRoutes([state.taken.id]);
    }
    app.innerHTML = h;
    bindScreen();
    bindRoute();
    var useEst = $('rt-useest');
    if (useEst) useEst.addEventListener('click', function () { unlockAudio(); state.price = routeEst(); render(); speak('Цена ' + priceSay(state.price)); });
    if (window.VGRoute && (state.screen === 'd-feed' || state.screen === 'd-taken')) VGRoute.attach(app, function (id) { return state.routes[id]; });
    if (state.screen === 'c-wait') drawClock();
    bindAlerts();
    if (state.screen === 'd-feed' && state.focusReq) focusFeedReq();
    renderBanner();
  }

  function bindScreen() {
    document.querySelectorAll('[data-role]').forEach(function (b) {
      b.addEventListener('click', function () { unlockAudio(); setRole(b.getAttribute('data-role'), true); });
    });
    document.querySelectorAll('[data-ton]').forEach(function (b) {
      b.addEventListener('click', function () { pickTons(+b.getAttribute('data-ton')); });
    });
    var send = $('gosend'); if (send) send.addEventListener('click', goConfirm);
    var conf = $('goconfirm'); if (conf) conf.addEventListener('click', sendRequest);
    document.querySelectorAll('[data-resend-ton]').forEach(function (b) {
      b.addEventListener('click', function () { resendWithTons(+b.getAttribute('data-resend-ton')); });
    });
    var keep = $('keepwait');
    if (keep) keep.addEventListener('click', function () {
      unlockAudio();
      if (state.sentInfo) state.sentInfo.keep = true;
      render();
      toast('Заявка остаётся. Администратор уведомлён.');
    });
    document.querySelectorAll('[data-vgchk]').forEach(function (b) { b.addEventListener('click', function () { unlocked = true; speechPrimed = true; voiceCheck(); }); });
    var sayr = $('sayreq'); if (sayr) sayr.addEventListener('click', function () {
      /* строго синхронно в обработчике касания — иначе Android Chrome не даст говорить */
      unlocked = true; speechPrimed = true;
      if (qActive) { stopQueue(); return; } /* второе касание — стоп */
      if (noRuVoice()) { ttsHint('нет русского голоса', true); return; }
      if (!speak(confirmSay(), true, { prio: true })) toast('Голос недоступен в этом браузере');
    });
    var fix = $('fixreq'); if (fix) fix.addEventListener('click', function () { state.reviewing = true; go('c-phone'); });
    document.querySelectorAll('[data-fix]').forEach(function (b) {
      b.addEventListener('click', function () { state.reviewing = true; go(b.getAttribute('data-fix')); });
    });
    var next = $('gonext'); if (next) next.addEventListener('click', driverNext);
    var dreg = $('dreg'); if (dreg) dreg.addEventListener('click', function () { go('d-phone'); });
    var save = $('gosave'); if (save) save.addEventListener('click', saveDriver);
    var spr = $('saveprof'); if (spr) spr.addEventListener('click', saveDriverProfile);
    var pay = $('paysvc'); if (pay) pay.addEventListener('click', openPaySheet);
    var bpr = $('backprof'); if (bpr) bpr.addEventListener('click', leaveProfile);
    var pcity = $('profcity'); if (pcity) pcity.addEventListener('click', function () { unlockAudio(); openCitySheet(); });
    var tofeed = $('tofeed'); if (tofeed) tofeed.addEventListener('click', function () {
      if (isActiveWork(state.taken)) { toast('Новые заявки появятся после завершения текущей'); return; }
      state.notice = ''; go('d-feed'); loadFeed();
    });
    var mineEl = $('mine-offers');
    if (mineEl) mineEl.addEventListener('toggle', function () { mineOffersOpen = mineEl.open; });
    var ogp = $('opengprof'); if (ogp) ogp.addEventListener('click', openDriverProfile);
    var cancel = $('cancelreq'); if (cancel) cancel.addEventListener('click', cancelRequest);
    var reb = $('rebroadcast'); if (reb) reb.addEventListener('click', rebroadcastRequest);
    var clore = $('closereq'); if (clore) clore.addEventListener('click', closeReopened);
    var woff = $('withdrawoff'); if (woff) woff.addEventListener('click', function () { withdrawOffer(); });
    var reoff = $('reoffer'); if (reoff) reoff.addEventListener('click', function () { if (state.pendingOffer) openCounter(state.pendingOffer.id); });
    document.querySelectorAll('[data-withdraw]').forEach(function (b) {
      b.addEventListener('click', function () { withdrawOffer(b.getAttribute('data-withdraw')); });
    });
    var deliv = $('dodeliver'); if (deliv) deliv.addEventListener('click', markDelivered);
    var doneb = $('dodone'); if (doneb) doneb.addEventListener('click', confirmDone);
    var newexp = $('newafterexp'); if (newexp) newexp.addEventListener('click', function () {
      dismissRate(state.req && state.req.id); wipeJobLocal(); state.req = null; state.match = null; state.reqStatus = ''; go('c-tons', false);
    });
    document.querySelectorAll('[data-star]').forEach(function (b) {
      b.addEventListener('click', function () { rateDriver(+b.getAttribute('data-star')); });
    });
    var skipr = $('skiprate'); if (skipr) skipr.addEventListener('click', function () { unlockAudio(); dismissRate(state.req && state.req.id); clearActive(''); go(state.role === 'driver' ? 'd-feed' : 'c-tons', false); if (state.role === 'driver') loadFeed(); });
    document.querySelectorAll('[data-cargo]').forEach(function (b) {
      b.addEventListener('click', function () { pickCargo(b.getAttribute('data-cargo')); });
    });
    var goc = $('gocargo'); if (goc) goc.addEventListener('click', confirmCargo);
    var skc = $('skipcargo'); if (skc) skc.addEventListener('click', function () { unlockAudio(); state.cargo = ''; go(state.reviewing ? 'c-confirm' : 'c-route'); });
    document.querySelectorAll('[data-price]').forEach(function (b) {
      b.addEventListener('click', function () { setClientPrice(+b.getAttribute('data-price'), true); });
    });
    var pneg = document.querySelector('[data-price-neg]');
    if (pneg) pneg.addEventListener('click', function () { setClientPrice(null, true); });
    var gop = $('goprice'); if (gop) gop.addEventListener('click', confirmPrice);
    document.querySelectorAll('[data-take-at]').forEach(function (b) {
      b.addEventListener('click', function () { takeReq(b.getAttribute('data-take-at'), +b.getAttribute('data-sum')); });
    });
    document.querySelectorAll('[data-counter]').forEach(function (b) {
      b.addEventListener('click', function () { openCounter(b.getAttribute('data-counter')); });
    });
    document.querySelectorAll('[data-agree]').forEach(function (b) {
      b.addEventListener('click', function () { decideOffer(b.getAttribute('data-agree'), true); });
    });
    document.querySelectorAll('[data-decline]').forEach(function (b) {
      b.addEventListener('click', function () { decideOffer(b.getAttribute('data-decline'), false); });
    });
    var ph = $('phone');
    if (ph) ph.addEventListener('input', function () { this.value = fmtPhone(this.value); });
    ['photo-cam', 'photo-gal'].forEach(function (id) {
      var inp = $(id); if (!inp) return;
      inp.addEventListener('change', function () { if (this.files && this.files[0]) loadPhoto(this.files[0]); });
    });
  }

  function pickTons(kg) {
    unlockAudio();
    state.tons = kg;
    if (state.screen === 'd-profile') { render(); return; }
    if (state.role === 'driver') { go('d-consent'); return; }
    var cap = state.cityCap;
    if (cap && cap.drivers > 0 && !capHas(cap, kg)) {
      var warn = capMismatchText(getCity() || cap.city, kg, cap);
      toast(warn);
      speak(warn);
    }
    go(state.reviewing ? 'c-confirm' : 'c-cargo');
  }
  function pickCargo(id) {
    unlockAudio();
    var c = CARGO.filter(function (x) { return x.id === id; })[0];
    if (!c) return;
    if (c.id === 'другое') {
      state.cargo = ($('cargo-txt') && $('cargo-txt').value.trim()) || '';
      var t = $('cargo-txt'); if (t) t.focus();
      if (state.cargo) go(state.reviewing ? 'c-confirm' : 'c-route');
      else toast('Напишите или скажите, что везти');
      return;
    }
    state.cargo = c.say;
    go(state.reviewing ? 'c-confirm' : 'c-route');
  }
  function confirmCargo() {
    unlockAudio();
    var t = $('cargo-txt');
    var v = t ? t.value.trim() : (state.cargo || '');
    state.cargo = v.slice(0, 120);
    go(state.reviewing ? 'c-confirm' : 'c-route');
  }
  function setClientPrice(n, advance) {
    unlockAudio();
    state.price = n;
    if (advance) afterPrice();
    else render();
  }
  function confirmPrice() {
    unlockAudio();
    var inp = $('price');
    var raw = inp ? inp.value.replace(/\s/g, '') : '';
    if (raw) {
      var n = parseInt(raw, 10);
      if (!n || n < 500 || n > 99999999) { state.err = 'Укажите цену от 500 ₸ или выберите договорную'; render(); return; }
      state.price = n;
    } else if (state.price === undefined) {
      state.err = 'Укажите цену или нажмите «Цена договорная»'; render(); return;
    }
    afterPrice();
  }
  function afterPrice() {
    go(state.reviewing ? 'c-confirm' : 'c-phone');
  }

  function shrinkJpeg(file) {
    return new Promise(function (ok, no) {
      var url = URL.createObjectURL(file), im = new Image();
      im.onload = function () {
        var max = 1280, k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
        var cv = document.createElement('canvas'); cv.width = Math.round(im.naturalWidth * k); cv.height = Math.round(im.naturalHeight * k);
        var g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(im, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        var q = 0.8, d = cv.toDataURL('image/jpeg', q);
        while (d.length > 350000 && q > 0.45) { q -= 0.1; d = cv.toDataURL('image/jpeg', q); }
        ok(d);
      };
      im.onerror = function () { URL.revokeObjectURL(url); no(new Error('Не удалось прочитать фото')); };
      im.src = url;
    });
  }
  function loadPhoto(file) {
    shrinkJpeg(file).then(function (data) {
      state.photo = data; state.photoUrl = data;
      var box = $('phav'); if (box) box.innerHTML = '<img src="' + data + '" alt="">';
    }).catch(function (e) { state.err = e.message; render(); });
  }

  function goConfirm() {
    unlockAudio();
    var inp = $('phone');
    var ph = normPhone(inp ? inp.value : state.phone);
    if (!ph) { state.err = 'Укажите телефон в формате +7 7XX XXX XX XX'; render(); return; }
    state.phone = ph; ls('vg-client-phone', ph);
    if (!getCity()) { openCitySheet(); state.err = 'Сначала выберите город в шапке'; render(); return; }
    if (!state.tons) { go('c-tons'); return; }
    go('c-confirm');
  }
  function sendRequest() {
    unlockAudio();
    var inp = $('phone');
    var ph = normPhone(inp ? inp.value : state.phone);
    if (!ph) { state.err = 'Укажите телефон в формате +7 7XX XXX XX XX'; if (state.screen !== 'c-confirm') { render(); return; } go('c-phone'); return; }
    state.phone = ph; ls('vg-client-phone', ph);
    state.reviewing = false;
    if (!getCity()) { openCitySheet(); state.err = 'Сначала выберите город в шапке'; render(); return; }
    if (hasStoredRequest() && state.req && state.req.status === 'open') {
      openActiveRequest(true); return;
    }
    if (!state.tons) { go('c-tons'); return; }
    if (state.sending) return;
    state.sending = true; state.err = '';
    var goBtn = $('goconfirm'); if (goBtn) { goBtn.disabled = true; goBtn.textContent = 'Отправляем…'; }
    var slow = setTimeout(function () { if (state.sending) toast('Отправляем заявку, подождите…'); }, 4000);
    (window.VGCalc ? VGCalc.beforeCreate() : Promise.resolve()).then(function () { return rpc('vg_create_request', {
      p_dev: devToken(), p_phone: ph, p_tonnage: state.tons, p_city: getCity(),
      p_cargo: state.cargo || '', p_price: state.price == null ? null : state.price,
      p_route: routePayload()
    }); }).then(function (r) {
      clearTimeout(slow); state.sending = false;
      if (!r || !r.id) throw new Error('Заявка не отправилась: сервер не вернул номер. Попробуйте ещё раз');
      if (window.VGCalc) VGCalc.clear();
      state.route = null; rtActive = 'from';
      state.req = r; setTickFrom(r); state.left = waitLeft(); state.waitExpired = state.left <= 0; state.offers = []; state.match = null;
      state.sentInfo = { id: String(r.id).slice(0, 8), drivers: typeof r.drivers === 'number' ? r.drivers : null, capacity: r.capacity || state.cityCap || null };
      if (r.capacity) state.cityCap = r.capacity;
      persistActive();
      go('c-wait'); startWait();
      toast('✅ Заявка №' + state.sentInfo.id + ' отправлена');
      maybeAskPush(true);
    }).catch(function (e) {
      clearTimeout(slow); state.sending = false;
      var msg = (e && e.message) || 'Ошибка';
      if (/Failed to fetch|NetworkError|aborted|Load failed/i.test(msg)) msg = 'Нет связи, заявка НЕ отправлена. Проверьте интернет и нажмите ещё раз';
      else msg = 'Заявка НЕ отправлена: ' + msg;
      state.err = msg; render(); toast(msg);
      var er = $('send-err'); if (er && er.scrollIntoView) er.scrollIntoView({ block: 'center' });
    });
  }

  function createdTick(req) {
    var t = req && req.created_at ? Date.parse(req.created_at) : 0;
    return t && isFinite(t) ? t : 0;
  }
  function setTickFrom(req) {
    var t = createdTick(req);
    if (t) state.tick = t;
    else if (!state.tick) state.tick = Date.now();
    return state.tick;
  }
  function waitLeft() {
    var start = state.tick || 0;
    if (!start) return WAIT;
    var left = WAIT - Math.floor((Date.now() - start) / 1000);
    if (!isFinite(left)) return WAIT;
    return Math.max(0, left);
  }
  function clockText(left) {
    if (left == null) left = waitLeft();
    var m = Math.floor(left / 60), s = left % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function drawClock() {
    var left = waitLeft();
    state.left = left;
    var el = $('clock');
    if (el) el.textContent = clockText(left);
    return left;
  }
  function onTick() {
    var left = drawClock();
    var cl = $('confirm-left');
    if (cl && state.taken && state.taken.status === 'delivered') cl.textContent = confirmWaitText(state.taken);
    var dn = $('deliver-note');
    if (dn && state.req && state.req.status === 'delivered') {
      dn.textContent = 'Водитель отметил доставку — подтвердите. Если не подтвердите, заявка закроется через ' + confirmLeftMin(state.req) + ' мин';
    }
    var th = $('take-hint');
    if (th && state.taken && shouldHintTake(state.taken)) th.textContent = takeHintText(state.taken);
    if (state.taken && state.taken.status === 'taken') maybeHintTake(state.taken);
    if (['c-wait', 'c-offer', 'c-list'].indexOf(state.screen) < 0) return;
    if (left <= 0 && !state.waitExpired) openList();
  }
  function startTick() {
    clearInterval(tickTimer);
    tickTimer = setInterval(onTick, 250);
    onTick();
  }
  function startFeedPoll() {
    clearInterval(feedTimer);
    var hiddenTick = 0;
    feedTimer = setInterval(function () {
      if (state.role !== 'driver' || !state.me) return;
      if (tabOpen()) { loadFeed(); return; }
      if (++hiddenTick % 4 === 0) loadFeed(); /* свёрнуто: раз в ~16 с, если браузер не заморозил вкладку */
    }, 4000);
  }
  function resumeLive(opts) {
    opts = opts || {};
    startTick();
    startReqPoll();
    startFeedPoll();
    if (opts.poll !== false && state.req && state.req.id && tabOpen()) pollRequest(!!opts.fromVisible);
    if (opts.feed && state.role === 'driver' && state.me && tabOpen()) loadFeed();
  }

  function hasStoredRequest() {
    return isLiveRequest(state.req);
  }
  function persistActive() {
    if (!isLiveRequest(state.req)) { wipeJobLocal(); return; }
    ls('vg-active-req', {
      id: state.req.id,
      tick: state.tick,
      tons: state.tons,
      cargo: state.cargo,
      price: state.price,
      waitExpired: state.waitExpired,
      created: state.req.created_at || null,
      wasWork: !!state.req.wasWork
    });
  }
  function offerKey(o) {
    return o.id + '@' + (o.updated_at || o.created_at || '') + ':' + (o.price_tenge == null ? '' : o.price_tenge);
  }
  function rememberOffers(ids) {
    ids.forEach(function (id) { state.seenOffers[id] = 1; });
    ls('vg-seen-offers', state.seenOffers);
  }
  function offerWord(n) {
    return n + ' ' + plural(n, 'предложение', 'предложения', 'предложений');
  }
  function renderBanner() {
    var el = $('reqban'); if (!el) return;
    el.classList.remove('reqban-chip');
    var live = isLiveRequest(state.req);
    if (state.role === 'driver' && isActiveWork(state.taken)) {
      el.hidden = false;
      el.textContent = state.taken.status === 'delivered' ? 'Ждём подтверждения · автозакрытие через ' + confirmLeftMin(state.taken) + ' мин' : (shouldHintTake(state.taken) ? takeHintText(state.taken) : 'У вас заявка · В работе');
      return;
    }
    if (state.role === 'driver') {
      if (!live) { el.hidden = true; el.textContent = ''; return; }
      el.hidden = false;
      el.classList.add('reqban-chip');
      var stD = state.req.status;
      if (stD === 'taken' || stD === 'delivered' || state.match) el.textContent = 'Ваша заявка в работе →';
      else if (stD === 'open' && (state.req.wasWork || state.req.cancelled_by === 'driver')) el.textContent = 'Водитель отменил · откройте заявку →';
      else if (stD === 'done') el.textContent = 'Ваша заявка выполнена →';
      else if ((state.offers || []).length) el.textContent = 'По вашей заявке ' + offerWord(state.offers.length) + ' →';
      else el.textContent = 'Вы ждёте машину →';
      return;
    }
    if (!live) {
      if (needsRate(state.req) && state.screen !== 'c-match') {
        el.hidden = false;
        el.textContent = 'Оцените водителя, если хотите';
        return;
      }
      el.hidden = true; el.textContent = ''; return;
    }
    var n = (state.offers || []).length;
    var st = state.req.status;
    var text;
    if (st === 'delivered') text = 'У вас активная заявка · подтвердите доставку';
    else if (st === 'taken' || state.match) text = 'У вас активная заявка · В работе';
    else if (st === 'open' && (state.req.wasWork || state.req.cancelled_by === 'driver')) text = 'Водитель отменил · выберите, что делать';
    else if (n) text = 'У вас активная заявка · ' + offerWord(n);
    else text = 'У вас активная заявка · ждём водителя';
    el.hidden = false;
    el.textContent = text;
  }
  function applyRequest(r, opts) {
    opts = opts || {};
    if (!r) return;
    if (isUndeliveredClosed(r)) {
      state.req = Object.assign(state.req || {}, r);
      if (r.driver) state.match = r.driver;
      persistActive();
      if (tabOpen() && state.undeliveredSpoken !== r.id) {
        state.undeliveredSpoken = r.id;
        chime(); speak(UNDELIVERED_CLIENT); toast(UNDELIVERED_CLIENT);
      }
      if (state.role === 'client') go('c-match', false);
      else render();
      return;
    }
    if (r.status === 'cancelled' || r.stale || r.status === 'expired') {
      if ((r.status === 'taken' || r.status === 'delivered' || r.status === 'done') && r.driver && !r.stale) { /* keep */ } else {
        var note = r.status === 'cancelled' ? ('Заявка отменена' + (r.cancel_reason ? ': ' + r.cancel_reason : '')) : (r.stale || r.status === 'expired' ? 'Заявка истекла' : '');
        clearActive(note);
        if (note && tabOpen()) { chime(); speak(note); }
        return;
      }
    }
    state.req = Object.assign(state.req || {}, r);
    if (r.status === 'open') {
      setTickFrom(r);
      if (waitLeft() > 0) state.waitExpired = false;
    }
    if (r.tonnage_kg) state.tons = r.tonnage_kg;
    if (r.cargo != null && r.cargo !== undefined) state.cargo = r.cargo;
    if (r.price_tenge !== undefined) state.price = r.price_tenge;
    persistActive();
    if (r.status === 'open' && r.cancelled_by === 'driver') {
      state.match = null;
      state.req.wasWork = true;
      persistActive();
      renderBanner();
      var alreadyReopen = state.screen === 'c-reopen';
      if (tabOpen() && !alreadyReopen) {
        chime();
        speak('Водитель отменил. ' + (r.cancel_reason ? r.cancel_reason + '. ' : '') + 'Отправьте водителям снова или закройте заявку.');
      }
      if (state.role === 'client') {
        if (opts.open || alreadyReopen || ['c-match','c-wait','c-offer','c-list','c-reopen','role'].indexOf(state.screen) >= 0) {
          go('c-reopen', alreadyReopen ? false : (opts.speak === false ? false : undefined));
        }
      }
      return;
    }
    if (r.status === 'taken' || r.status === 'delivered' || r.status === 'done') {
      var prev = state.reqStatus;
      showMatch(r, prev === r.status && !opts.fromVisible && !opts.open);
      if (prev !== r.status && tabOpen() && r.status === 'delivered' && prev) {
        chime(); speak('Водитель отметил доставку — подтвердите');
      } else if (r.status === 'delivered') maybeRemindConfirm(r);
      if (prev !== r.status && tabOpen() && r.status === 'done' && prev && prev !== 'done') {
        chime(); speak(isAutoDone(r) ? 'Заявка закрыта автоматически: вы не подтвердили доставку за 60 минут' : 'Заявка выполнена');
      }
      state.reqStatus = r.status;
      return;
    }
    var offers = r.offers || [];
    var prevOffers = state.offers || [];
    var was = prevOffers.map(offerKey).join(',');
    var unseen = offers.filter(function (o) { return !state.seenOffers[offerKey(o)]; });
    var nowKeys = offers.map(offerKey).join(',');
    var say = '';
    if (unseen.length && (opts.fromVisible || tabOpen())) {
      var o0 = unseen[unseen.length - 1];
      var prevSame = o0.driver_ref && prevOffers.filter(function (p) { return p.driver_ref === o0.driver_ref && p.id !== o0.id; })[0];
      say = (prevSame ? 'Водитель изменил цену: ' : 'Новое предложение: водитель предлагает ') + priceSay(o0.price_tenge) +
        (unseen.length > 1 ? '. Всего новых предложений: ' + unseen.length : '');
    } else if (prevOffers.length > offers.length && tabOpen() && state.req && state.req.status === 'open') {
      var gone = prevOffers.filter(function (p) {
        return !offers.some(function (o) { return o.id === p.id || (p.driver_ref && o.driver_ref === p.driver_ref); });
      });
      if (gone.length) say = 'Водитель отозвал предложение ' + priceSay(gone[0].price_tenge);
    }
    rememberOffers(offers.map(offerKey));
    state.offers = offers;
    renderBanner();
    var onReqScreen = ['c-wait', 'c-offer', 'c-list', 'c-match'].indexOf(state.screen) >= 0;
    var quiet = say ? false : undefined;
    if (state.role === 'client' || onReqScreen) {
      if (opts.open) {
        if (offers.length && !state.waitExpired) go('c-offer', say || opts.speak === false ? false : undefined);
        else if (state.waitExpired) openList();
        else go('c-wait', say || opts.speak === false ? false : undefined);
      } else if (offers.length && state.screen === 'c-wait') {
        go('c-offer', quiet);
      } else if (!offers.length && state.screen === 'c-offer') {
        if (state.waitExpired) go('c-list', false); else go('c-wait', false);
      } else if ((state.screen === 'c-offer' || state.screen === 'c-list') && nowKeys !== was) {
        render();
      }
    }
    if (say) announce(say);
  }
  function clearActive(notice) {
    var cancelledId = state.req && state.req.id;
    state.req = null; state.offers = []; state.match = null; state.waitExpired = false; state.reqStatus = '';
    wipeJobLocal();
    if (state.taken && cancelledId && state.taken.id === cancelledId) {
      var resumeFeed = state.role === 'driver' && (state.screen === 'd-taken' || state.screen === 'd-feed' || state.screen === 'd-offer');
      clearTaken();
      if (resumeFeed) { go('d-feed', false); loadFeed(); }
    }
    renderBanner();
    if (notice && state.role === 'client' && ['c-wait','c-offer','c-list','c-match','c-reopen'].indexOf(state.screen) >= 0) {
      state.notice = notice;
      go('c-tons', false);
    } else if (['c-wait','c-offer','c-list','c-match','c-reopen'].indexOf(state.screen) >= 0 && state.role === 'client') {
      go('c-tons', false);
    }
  }
  function previewClientRequest(speakIt) {
    var r = state.req;
    if (!r || !r.id) return;
    setTickFrom(r);
    if (!state.tick) state.tick = Date.now();
    state.left = waitLeft();
    if (state.left <= 0) state.waitExpired = true;
    var st = r.status;
    if (st === 'taken' || st === 'delivered' || st === 'done') {
      if (state.screen !== 'c-match') go('c-match', speakIt);
      return;
    }
    if (st === 'open' && (r.cancelled_by === 'driver' || r.wasWork) && state.screen !== 'c-reopen') {
      go('c-reopen', speakIt);
      return;
    }
    if (st !== 'open') return;
    if (state.waitExpired) openList();
    else if (state.offers && state.offers.length) go('c-offer', speakIt);
    else go('c-wait', speakIt);
  }
  function openActiveRequest(speakIt) {
    if (!state.req || !state.req.id) {
      var saved = ls('vg-active-req');
      if (!saved || !saved.id) { go('c-tons', speakIt); return; }
      state.req = { id: saved.id, created_at: saved.created || null, status: 'open' };
      state.tick = createdTick(state.req) || saved.tick || Date.now();
      state.tons = saved.tons || 0;
      state.cargo = saved.cargo || '';
      state.price = saved.price;
      state.waitExpired = !!saved.waitExpired || waitLeft() <= 0;
    }
    markRole('client');
    startReqPoll();
    previewClientRequest(false);
    rpc('vg_request_get', { p_dev: devToken(), p_id: state.req.id }).then(function (r) {
      if (needsRate(r)) { armRateOffer(r); go('c-match', speakIt); return; }
      if (isUndeliveredClosed(r) || !isLiveRequest(r)) { wipeJobLocal(); state.req = null; go('c-tons', speakIt); return; }
      applyRequest(r, { open: true, speak: speakIt !== false });
    }).catch(function () { wipeJobLocal(); state.req = null; go('c-tons', speakIt); });
  }
  function openRateOffer(speakIt) {
    markRole('client');
    if (!state.req || !state.req.id) { go('c-tons', speakIt); return; }
    if (state.match || (state.req && state.req.driver)) {
      go('c-match', speakIt);
      return;
    }
    rpc('vg_request_get', { p_dev: devToken(), p_id: state.req.id }).then(function (r) {
      if (!needsRate(r)) { dismissRate(state.req && state.req.id); wipeJobLocal(); state.req = null; go('c-tons', speakIt); return; }
      armRateOffer(r);
      go('c-match', speakIt);
    }).catch(function () { wipeJobLocal(); state.req = null; go('c-tons', speakIt); });
  }
  function restoreActive() {
    return rpc('vg_client_active', { p_dev: devToken() }).then(function (r) {
      var saved = ls('vg-active-req');
      var live = activeFrom(r);
      var rate = rateFrom(r);
      if (isLiveRequest(live)) {
        state.req = live;
        setTickFrom(live);
        if (!state.tick && saved && saved.id === live.id && saved.tick) state.tick = saved.tick;
        if (!state.tick) state.tick = Date.now();
        state.waitExpired = waitLeft() <= 0 || !!(saved && saved.id === live.id && saved.waitExpired);
        if (saved && saved.id === live.id) {
          state.tons = saved.tons || live.tonnage_kg || 0;
          state.cargo = saved.cargo || live.cargo || '';
          if (saved.price !== undefined) state.price = saved.price;
          if (saved.wasWork) state.req.wasWork = true;
        } else {
          state.tons = live.tonnage_kg || 0;
          state.cargo = live.cargo || '';
          state.price = live.price_tenge;
        }
        persistActive();
        applyRequest(live, { fromVisible: tabOpen(), open: false });
      } else if (needsRate(rate)) {
        armRateOffer(rate);
      } else {
        wipeJobLocal();
        state.req = null;
      }
    }).catch(function () { wipeJobLocal(); state.req = null; });
  }
  var CANCEL_REASONS = ['Сломалась машина', 'Не договорились', 'Клиент не отвечает', 'Другое'];
  function cancelJobId() {
    if (state.role === 'driver' && state.taken && state.taken.id) return state.taken.id;
    if (state.req && state.req.id) return state.req.id;
    return null;
  }
  function cancelRequest() {
    unlockAudio();
    var id = cancelJobId();
    if (!id) return;
    var asDriver = !!(state.role === 'driver' && state.taken && state.taken.id === id &&
      (state.taken.status === 'taken' || state.taken.status === 'delivered'));
    var inWork = asDriver || !!(state.req && state.req.id === id &&
      (state.req.status === 'taken' || state.req.status === 'delivered'));
    if (!inWork) {
      if (!window.confirm || !confirm('Отменить заявку? Водители больше не увидят её.')) return;
      rpc('vg_cancel_job', { p_dev: devToken(), p_key: null, p_id: id, p_reason: '' }).then(function () {
        clearActive('Заявка отменена');
        speak('Заявка отменена');
      }).catch(function (e) { state.err = e.message; render(); });
      return;
    }
    var box = sheet('Отменить заявку',
      '<p class="lead">' + (asDriver ? 'Заявка снова станет открытой для других водителей.' : 'Заявка будет закрыта.') + '</p>' +
      '<div class="chips reason-chips">' + CANCEL_REASONS.map(function (label) {
        return '<button type="button" class="qchip" data-reason="' + esc(label) + '">' + esc(label) + '</button>';
      }).join('') + '</div>' +
      '<label class="fld" id="reason-other" hidden><span>Своя причина</span><input class="inp" id="cancreason" maxlength="200" placeholder="Кратко, почему отменяете"></label>' +
      '<button type="button" class="btn btn-warn btn-xl" id="cancok">Отменить</button>');
    var picked = '';
    box.querySelectorAll('[data-reason]').forEach(function (b) {
      b.addEventListener('click', function () {
        picked = b.getAttribute('data-reason') || '';
        box.querySelectorAll('[data-reason]').forEach(function (x) { x.classList.toggle('on', x === b); });
        var other = box.querySelector('#reason-other');
        if (other) other.hidden = picked !== 'Другое';
        if (picked !== 'Другое' && box.querySelector('#cancreason')) box.querySelector('#cancreason').value = '';
      });
    });
    box.querySelector('#cancok').addEventListener('click', function () {
      var reason = picked === 'Другое' ? ((box.querySelector('#cancreason') && box.querySelector('#cancreason').value) || '').trim() : picked;
      if (!reason || reason.length < 2) { toast(picked === 'Другое' || !picked ? 'Укажите причину' : 'Выберите причину'); return; }
      box.close();
      rpc('vg_cancel_job', {
        p_dev: asDriver ? null : devToken(),
        p_key: asDriver ? driverKey() : null,
        p_id: id,
        p_reason: reason
      }).then(function (res) {
        if (asDriver) {
          state.selfDropped = state.selfDropped || {};
          state.selfDropped[id] = 1;
          clearTaken();
          state.notice = 'Заявка снова открыта для других';
          speak('Заявка снова открыта для других водителей. Причина: ' + reason);
          go('d-feed'); loadFeed();
        } else {
          clearActive('Заявка отменена' + (reason ? ': ' + reason : ''));
          speak('Заявка отменена. ' + reason);
        }
      }).catch(function (e) { state.err = e.message; render(); });
    });
  }
  function rebroadcastRequest() {
    unlockAudio();
    if (!state.req || !state.req.id) return;
    rpc('vg_rebroadcast', { p_dev: devToken(), p_id: state.req.id }).then(function (r) {
      state.req = Object.assign(state.req || {}, r || {}, { status: 'open', cancelled_by: null, cancel_reason: null, wasWork: false });
      state.match = null;
      setTickFrom(r);
      if (!createdTick(r)) state.tick = Date.now();
      state.left = waitLeft();
      state.waitExpired = false;
      persistActive();
      go('c-wait');
      startWait();
      speak('Отправили водителям снова');
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function closeReopened() {
    unlockAudio();
    if (!state.req || !state.req.id) return;
    if (!window.confirm || !confirm('Закрыть заявку? Водители больше не увидят её.')) return;
    rpc('vg_cancel_job', { p_dev: devToken(), p_key: null, p_id: state.req.id, p_reason: '' }).then(function () {
      clearActive('Заявка закрыта');
      speak('Заявка закрыта');
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function withdrawOffer(requestId) {
    unlockAudio();
    var id = requestId || (state.pendingOffer && state.pendingOffer.id);
    if (!id) return;
    rpc('vg_withdraw_offer', { p_key: driverKey(), p_request_id: id }).then(function () {
      state.pendingOffer = null;
      state.notice = 'Предложение отозвано';
      if (state.screen === 'd-offer') go('d-feed', false);
      loadFeed();
      announce('Предложение отозвано');
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function markDelivered() {
    unlockAudio();
    if (!state.taken || !state.taken.id) return;
    rpc('vg_mark_delivered', { p_key: driverKey(), p_id: state.taken.id }).then(function (r) {
      state.taken = Object.assign(state.taken, r || {}, { status: 'delivered' });
      go('d-taken');
      speak(confirmWaitText(state.taken));
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function confirmDone() {
    unlockAudio();
    if (!state.req || !state.req.id) return;
    rpc('vg_confirm_done', { p_dev: devToken(), p_id: state.req.id }).then(function (r) {
      applyRequest(Object.assign(r || {}, { status: 'done', driver: (r && r.driver) || state.match }), { open: true });
      speak('Заявка выполнена');
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function rateDriver(stars) {
    unlockAudio();
    if (!state.req || !state.req.id) return;
    rpc('vg_rate_request', { p_dev: devToken(), p_id: state.req.id, p_stars: stars }).then(function (r) {
      dismissRate(state.req && state.req.id);
      clearActive('');
      toast('Спасибо за оценку');
      speak('Спасибо за оценку');
      go('c-tons', false);
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function b64urlToBytes(s) {
    s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var raw = atob(s), a = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) a[i] = raw.charCodeAt(i);
    return a;
  }
  function maybeAskPush(afterRequest) {
    if (!('Notification' in window) || !navigator.serviceWorker) return;
    if (Notification.permission === 'granted') { savePushSub(); return; }
    if (Notification.permission === 'denied') return;
    if (!afterRequest && ls('vg-push-asked')) return;
    var msg = afterRequest
      ? 'Включите уведомления, чтобы узнать ответ водителя'
      : 'Включите уведомления о новых заявках и ответе клиента';
    var box = sheet('Уведомления', '<p class="lead">' + esc(msg) + '</p><button type="button" class="btn btn-grad btn-xl" id="pushok">Включить</button>');
    ls('vg-push-asked', 1);
    box.querySelector('#pushok').addEventListener('click', function () {
      box.close();
      requestPush();
    });
  }
  function requestPush() {
    if (!('Notification' in window)) return;
    Notification.requestPermission().then(function (perm) {
      if (perm === 'granted') savePushSub();
    }).catch(function () {});
  }
  function savePushSub() {
    if (!navigator.serviceWorker || !CFG.VAPID_PUBLIC) return;
    navigator.serviceWorker.ready.then(function (reg) {
      if (!reg.pushManager) return;
      return reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: b64urlToBytes(CFG.VAPID_PUBLIC)
      }).then(function (sub) {
        var j = sub.toJSON();
        var keys = j.keys || {};
        return rpc('vg_push_upsert', {
          p_dev: devToken(),
          p_key: ls('vg-key') || null,
          p_endpoint: j.endpoint,
          p_p256dh: keys.p256dh,
          p_auth: keys.auth,
          p_city: getCity()
        });
      });
    }).catch(function () {});
  }

  function startWait() {
    startTick();
    startReqPoll();
    if (state.req && state.req.id) pollRequest();
  }
  function startReqPoll() {
    clearInterval(pollTimer);
    pollTimer = setInterval(function () {
      if (!tabOpen()) return;
      if (!state.req || !state.req.id) return;
      if (state.req.status === 'cancelled' || state.req.stale) return;
      if (state.req.status === 'done' && state.req.rating) return;
      if (state.req.status === 'cancelled') return;
      pollRequest();
    }, 4000);
  }
  function showMatch(r, silent) {
    clearInterval(tickTimer);
    state.match = r.driver || state.match;
    if (state.req) {
      state.req.status = r.status || state.req.status || 'taken';
      if (r.agreed_price != null) state.req.agreed_price = r.agreed_price;
      if (r.rating) state.req.rating = r.rating;
      if (r.delivered_at) state.req.delivered_at = r.delivered_at;
      state.req.wasWork = true;
    }
    if (needsRate(state.req)) ls('vg-rate-pending', { id: state.req.id });
    persistActive();
    renderBanner();
    if (state.role === 'client' || ['c-wait','c-offer','c-list','c-match'].indexOf(state.screen) >= 0 || optsOpen(r)) {
      go('c-match', silent ? false : undefined);
    }
    if (!silent) chime();
  }
  function optsOpen(r) { return false; }
  function pollRequest(fromVisible) {
    if (!state.req || !state.req.id) return;
    rpc('vg_request_get', { p_dev: devToken(), p_id: state.req.id }).then(function (r) {
      applyRequest(r, { fromVisible: !!fromVisible });
    }).catch(function () {});
  }
  function openList() {
    state.waitExpired = true;
    persistActive();
    rpc('vg_list_drivers', { p_city: getCity() || (state.req && state.req.city) || '', p_tonnage: state.tons || (state.req && state.req.tonnage_kg) || 0 }).then(function (a) {
      state.list = a || [];
      if (state.screen === 'c-match' || state.role !== 'client') { renderBanner(); return; }
      go('c-list');
    }).catch(function (e) {
      state.err = e.message; state.list = [];
      if (state.screen !== 'c-match' && state.role === 'client') go('c-list', false);
    });
  }
  function decideOffer(id, accept) {
    unlockAudio();
    if (!state.req) return;
    var picked = (state.offers || []).filter(function (o) { return o.id === id; })[0];
    var sum = picked ? priceSay(picked.price_tenge) : '';
    rpc('vg_offer_decide', { p_dev: devToken(), p_request_id: state.req.id, p_response_id: id, p_accept: !!accept }).then(function (r) {
      if (accept && r && r.status === 'taken' && r.driver) {
        showMatch(r, true);
        var okText = 'Вы согласились' + (sum ? ' на ' + sum : '') + '. Водитель едет.';
        announce(okText, okText + ' ' + currentPrompt());
        return;
      }
      state.offers = (state.offers || []).filter(function (o) { return o.id !== id; });
      if (state.offers.length) render();
      else if (state.waitExpired) openList();
      else go('c-wait', false);
      announce('Вы отказались' + (sum ? ' от цены ' + sum : '') + '. ' +
        (state.offers.length ? 'Есть ещё предложения.' : 'Водители могут предложить другую цену.'));
    }).catch(function (e) { state.err = e.message; render(); });
  }

  function driverNext() {
    if (state.screen === 'd-phone') {
      var inp = $('phone'); state.phone = normPhone(inp ? inp.value : '');
      if (!state.phone) { state.err = 'Укажите телефон'; render(); return; }
      go('d-photo'); return;
    }
    if (state.screen === 'd-photo') {
      var pl = $('plate'); if (pl) state.plate = pl.value.trim();
      if (!state.photo && !(state.me && state.me.photo_path)) { state.err = 'Нужно фото машины с номером'; render(); return; }
      go('d-tons');
    }
  }
  function saveDriver() {
    var cons = $('cons');
    if (!cons || !cons.checked) { state.err = 'Поставьте галочку согласия'; render(); return; }
    if (!getCity()) { openCitySheet(); state.err = 'Выберите город в шапке'; render(); return; }
    if (!state.tons) { go('d-tons'); return; }
    rpc('vg_register_driver', {
      p_key: driverKey(), p_phone: state.phone, p_plate: state.plate || '',
      p_tonnage: state.tons, p_city: getCity(), p_consent: CFG.CONSENT || 'vg_driver_v1'
    }).then(function (m) {
      state.me = m;
      if (!state.photo) { afterDriverSaved(state.me); return; }
      return fetch(CFG.PHOTO_FN, {
        method: 'POST',
        headers: { apikey: KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: driverKey(), image: state.photo })
      }).then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error(humanErr(j && j.error));
          return rpc('vg_me', { p_key: driverKey() }).then(function (me) {
            state.me = me || state.me;
            if (state.me && j.photo) state.me.photo_path = j.photo;
            afterDriverSaved(state.me);
          });
        });
      });
    }).catch(function (e) { state.err = e.message; render(); });
  }

  function afterDriverSaved(me) {
    state.me = me || state.me;
    if (state.me && state.me.mod_status && state.me.mod_status !== 'approved') {
      go('d-pending');
      speak(state.me.mod_status === 'rejected'
        ? ('Нужно исправить профиль. ' + (state.me.mod_reason || ''))
        : 'Готово. Профиль на проверке. Когда одобрим — появятся заявки.');
      return;
    }
    go('d-feed'); loadFeed();
    speak('Готово. Ждём заявки в вашем городе.');
  }
  function afterProfileSaved(m) {
    state.me = m || state.me;
    var pending = state.me && (state.me.pending_review || (state.me.mod_status && state.me.mod_status !== 'approved'));
    state.notice = pending ? 'Изменения отправлены на проверку' : 'Профиль сохранён';
    toast(state.notice);
    go('d-profile', false);
    speak(state.notice);
  }

  /* ---------- оповещения о новых заявках: голос, карточка, вибрация, Telegram ---------- */
  var feedSeen = ls('vg-feed-seen');
  var feedSeenFresh = !feedSeen || typeof feedSeen !== 'object';
  if (feedSeenFresh) feedSeen = {};
  function markFeedSeen(list) {
    var now = Date.now(), cut = now - 26 * 3600 * 1000;
    (list || []).forEach(function (r) { if (r && r.id && !feedSeen[r.id]) feedSeen[r.id] = now; });
    Object.keys(feedSeen).forEach(function (k) { if (feedSeen[k] < cut) delete feedSeen[k]; });
    feedSeenFresh = false;
    ls('vg-feed-seen', feedSeen);
  }
  var baseTitle = document.title, titleTimer = 0;
  function flashTitle(n) {
    clearInterval(titleTimer);
    var on = false;
    titleTimer = setInterval(function () {
      on = !on; document.title = on ? ('🔔 ' + (n > 1 ? n + ' новых заявки' : 'Новая заявка')) : baseTitle;
    }, 1000);
    setTimeout(resetTitle, 20000);
  }
  function resetTitle() { clearInterval(titleTimer); titleTimer = 0; document.title = baseTitle; }
  function reqLine(r) {
    var bits = [tonLabel(r.tonnage_kg)];
    if (r.cargo) bits.push(r.cargo);
    var rt = state.routes[r.id];
    if (rt && rt.km != null && window.VGRoute) bits.push(VGRoute.fmtKm(rt.km));
    return bits.filter(Boolean).join(' · ');
  }
  function closeReqAlert() {
    var el = $('vg-alert'); if (el) el.remove();
    resetTitle();
  }
  function showReqAlert(r, n, sayText, needTap) {
    /* Открыто окно (своя цена, поддержка, профиль) — всплывашка закрыла бы его кнопки.
       Голос и вибрация уже прозвучали; карточку покажем, как только окно закроют (не дольше 30 с). */
    clearInterval(showReqAlert.w);
    if (document.querySelector('.sheet')) {
      var t0 = Date.now();
      showReqAlert.w = setInterval(function () {
        if (Date.now() - t0 > 30000) { clearInterval(showReqAlert.w); return; }
        if (document.querySelector('.sheet')) return;
        clearInterval(showReqAlert.w);
        if (state.role === 'driver' && !isActiveWork(state.taken)) showReqAlert(r, n, sayText, needTap);
      }, 700);
      return;
    }
    closeReqAlert();
    var el = document.createElement('div');
    el.id = 'vg-alert'; el.className = 'vg-alert'; el.setAttribute('role', 'alertdialog'); el.setAttribute('aria-live', 'assertive');
    el.setAttribute('data-req', r.id);
    var rt = state.routes[r.id];
    var route = rt && rt.from && rt.to && (rt.from.addr || rt.to.addr) ? (rt.from.addr || 'точка А') + ' → ' + (rt.to.addr || 'точка Б') : '';
    el.innerHTML = '<div class="vg-alert-h"><b>🔔 Новая заявка</b>' + (n > 1 ? '<span class="vg-alert-n">+' + (n - 1) + ' ещё</span>' : '') +
      '<button type="button" class="vg-alert-x" data-al-x aria-label="Закрыть">✕</button></div>' +
      '<p class="vg-alert-t">' + esc(reqLine(r)) + '</p>' +
      (route ? '<p class="vg-alert-r">📍 ' + esc(route) + '</p>' : '') +
      '<p class="vg-alert-p">' + esc(priceFmt(r.price_tenge)) + '</p>' + (window.VGCalc ? VGCalc.line(r.id) : '') +
      (needTap ? '<button type="button" class="btn btn-card vg-alert-say" data-al-say>🔊 Озвучить</button>' : '') +
      '<div class="row-btns">' +
      (isUnpaid() ? '<button type="button" class="btn btn-grad" data-pay-need>Оплатите сервис, чтобы взять заявку</button>' : '') +
      (isUnpaid() ? '' : (r.price_tenge != null ? '<button type="button" class="btn btn-grad" data-al-take>✅ Беру за ' + esc(priceFmt(r.price_tenge)).replace(/ /g, '\u00a0') + '</button>' : '<button type="button" class="btn btn-grad" data-al-view>Посмотреть</button>')) +
      (isUnpaid() ? '' : '<button type="button" class="btn btn-card" data-al-counter>💬 Своя цена</button>') + '</div>';
    document.body.appendChild(el);
    el.querySelector('[data-al-x]').addEventListener('click', closeReqAlert);
    var sayB = el.querySelector('[data-al-say]');
    if (sayB) sayB.addEventListener('click', function () { unlocked = true; primeSpeech(); speak(sayText, true); sayB.remove(); });
    var tk = el.querySelector('[data-al-take]');
    if (tk) tk.addEventListener('click', function () { closeReqAlert(); takeReq(r.id, +r.price_tenge); });
    var vw = el.querySelector('[data-al-view]');
    if (vw) vw.addEventListener('click', function () { closeReqAlert(); state.focusReq = r.id; if (state.screen !== 'd-feed') go('d-feed', false); else focusFeedReq(); });
    var ctr = el.querySelector('[data-al-counter]'); if (ctr) ctr.addEventListener('click', function () { closeReqAlert(); openCounter(r.id); });
    clearTimeout(showReqAlert.t);
    showReqAlert.t = setTimeout(function () { if ($('vg-alert') === el) closeReqAlert(); }, 30000);
  }
  function alertNewRequests(list) {
    if (!list || !list.length) return;
    var r = list[0], n = list.length;
    var text = (n > 1 ? 'Новых заявок: ' + n + '. ' : '') + reqSay(r);
    var canSpeak = !muted && speechAllowed();
    try { if (navigator.vibrate) navigator.vibrate([250, 120, 250, 120, 450]); } catch (e) {}
    chime();
    showReqAlert(r, n, text, !muted && !canSpeak);
    flashTitle(n);
    if (canSpeak) setTimeout(function () { speak(text); }, 650);
    window.__vgAlerts = (window.__vgAlerts || 0) + 1;
  }
  function localNotify(list) {
    if (!list || !list.length || !('Notification' in window) || Notification.permission !== 'granted' || !navigator.serviceWorker) return;
    var r = list[0];
    navigator.serviceWorker.ready.then(function (reg) {
      return reg.showNotification('ВЕЗУ — груз', {
        body: 'Новая заявка: ' + reqLine(r) + ', ' + priceFmt(r.price_tenge),
        icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'vg-req-' + r.id, renotify: true,
        vibrate: [250, 120, 250], data: { url: SITE + '?req=' + r.id + '&role=driver', kind: 'new_request' }
      });
    }).catch(function () {});
  }
  function focusFeedReq() {
    var id = state.focusReq; if (!id) return;
    var card = document.getElementById('rq-' + id);
    if (!card) { if (state.feedGot) state.focusReq = ''; return; }
    state.focusReq = '';
    card.classList.add('card-hl');
    try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { card.scrollIntoView(); }
    setTimeout(function () { var c = document.getElementById('rq-' + id); if (c) c.classList.remove('card-hl'); }, 6000);
  }

  /* Telegram: водитель сам открывает бота по одноразовой ссылке — дальше заявки приходят туда. */
  function refreshTg(announce, tries) {
    if (state.role !== 'driver') return;
    rpc('vg_tg_status', { p_key: driverKey() }).then(function (t) {
      if (announce && t && !t.notify && (tries || 0) < 4) { setTimeout(function () { refreshTg(true, (tries || 0) + 1); }, 2500); }
      var was = state.tg && state.tg.notify;
      state.tg = t || { linked: false, notify: false };
      if (announce && state.tg.notify && !was) {
        state.tgWaiting = false;
        toast('Telegram подключён: заявки придут туда');
        speak('Готово. Заявки будут приходить в Телеграм.');
      }
      if (state.tg.notify) state.tgWaiting = false;
      if (state.screen === 'd-feed' || state.screen === 'd-profile') render();
    }).catch(function () {});
  }
  function tgLinkFresh() {
    if (!state.tgLink) { var saved = ls('vg-tg-link'); if (saved && saved.url && saved.k === driverKey().slice(0, 6)) state.tgLink = saved; }
    return state.tgLink && Date.now() - state.tgLink.at < 25 * 60 * 1000;
  }
  function keepTgLink(url) {
    state.tgLink = url ? { url: url, at: Date.now(), k: driverKey().slice(0, 6) } : null;
    ls('vg-tg-link', state.tgLink);
  }
  function prefetchTgLink() {
    if (tgLinkFresh() || state.tgLinkBusy || state.role !== 'driver') return;
    state.tgLinkBusy = true;
    rpc('vg_tg_link_start', { p_key: driverKey(), p_dev: devToken() }).then(function (j) {
      state.tgLinkBusy = false;
      if (j && j.url) {
        keepTgLink(j.url);
        document.querySelectorAll('[data-tg-link]').forEach(function (a) { a.setAttribute('href', j.url); });
      }
    }).catch(function () { state.tgLinkBusy = false; });
  }
  function pushOn() { return 'Notification' in window && Notification.permission === 'granted'; }
  function pushPossible() { return 'Notification' in window && !!navigator.serviceWorker && Notification.permission !== 'denied'; }
  function tgButton() {
    return '<a class="btn btn-tg btn-xl" data-tg-link target="_blank" rel="noopener" href="' + esc(tgLinkFresh() ? state.tgLink.url : 'https://t.me/vezu_orders_bot') + '">✈️ Получать заявки в Telegram</a>';
  }
  function alertsStrip() {
    if (!state.me || !state.me.photo_path) return '';
    var tgOk = state.tg && state.tg.notify;
    if (tgOk && (pushOn() || !pushPossible())) return '';
    var hid = ls('vg-alerts-hide');
    if (hid && Date.now() - hid < 3 * 24 * 3600 * 1000) return '';
    var h = '<div class="alerts-strip" id="alerts-strip"><p>Чтобы заявки приходили, когда приложение свёрнуто или закрыто:</p>';
    if (!tgOk) h += tgButton();
    if (!pushOn() && pushPossible()) h += '<button type="button" class="btn btn-card" data-push-on>🔔 Уведомления на телефоне</button>';
    h += '<button type="button" class="btn-link" data-alerts-hide>Не сейчас</button></div>';
    return h;
  }
  function alertsProfile() {
    var t = state.tg || {};
    var h = '<div class="alerts-prof" id="alerts-prof"><p class="fld-lab">Заявки, когда приложение закрыто</p>';
    if (t.notify) {
      h += '<p class="status">✅ Заявки приходят в Telegram</p><button type="button" class="btn btn-glass" data-tg-off>Отключить Telegram</button>';
    } else if (t.linked) {
      h += '<p class="status">Telegram подключён, заявки выключены</p><button type="button" class="btn btn-tg" data-tg-on>✈️ Включить заявки в Telegram</button>';
    } else {
      h += tgButton();
    }
    if (pushOn()) h += '<p class="status">🔔 Уведомления на телефоне включены</p>';
    else if (pushPossible()) h += '<button type="button" class="btn btn-card" data-push-on>🔔 Уведомления на телефоне</button>';
    return h + '</div>';
  }

  /* Клиент: ответы водителей в Telegram и уведомления на телефон (без кабинета — привязка к этому устройству). */
  function refreshTgc(announce, tries) {
    if (state.tgcBusy) return;
    state.tgcBusy = true;
    rpc('vg_tgc_status', { p_dev: devToken() }).then(function (t) {
      state.tgcBusy = false;
      state.tgcAt = Date.now();
      if (announce && t && !t.notify && (tries || 0) < 4) { setTimeout(function () { refreshTgc(true, (tries || 0) + 1); }, 2500); }
      var was = state.tgc && state.tgc.notify;
      state.tgc = t || { linked: false, notify: false };
      if (state.tgc.notify) {
        if (state.tgcWaiting && !was) toast('Telegram подключён: ответы водителей придут туда');
        state.tgcWaiting = false;
      }
      if (!!was !== !!state.tgc.notify && (state.screen === 'c-wait' || state.screen === 'c-confirm')) render();
    }).catch(function () { state.tgcBusy = false; });
  }
  function tgcLinkFresh() {
    if (!state.tgcLink) { var saved = ls('vg-tgc-link'); if (saved && saved.url) state.tgcLink = saved; }
    return state.tgcLink && Date.now() - state.tgcLink.at < 25 * 60 * 1000;
  }
  function keepTgcLink(url) {
    state.tgcLink = url ? { url: url, at: Date.now() } : null;
    ls('vg-tgc-link', state.tgcLink);
  }
  function prefetchTgcLink() {
    if (tgcLinkFresh() || state.tgcLinkBusy) return;
    state.tgcLinkBusy = true;
    rpc('vg_tgc_link_start', { p_dev: devToken() }).then(function (j) {
      state.tgcLinkBusy = false;
      if (j && j.url) {
        keepTgcLink(j.url);
        document.querySelectorAll('[data-tgc-link]').forEach(function (a) { a.setAttribute('href', j.url); });
      }
    }).catch(function () { state.tgcLinkBusy = false; });
  }
  function clientAlertsBlock() {
    if (!state.tgcAt || Date.now() - state.tgcAt > 60000) setTimeout(function () { refreshTgc(false); }, 0);
    var t = state.tgc || {};
    var h = '<div class="alerts-strip" id="client-alerts">';
    if (t.notify) {
      h += '<p class="status" id="tgc-on">✅ Ответы водителей придут в Telegram</p>';
    } else {
      h += '<p>Узнайте об ответе водителя, даже если телефон заблокирован или приложение закрыто:</p>' +
        '<a class="btn btn-tg btn-xl" data-tgc-link target="_blank" rel="noopener" href="' +
        esc(tgcLinkFresh() ? state.tgcLink.url : 'https://t.me/vezu_orders_bot') + '">✈️ Получать ответы в Telegram</a>';
    }
    if (!pushOn() && pushPossible()) h += '<button type="button" class="btn btn-card" data-push-on>🔔 Уведомления на телефоне</button>';
    return h + '</div>';
  }
  function bindClientAlerts() {
    var links = document.querySelectorAll('[data-tgc-link]');
    if (links.length) prefetchTgcLink();
    links.forEach(function (a) {
      a.addEventListener('click', function (ev) {
        state.tgcWaiting = true;
        if (!tgcLinkFresh()) {
          ev.preventDefault();
          rpc('vg_tgc_link_start', { p_dev: devToken() }).then(function (j) {
            if (j && j.url) { keepTgcLink(null); location.href = j.url; }
          }).catch(function (e) { toast(humanErr(e.message)); });
          return;
        }
        keepTgcLink(null); /* ссылка одноразовая */
      });
    });
  }
  function bindAlerts() {
    bindClientAlerts();
    var links = document.querySelectorAll('[data-tg-link]');
    if (links.length) prefetchTgLink();
    links.forEach(function (a) {
      a.addEventListener('click', function (ev) {
        unlockAudio();
        state.tgWaiting = true;
        if (!tgLinkFresh()) {
          ev.preventDefault();
          rpc('vg_tg_link_start', { p_key: driverKey(), p_dev: devToken() }).then(function (j) {
            if (j && j.url) { keepTgLink(null); location.href = j.url; }
          }).catch(function (e) { toast(humanErr(e.message)); });
          return;
        }
        keepTgLink(null); /* ссылка одноразовая: следующую возьмём новую, если понадобится */
      });
    });
    document.querySelectorAll('[data-tg-off],[data-tg-on]').forEach(function (b) {
      b.addEventListener('click', function () {
        var on = b.hasAttribute('data-tg-on');
        rpc('vg_tg_set', { p_key: driverKey(), p_on: on }).then(function (t) {
          state.tg = t; toast(on ? 'Заявки в Telegram включены' : 'Заявки в Telegram отключены'); render();
        }).catch(function (e) { toast(humanErr(e.message)); });
      });
    });
    document.querySelectorAll('[data-push-on]').forEach(function (b) {
      b.addEventListener('click', function () {
        unlockAudio();
        if (!('Notification' in window)) return;
        Notification.requestPermission().then(function (perm) {
          if (perm === 'granted') { savePushSub(); toast('Уведомления включены'); }
          else toast('Уведомления запрещены в настройках браузера');
          render();
        }).catch(function () {});
      });
    });
    var hide = document.querySelector('[data-alerts-hide]');
    if (hide) hide.addEventListener('click', function () { ls('vg-alerts-hide', Date.now()); render(); });
  }

  function loadFeed() {
    rpc('vg_driver_feed', { p_key: driverKey(), p_dev: devToken() }).then(function (res) {
      if (res && res.mod_status && res.mod_status !== 'approved') {
        if (state.me) { state.me.mod_status = res.mod_status; state.me.mod_reason = res.mod_reason; }
        if (state.screen === 'd-feed' || state.screen === 'd-offer') go('d-pending', false);
        return;
      }
      if (state.screen === 'd-pending' && res && res.mod_status === 'approved') {
        if (state.me) state.me.mod_status = 'approved';
        go('d-feed'); speak('Профиль одобрен. Можно брать заявки.');
      }
      var a = (res && res.feed) || (Array.isArray(res) ? res : []) || [];
      var dec = (res && res.decisions) || [];
      var already = state.feedGot;
      var liveIds = {};
      a.forEach(function (r) { if (r && r.id) liveIds[r.id] = r; });
      var goneReq = '';
      dec.forEach(function (d) {
        var k = d.id + ':' + d.status + '@' + (d.updated_at || '');
        if (state.seenDecisions[k]) return;
        state.seenDecisions[k] = 1;
        if (!already) return;
        if (d.status === 'accepted') {
          if (state.taken && state.taken.id === d.request_id) return;
          state.taken = {
            id: d.request_id, client_phone: d.client_phone, tonnage_kg: d.tonnage_kg,
            city: d.city, cargo: d.cargo, agreed_price: d.price_tenge, status: 'taken'
          };
          state.takenKind = 'agree';
          var agreeText = 'Клиент согласился на ' + priceSay(d.price_tenge) + '.';
          if (state.screen === 'd-feed' || state.screen === 'd-offer') { go('d-taken', false); announce(agreeText, agreeText + ' ' + currentPrompt()); }
          else announce(agreeText);
        } else if (d.status === 'declined' && state.selfDropped && state.selfDropped[d.request_id]) {
          return;
        } else if (d.status === 'declined' && !liveIds[d.request_id] && (d.req_status === 'cancelled' || d.req_status === 'expired' || d.req_status === 'done')) {
          /* заявку закрыли/отменили — это не «отказ от цены», а «заявка закрыта» */
          if (state.pendingOffer && state.pendingOffer.id === d.request_id) state.pendingOffer = null;
          goneReq = d.request_id;
        } else if (d.status === 'declined') {
          var noText = 'Клиент отказался от вашей цены ' + priceSay(d.price_tenge) + '. Можно предложить другую.';
          state.notice = noText;
          if (state.pendingOffer && (state.pendingOffer.response_id === d.id || (!state.pendingOffer.response_id && state.pendingOffer.id === d.request_id))) state.pendingOffer = null;
          if (state.screen === 'd-offer' && !state.pendingOffer) go('d-feed', false);
          else if (state.screen === 'd-feed') render();
          announce(noText);
        }
      });
      var work = res && res.work;
      /* Новые = ещё не показанные на ЭТОМ устройстве (хранится в localStorage), поэтому заявка,
         пришедшая пока страница была свёрнута, заморожена или перезагружена, тоже озвучивается.
         Пока есть незакрытая работа, заявки в ленте не помечаем просмотренными — озвучим, когда лента откроется. */
      function unseenFeed(list) {
        return (list || []).filter(function (r) {
          if (!r || !r.id || feedSeen[r.id]) return false;
          if (r.my_offer) return false;
          if (feedSeenFresh) return false;
          if (r.created_at && Date.now() - Date.parse(r.created_at) > 3 * 3600 * 1000) return false;
          return true;
        });
      }
      /* Пока у водителя незакрытая работа — не оповещаем и не помечаем просмотренными:
         после закрытия работы эти заявки придут как новые. */
      var newOnes = isActiveWork(work) ? [] : unseenFeed(a);
      if (!isActiveWork(work)) markFeedSeen(a);
      /* t139u: заявка, по которой водитель торговался, закрыта на сервере (отменена, взята другим, устарела) —
         сразу убираем экран ожидания и карточку, без перезагрузки. */
      if (already) (state.feed || []).forEach(function (r) {
        if (r && r.id && (r.my_offer || (state.offeredIds && state.offeredIds[r.id])) && !liveIds[r.id] && !(isActiveWork(work) && work.id === r.id)) goneReq = r.id;
      });
      if (state.pendingOffer && state.pendingOffer.id && !(isActiveWork(work) && work.id === state.pendingOffer.id)) {
        var po = liveIds[state.pendingOffer.id];
        if (!po || !po.my_offer || po.my_offer.status !== 'pending') {
          if (!po) goneReq = state.pendingOffer.id;
          state.pendingOffer = null;
          if (state.screen === 'd-offer') go('d-feed', false);
        }
      }
      if (already && state.counterFor && state.counterFor.box && document.body.contains(state.counterFor.box.el) &&
          !liveIds[state.counterFor.id] && !(isActiveWork(work) && work.id === state.counterFor.id)) {
        try { state.counterFor.box.close(); } catch (e) {}
        goneReq = goneReq || state.counterFor.id;
        state.counterFor = null;
      }
      if (goneReq) {
        state.notice = 'Заявка закрыта';
        if (state.screen === 'd-offer') go('d-feed', false);
        if (state.screen === 'd-feed' || state.screen === 'd-profile') announce('Заявка закрыта');
        else toast('Заявка закрыта');
      }
      state.feed = a; state.feedGot = true;
      var prev = state.taken;
      var prevSt = prev && prev.status;
      var prevActive = isActiveWork(prev);
      var freedToFeed = false;
      if (isActiveWork(work)) {
        state.taken = Object.assign(state.taken || {}, work);
        renderBanner();
        if (state.screen === 'd-feed' || state.screen === 'd-offer') go('d-taken', already && prevSt === work.status ? false : undefined);
        else if (state.screen === 'd-taken') render();
      } else if (work && isUndeliveredClosed(work) && prev && prev.id === work.id) {
        state.taken = Object.assign(state.taken || {}, work);
        if (already && prevSt && prevSt !== 'expired') {
          chime();
          speak('Заявка закрыта: вы не отметили доставку за 12 часов.');
          toast('Заявка закрыта: вы не отметили доставку за 12 часов.');
        }
        clearTaken();
        if (state.screen === 'd-taken' || state.screen === 'd-offer' || prevActive) { go('d-feed', false); freedToFeed = true; }
        else render();
      } else if (work && work.status === 'done' && prev && prev.id === work.id && (state.screen === 'd-taken' || prevSt === 'delivered' || prevSt === 'done')) {
        state.taken = Object.assign(state.taken || {}, work);
        renderBanner();
        if (already && prevSt && prevSt !== 'done') {
          chime();
          speak(isAutoDone(work) ? 'Заявка закрыта автоматически: заказчик не подтвердил за 60 минут' : 'Клиент подтвердил: заявка выполнена');
        }
        if (isAutoDone(work) && already && prevSt !== 'done') {
          clearTaken();
          go('d-feed', false);
          freedToFeed = true;
        } else if (state.screen === 'd-taken') render();
      } else if (prevActive) {
        var closed = res && res.closed;
        var why = (closed && closed.reason) ? (': ' + closed.reason) : '';
        state.notice = 'Клиент отменил заявку' + why;
        clearTaken();
        if (state.screen === 'd-taken' || state.screen === 'd-offer') { go('d-feed', false); chime(); speak('Клиент отменил заявку' + why); freedToFeed = true; }
        else { render(); if (already) { chime(); speak('Клиент отменил заявку' + why); } }
      } else if (state.taken && state.taken.status !== 'done') {
        var wasTakenScreen = state.screen === 'd-taken';
        clearTaken();
        if (wasTakenScreen) { go('d-feed', false); freedToFeed = true; }
      }
      /* (06.12) Здесь раньше newOnes пересчитывался ПОСЛЕ markFeedSeen — список всегда был пуст,
         и водитель не получал всплывашку/голос о новой заявке. Считаем один раз выше. */
      var notify = newOnes.length && (freedToFeed || ['d-feed', 'd-offer', 'd-profile'].indexOf(state.screen) >= 0);
      if (state.screen === 'd-feed') render();
      if (notify) {
        if (tabOpen()) alertNewRequests(newOnes);
        else { state.pendingAlert = newOnes; localNotify(newOnes); }
      }
    }).catch(function () {});
  }
  function takeReq(id, price) {
    unlockAudio();
    var args = { p_key: driverKey(), p_id: id, p_price: price == null ? null : +price };
    rpc('vg_take', args).then(function (r) {
      if (r && (r.status === 'taken' || r.offer_status === 'accepted')) {
        state.taken = Object.assign({}, r, { status: r.status || 'taken' }); state.takenKind = 'accept';
        if (r.response_id) state.seenDecisions[r.response_id + ':accepted@'] = 1;
        go('d-taken', false);
        var takeText = 'Заявка ваша за ' + priceSay(r.agreed_price) + '.';
        announce(takeText, takeText + ' ' + currentPrompt());
        return;
      }
      state.offeredIds = state.offeredIds || {}; if (r && r.id) state.offeredIds[r.id] = 1;
      var again = state.pendingOffer && state.pendingOffer.id === r.id;
      state.pendingOffer = r;
      state.notice = '';
      go('d-offer', false);
      announce((again ? 'Новая цена ' : 'Цена ') + priceSay(r.price_tenge) + ' отправлена клиенту. Ждём ответа.');
    }).catch(function (e) {
      if (/unpaid|Оплатите сервис/.test(e.message || '')) { refreshPaid(); toast('Оплатите сервис, чтобы взять заявку'); openPaySheet(); return; }
      state.err = e.message; loadFeed(); render();
    });
  }
  function openCounter(id) {
    unlockAudio();
    if (isUnpaid()) { toast('Оплатите сервис, чтобы взять заявку'); openPaySheet(); refreshPaid(); return; }
    var box = sheet('Своя цена',
      '<label class="fld"><span>Ваша цена, ₸</span><input class="inp" id="ctrp" inputmode="numeric" pattern="[0-9]*" placeholder="12 000"></label>' +
      '<div class="chips">' + PRICE_CHIPS.concat([12000]).filter(function (n, i, a) { return a.indexOf(n) === i; }).map(function (n) {
        return '<button type="button" class="qchip" data-cchip="' + n + '">' + priceFmt(n) + '</button>';
      }).join('') + '</div>' +
      '<button type="button" class="btn btn-grad btn-xl" id="ctrok">Предложить</button>');
    state.counterFor = { id: id, box: box };
    box.querySelectorAll('[data-cchip]').forEach(function (b) {
      b.addEventListener('click', function () { box.querySelector('#ctrp').value = b.getAttribute('data-cchip'); });
    });
    box.querySelector('#ctrok').addEventListener('click', function () {
      var n = parseInt((box.querySelector('#ctrp').value || '').replace(/\s/g, ''), 10);
      if (!n || n < 500) { toast('Укажите цену от 500 ₸'); return; }
      box.close(); takeReq(id, n);
    });
  }

  function onVoice(text) {
    if (state.screen === 'c-route') {
      if (/пропуст|не надо|без маршрут|дальше|далее/.test(text.toLowerCase())) { routeNext(/пропуст|не надо|без маршрут/.test(text.toLowerCase())); return; }
      var rq = $('rt-to-q'); if (rq) { rq.value = text; rq.dispatchEvent(new Event('input')); }
      return;
    }
    var role = parseRole(text);
    if (state.screen === 'role' && role) { setRole(role, true); return; }
    if (/водител/.test(text.toLowerCase()) && state.role !== 'driver' && state.screen !== 'role') { setRole('driver', true); return; }
    if (/ищу|перевозк/.test(text.toLowerCase()) && state.role !== 'client' && state.screen !== 'role') { setRole('client', true); return; }
    var kg = parseTons(text);
    if (kg && (state.screen === 'c-tons' || state.screen === 'd-tons')) { pickTons(kg); return; }
    if (state.screen === 'c-cargo') {
      if (/пропуст|пропустить|неважно|без разницы/.test(text.toLowerCase())) { state.cargo = ''; go('c-route'); return; }
      var cg = parseCargo(text);
      if (cg && cg.id !== 'другое') { state.cargo = cg.say; go('c-route'); return; }
      state.cargo = String(text || '').trim().slice(0, 120);
      var inpC = $('cargo-txt'); if (inpC) inpC.value = state.cargo;
      go('c-route'); return;
    }
    if (state.screen === 'c-price' || (state.screen === 'd-feed' && document.getElementById('ctrp'))) {
      var pr = parsePrice(text);
      if (pr && pr.negotiable && state.screen === 'c-price') { setClientPrice(null, true); return; }
      if (pr && pr.n) {
        if (state.screen === 'c-price') { setClientPrice(pr.n, true); return; }
        var ctr = $('ctrp'); if (ctr) ctr.value = String(pr.n);
        return;
      }
    }
    if (state.screen === 'c-offer') {
      var low = text.toLowerCase().replace(/ё/g, 'е');
      if (/соглас|принима|да,?\s*хорошо|беру/.test(low) && state.offers[0]) { decideOffer(state.offers[0].id, true); return; }
      if (/отказ|не соглас|нет/.test(low) && state.offers[0]) { decideOffer(state.offers[0].id, false); return; }
    }
    if (state.screen === 'c-phone' || state.screen === 'd-phone' || state.screen === 'd-profile' || state.screen === 'c-confirm') {
      var p = parsePhoneSpeech(text);
      if (p) {
        state.phone = p;
        var pin = $('phone'); if (pin) pin.value = fmtPhone(p);
        if (state.screen === 'c-phone') goConfirm();
        else if (state.screen === 'd-phone') { render(); go('d-photo'); }
        else render();
        return;
      }
    }
    if (state.screen === 'c-confirm') {
      var lowc = text.toLowerCase().replace(/ё/g, 'е');
      if (/все верн|всё верн|отправ|подтверд|да$/.test(lowc)) { sendRequest(); return; }
      if (/исправ|назад|нет/.test(lowc)) { state.reviewing = true; go('c-phone'); return; }
    }
    if (state.screen === 'd-profile') {
      if (/сохрани/.test(text.toLowerCase())) { saveDriverProfile(); return; }
    }
    if (state.screen === 'd-photo') {
      var pl = text.replace(/\s+/g, '').toUpperCase();
      if (/^[A-Z0-9А-Я]{4,12}$/i.test(pl)) { state.plate = pl; var i = $('plate'); if (i) i.value = pl; toast('Номер: ' + pl); return; }
    }
    if (state.screen === 'd-consent' && /соглас|да|подтверд|готово/.test(text.toLowerCase())) {
      var c = $('cons'); if (c) c.checked = true; saveDriver(); return;
    }
    if (state.screen === 'd-feed' && /свою цен|своя цена|другую цен/.test(text.toLowerCase()) && state.feed[0]) {
      openCounter(state.feed[0].id); return;
    }
    if (state.screen === 'd-feed' && /беру|взял|возьм|отклик/.test(text.toLowerCase()) && state.feed[0]) {
      var f0 = state.feed[0];
      if (f0.price_tenge != null) takeReq(f0.id, f0.price_tenge);
      else openCounter(f0.id);
      return;
    }
    if (state.screen === 'd-start' && /регистр|начать|дальше/.test(text.toLowerCase())) { go('d-phone'); return; }
    toast('Не расслышал. Нажмите кнопку или повторите.');
    speak('Нажмите кнопку или повторите.');
  }

  /* ---------- bind chrome ---------- */
  $('citybtn').addEventListener('click', function () { unlockAudio(); openCitySheet(); });
  $('mutebtn').addEventListener('click', function () {
    muted = !muted; ls('vg-muted', muted ? 1 : null);
    this.textContent = muted ? '🔇' : '🔊';
    this.setAttribute('aria-pressed', muted ? 'true' : 'false');
    if (muted && window.speechSynthesis) { try { stopQueue(); } catch (e) { speechSynthesis.cancel(); } }
    else if (!muted) { unlockAudio(); speak(currentPrompt()); }
  });
  if (muted) { $('mutebtn').textContent = '🔇'; $('mutebtn').setAttribute('aria-pressed', 'true'); }
  $('sw-drv').addEventListener('click', function () { unlockAudio(); setRole('driver', true); });
  $('sw-cli').addEventListener('click', function () { unlockAudio(); setRole('client', true); });
  $('mic').addEventListener('click', function () { startListen(); });
  if ($('vgchk')) $('vgchk').addEventListener('click', function () { unlocked = true; speechPrimed = true; voiceCheck(); });
  $('installbtn').addEventListener('click', doInstall);
  $('sharebtn').addEventListener('click', openShare);

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    var hadSW = !!navigator.serviceWorker.controller;
    var swReloading = false;
    function reloadForSW() {
      if (swReloading) return;
      swReloading = true;
      location.reload();
    }
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js?v=vezu-golos-v52', { scope: './', updateViaCache: 'none' }).then(function (reg) {
        if (reg.update) reg.update();
        function showUpd() { var b = $('updbar'); if (b) b.hidden = false; }
        if (reg.waiting && hadSW) showUpd();
        reg.addEventListener('updatefound', function () {
          var w = reg.installing; if (!w) return;
          w.addEventListener('statechange', function () {
            if (w.state === 'installed' && (navigator.serviceWorker.controller || hadSW)) showUpd();
          });
        });
        $('updgo').addEventListener('click', function () {
          navigator.serviceWorker.addEventListener('controllerchange', reloadForSW, { once: true });
          if (reg.waiting) reg.waiting.postMessage('skip');
          else reloadForSW();
          setTimeout(reloadForSW, 1200);
        });
      }).catch(function () {});
    });
    navigator.serviceWorker.addEventListener('message', function (ev) {
      if (ev.data && ev.data.type === 'vg-push-click') {
        if (ev.data.kind === 'new_request' && state.role === 'driver') {
          if (ev.data.request_id) state.focusReq = ev.data.request_id;
          if (state.screen !== 'd-feed' && !isActiveWork(state.taken)) go('d-feed', false);
          loadFeed();
          return;
        }
        if (ev.data.kind === 'pay_remind' && state.role === 'driver') { refreshPaid(); openPaySheet(); return; }
        if (state.req) openActiveRequest(true);
      }
    });
  }

  function openDriverProfile() {
    unlockAudio();
    if (state.role !== 'driver') return;
    var open = function (m) {
      if (!m || !m.photo_path) { go('d-start'); return; }
      state.me = m;
      state.phone = m.phone;
      state.plate = m.plate || '';
      state.tons = m.tonnage_kg;
      state.photo = null;
      state.photoUrl = m.photo_path ? photoUrl(m.photo_path) : '';
      state.notice = '';
      go('d-profile');
      refreshTg(false);
    };
    rpc('vg_me', { p_key: driverKey() }).then(function (m) { open(m); }).catch(function () { go('d-start'); });
  }
  function leaveProfile() {
    if (isActiveWork(state.taken)) go('d-taken');
    else if (state.me && state.me.mod_status && state.me.mod_status !== 'approved') go('d-pending');
    else { go('d-feed'); loadFeed(); }
  }
  function saveDriverProfile() {
    unlockAudio();
    var inp = $('phone');
    var ph = normPhone(inp ? inp.value : state.phone);
    if (!ph) { state.err = 'Укажите телефон в формате +7 7XX XXX XX XX'; render(); return; }
    var pl = $('plate'); if (pl) state.plate = pl.value.trim();
    state.phone = ph;
    if (!state.tons) { state.err = 'Выберите тоннаж'; render(); return; }
    if (!getCity()) { openCitySheet(); state.err = 'Выберите город в шапке'; render(); return; }
    if (!state.photo && !(state.me && state.me.photo_path)) { state.err = 'Нужно фото машины с номером'; render(); return; }
    rpc('vg_update_driver', {
      p_key: driverKey(), p_phone: ph, p_plate: state.plate || '',
      p_tonnage: state.tons, p_city: getCity()
    }).then(function (m) {
      state.me = m;
      if (!state.photo) { afterProfileSaved(m); return; }
      return fetch(CFG.PHOTO_FN, {
        method: 'POST',
        headers: { apikey: KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: driverKey(), image: state.photo })
      }).then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error(humanErr(j && j.error));
          if (state.me) state.me.photo_path = j.photo;
          state.photo = null;
          return rpc('vg_me', { p_key: driverKey() }).then(function (me) {
            state.me = me || state.me;
            if (state.me) {
              state.me.photo_path = (state.me.pending && state.me.pending.photo_path) || j.photo || state.me.photo_path;
            }
            state.photoUrl = photoUrl((state.me && (state.me.pending && state.me.pending.photo_path)) || j.photo);
            afterProfileSaved(state.me);
          });
        });
      });
    }).catch(function (e) { state.err = e.message; render(); });
  }

  if ($('profbtn')) $('profbtn').addEventListener('click', openDriverProfile);
  if ($('reqban')) $('reqban').addEventListener('click', function () {
    unlockAudio();
    if (state.role === 'driver' && isActiveWork(state.taken)) { go('d-taken', true); return; }
    if (state.role === 'driver' && state.req && state.req.id) { openActiveRequest(true); return; }
    openActiveRequest(true);
  });
  function onForeground() {
    if (!tabOpen()) return;
    try { if (window.speechSynthesis) { speechSynthesis.resume(); if (!voice) pickVoice(); } } catch (e) {}
    resetTitle();
    if (state.pendingAlert && state.pendingAlert.length && state.role === 'driver') {
      var pend = state.pendingAlert; state.pendingAlert = null;
      setTimeout(function () { alertNewRequests(pend); }, 300);
    }
    if (state.role === 'driver' && (state.tgWaiting || !state.tg)) refreshTg(!!state.tgWaiting);
    if (state.tgcWaiting) refreshTgc(true);
    resumeLive({ poll: true, feed: true, fromVisible: true });
  }
  document.addEventListener('visibilitychange', onForeground);
  window.addEventListener('pageshow', onForeground);
  window.addEventListener('focus', function () { startTick(); startReqPoll(); startFeedPoll(); });

  function bootApp() {
    if (/(^|[?&])pay=1(&|$)/.test(location.search)) setTimeout(function () { if (state.role === 'driver' && state.me) openPaySheet(); }, 2500);
    showInstallUi();
    var chip = $('citybtn'); if (getCity()) chip.textContent = getCity();
    ensureCity(function () {
      restoreActive().then(function () {
        if (state.role) setRole(state.role, false);
        else { go('role', false); renderBanner(); }
        startReqPoll();
      }).catch(function () {
        if (state.role) setRole(state.role, false);
        else go('role', false);
      });
    });
    startFeedPoll();
  }
  /* мост для calc.js («Сколько стоит») */
  window.VGHost = {
    sheet: sheet, state: function () { return state; }, role: function () { return state.role; }, getCity: getCity, setCity: setCity,
    go: go, render: render, toast: toast, unlock: unlockAudio, rpc: rpc, devToken: devToken, priceSay: priceSay, priceFmt: priceFmt,
    cities: CITIES, tons: TONS
  };
  /* мост для support.js / profile-edit.js (ВЕЗУ — груз: поддержка, правка профиля) */
  window.VGApp = {
    rpc: rpc, sheet: sheet, toast: toast, announce: announce, speak: speak, esc: esc, state: state,
    devToken: devToken, driverKey: driverKey, fmtPhone: fmtPhone, normPhone: normPhone, photoUrl: photoUrl,
    shrinkJpeg: shrinkJpeg, getCity: getCity, tons: TONS, cities: CITIES, unlockAudio: unlockAudio,
    currentReqId: currentReqId, cfg: CFG, ls: ls, hasKey: function () { return !!ls('vg-key'); },
    refreshProfile: function () { if (state.screen === 'd-profile') openDriverProfile(); }
  };
  if (window.VGConsent && VGConsent.whenReady) VGConsent.whenReady(bootApp);
  else bootApp();
})();
