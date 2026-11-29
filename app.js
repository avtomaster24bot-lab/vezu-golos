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
  var CITIES = ['Караганда', 'Алматы', 'Астана', 'Шымкент', 'Актобе', 'Тараз', 'Павлодар', 'Усть-Каменогорск', 'Семей', 'Атырау', 'Костанай', 'Кызылорда', 'Уральск', 'Петропавловск', 'Актау', 'Туркестан', 'Кокшетау', 'Талдыкорган', 'Экибастуз', 'Темиртау', 'Сарань', 'Балхаш', 'Жезказган', 'Риддер', 'Конаев', 'Каскелен', 'Степногорск', 'Жанаозен', 'Талгар'];
  var UA = navigator.userAgent || '';
  var IS_ANDROID = /Android/i.test(UA);
  var IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var params = new URLSearchParams(location.search);
  var WAIT = params.has('wait') || params.has('t') ? Math.max(3, Math.min(180, +(params.get('wait') || params.get('t') || 180))) : (CFG.WAIT_SEC || 180);

  function ls(k, v) {
    try {
      if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null');
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v));
    } catch (e) { return null; }
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function $(id) { return document.getElementById(id); }
  function rnd(n) {
    var a = new Uint8Array(n); crypto.getRandomValues(a);
    return btoa(String.fromCharCode.apply(null, a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function driverKey() { var k = ls('vg-key'); if (!k) { k = rnd(32); ls('vg-key', k); } return k; }
  function devToken() { var k = ls('vg-dev'); if (!k) { k = 'cd' + rnd(16); ls('vg-dev', k); } return k; }
  function normPhone(s) {
    var d = String(s || '').replace(/\D/g, '');
    if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
    if (d.length === 10 && d[0] === '7') d = '7' + d;
    if (d.length === 10) d = '7' + d;
    return /^7[0-9]{10}$/.test(d) ? d : '';
  }
  function fmtPhone(p) { p = normPhone(p) || String(p || '').replace(/\D/g, ''); return p.length === 11 ? '+7 ' + p.slice(1, 4) + ' ' + p.slice(4, 7) + ' ' + p.slice(7, 9) + ' ' + p.slice(9) : (p || ''); }
  function speakDigits(p) {
    p = normPhone(p) || '';
    return p ? p.split('').join(' ') : '';
  }
  function tonLabel(kg) { var t = TONS.filter(function (x) { return x.kg === kg; })[0]; return t ? t.label : (kg + ' кг'); }
  function tonSay(kg) { var t = TONS.filter(function (x) { return x.kg === kg; })[0]; return t ? t.say : ''; }
  function photoUrl(path) { return path ? BASE + '/storage/v1/object/public/vg_photos/' + path : ''; }
  function humanErr(m) {
    m = String(m || '');
    if (/bad_phone/.test(m)) return 'Проверьте телефон';
    if (/phone_taken/.test(m)) return 'Этот телефон уже зарегистрирован';
    if (/need_consent/.test(m)) return 'Нужно согласие на обработку данных';
    if (/already/.test(m)) return 'Заявку уже взяли';
    if (/no_driver|need_photo/.test(m)) return 'Сначала закончите регистрацию и фото машины';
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

  /* ---------- голос ---------- */
  var muted = !!ls('vg-muted'), unlocked = false, voice = null, rec = null, listenOn = false;
  function pickVoice() {
    if (!window.speechSynthesis) return;
    var all = speechSynthesis.getVoices() || [];
    var ru = all.filter(function (v) { return /^ru/i.test(v.lang); });
    var male = ru.filter(function (v) { return /male|муж|pavel|dmitri|yuri|yury|andrei|andrey|filipp|vital|ruslan|georg/i.test(v.name); });
    voice = male[0] || ru[0] || all[0] || null;
  }
  if (window.speechSynthesis) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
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
  function speak(text, force) {
    if (!text || (muted && !force)) return;
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    try { speechSynthesis.cancel(); } catch (e) {}
    var u = new SpeechSynthesisUtterance(text);
    u.lang = 'ru-RU'; u.rate = 1.02; u.pitch = 0.9;
    if (voice) u.voice = voice;
    try { speechSynthesis.speak(u); } catch (e) {}
  }
  function chime() {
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

  function startListen() {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast('Голосовой ввод в этом браузере не поддерживается. Нажмите кнопку на экране.'); return; }
    unlockAudio();
    if (listenOn && rec) { try { rec.stop(); } catch (e) {} return; }
    rec = new SR(); rec.lang = 'ru-RU'; rec.interimResults = false; rec.maxAlternatives = 3;
    rec.onstart = function () { listenOn = true; $('mic').classList.add('on'); };
    rec.onend = function () { listenOn = false; $('mic').classList.remove('on'); };
    rec.onerror = function () { listenOn = false; $('mic').classList.remove('on'); };
    rec.onresult = function (ev) {
      var t = '';
      try { t = ev.results[0][0].transcript || ''; } catch (e) {}
      if (t) onVoice(t);
    };
    try { rec.start(); } catch (e) { toast('Не удалось включить микрофон'); }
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
    }
  }
  function openCitySheet() {
    var cur = getCity();
    var box = sheet('Город', '<div id="clist"></div><label class="fld"><span>Другой город</span><input class="inp" id="cityother" placeholder="Название"></label><button type="button" class="btn btn-grad" id="citygo">Выбрать</button>');
    var list = box.querySelector('#clist');
    CITIES.forEach(function (c) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'qchip' + (c === cur ? ' on' : ''); b.textContent = c;
      b.addEventListener('click', function () { setCity(c); box.close(); speak('Город ' + c); if (state.screen === 'd-feed') loadFeed(); });
      list.appendChild(b);
    });
    box.querySelector('#citygo').addEventListener('click', function () {
      var v = (box.querySelector('#cityother').value || '').trim();
      if (v.length >= 2) { setCity(v); box.close(); }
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
  function sheet(title, html) {
    var el = document.createElement('div'); el.className = 'sheet'; el.setAttribute('role', 'dialog');
    el.innerHTML = '<div class="box"><h2>' + esc(title) + '</h2>' + html + '<button type="button" class="btn btn-glass" data-close style="margin-top:10px">Закрыть</button></div>';
    function close() { el.remove(); }
    el.addEventListener('click', function (e) { if (e.target === el || e.target.closest('[data-close]')) close(); });
    document.body.appendChild(el);
    return { el: el, close: close, querySelector: function (s) { return el.querySelector(s); } };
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
  window.addEventListener('appinstalled', function () { installEvt = null; installedFlag = true; ls('vg-installed', 1); showInstallUi(); toast('Готово! Иконка ВЕЗУ Голос на экране'); });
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
    sheet('Установить ВЕЗУ Голос', html);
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
    var url = SITE, text = 'ВЕЗУ Голос — найти грузовую машину голосом или кнопкой';
    var wa = 'https://wa.me/?text=' + encodeURIComponent(text + ' ' + url);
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
  var state = { role: ls('vg-role') || '', screen: 'role', me: null, req: null, tons: 0, phone: ls('vg-client-phone') || '', photo: null, plate: '', err: '', tick: 0, left: 0, feed: [], match: null, list: [], seenIds: {} };
  var tickTimer = 0, pollTimer = 0, feedTimer = 0;

  function setRole(role, speakIt) {
    state.role = role; ls('vg-role', role);
    $('sw-drv').classList.toggle('on', role === 'driver');
    $('sw-cli').classList.toggle('on', role === 'client');
    $('sw-drv').setAttribute('aria-pressed', role === 'driver' ? 'true' : 'false');
    $('sw-cli').setAttribute('aria-pressed', role === 'client' ? 'true' : 'false');
    if (!getCity()) openCitySheet();
    if (role === 'driver') {
      rpc('vg_me', { p_key: driverKey() }).then(function (m) {
        state.me = m;
        if (m && m.photo_path) go('d-feed', speakIt);
        else go('d-start', speakIt);
      }).catch(function () { go('d-start', speakIt); });
    } else go('c-tons', speakIt);
  }

  function currentPrompt() {
    var m = {
      'role': 'Вы водитель или вам нужна перевозка?',
      'c-tons': 'Какой тоннаж нужен? Чем больше тоннаж, тем дороже услуга.',
      'c-phone': 'Назовите или введите телефон, чтобы водитель мог вам позвонить.',
      'c-wait': 'Ищем машину. Ждём отклик водителя.',
      'c-match': state.match ? ('Водитель откликнулся. ' + (state.match.plate ? 'Номер ' + state.match.plate + '. ' : '') + 'Телефон ' + speakDigits(state.match.phone)) : 'Водитель откликнулся.',
      'c-list': 'Никто не откликнулся, вот все машины, звоните напрямую.',
      'd-start': 'Зарегистрируйтесь: телефон, фото машины с номером и тоннаж.',
      'd-phone': 'Назовите или введите ваш телефон.',
      'd-photo': 'Сфотографируйте машину так, чтобы был виден номер. Можно выбрать фото из галереи.',
      'd-tons': 'Какой тоннаж возите?',
      'd-consent': 'Подтвердите согласие: телефон и фото машины будут показаны клиентам.',
      'd-feed': 'Заявки вашего города. Как появится новая — скажу.',
      'd-taken': state.taken ? ('Клиент: телефон ' + speakDigits(state.taken.client_phone)) : 'Заявку взяли.'
    };
    return m[state.screen] || '';
  }

  function go(screen, doSpeak) {
    state.screen = screen; state.err = '';
    render();
    if (doSpeak !== false) speak(currentPrompt());
  }

  function tonsHtml(prefix) {
    return '<div class="tons stack">' + TONS.map(function (t) {
      return '<button type="button" class="btn btn-card btn-xl" data-ton="' + t.kg + '">' + esc(t.label) + '</button>';
    }).join('') + '</div><p class="caption">Чем больше тоннаж, тем дороже услуга</p>';
  }

  function driverCard(d, opts) {
    opts = opts || {};
    var img = d.photo_path ? '<img src="' + esc(photoUrl(d.photo_path)) + '" alt="Машина">' : '<div class="ph"></div>';
    var tel = d.phone ? fmtPhone(d.phone) : '';
    return '<article class="card-drv">' + img +
      '<h2>' + esc(d.plate || 'Машина') + '</h2>' +
      '<p>' + esc(tonLabel(d.tonnage_kg)) + (d.city ? ' · ' + esc(d.city) : '') + (tel ? ' · ' + esc(tel) : '') + '</p>' +
      (d.phone ? '<div class="row-btns"><a class="btn btn-call" href="tel:+' + esc(d.phone) + '">Позвонить</a>' +
        '<a class="btn btn-wa" target="_blank" rel="noopener" href="https://wa.me/' + esc(d.phone) + '">WhatsApp</a></div>' : '') +
      '</article>';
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
      h = '<h1>Какая <span>машина</span> нужна?</h1>' + tonsHtml();
    } else if (state.screen === 'c-phone') {
      h = '<h1>Ваш <span>телефон</span></h1><p class="lead">Чтобы водитель мог позвонить</p>' +
        '<label class="fld"><span>Телефон</span><input class="inp" id="phone" inputmode="tel" type="tel" placeholder="+7 7__ ___ __ __" value="' + esc(fmtPhone(state.phone)) + '"></label>' +
        '<button type="button" class="btn btn-grad btn-xl" id="gosend">Отправить заявку</button>';
    } else if (state.screen === 'c-wait') {
      h = '<div class="search"><div class="radar" aria-hidden="true"></div>' +
        '<div class="clock" id="clock">3:00</div><p class="status">Ищем машину…</p></div>';
    } else if (state.screen === 'c-match' && state.match) {
      h = '<h1>Водитель <span>откликнулся</span></h1>' + driverCard(state.match);
    } else if (state.screen === 'c-list') {
      h = '<h1>Все <span>машины</span> города</h1><p class="lead">Никто не откликнулся — звоните напрямую</p>' +
        (state.list.length ? state.list.map(function (d) { return driverCard(d); }).join('') : '<p class="empty">В этом городе пока нет машин на такой тоннаж. Попробуйте позже или другой город.</p>');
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
    } else if (state.screen === 'd-feed') {
      h = '<h1>Заявки <span>сейчас</span></h1>' +
        (state.feed.length ? state.feed.map(function (r) {
          return '<article class="card-drv"><h2>' + esc(tonLabel(r.tonnage_kg)) + '</h2><p>' + esc(r.city) + '</p>' +
            '<button type="button" class="btn btn-grad btn-xl" data-take="' + esc(r.id) + '">Беру</button></article>';
        }).join('') : '<p class="empty">Пока заявок в вашем городе нет. Как появится — скажем голосом.</p>');
    } else if (state.screen === 'd-taken' && state.taken) {
      h = '<h1>Вы <span>взяли</span> заявку</h1><p class="lead">Позвоните клиенту</p>' +
        '<article class="card-drv"><h2>' + esc(fmtPhone(state.taken.client_phone)) + '</h2><p>' + esc(tonLabel(state.taken.tonnage_kg)) + ' · ' + esc(state.taken.city) + '</p>' +
        '<div class="row-btns"><a class="btn btn-call" href="tel:+' + esc(state.taken.client_phone) + '">Позвонить</a>' +
        '<a class="btn btn-wa" target="_blank" rel="noopener" href="https://wa.me/' + esc(state.taken.client_phone) + '">WhatsApp</a></div></article>' +
        '<button type="button" class="btn btn-card" id="tofeed">К заявкам</button>';
    }
    if (state.err) h += '<p class="err">' + esc(state.err) + '</p>';
    app.innerHTML = h;
    bindScreen();
    if (state.screen === 'c-wait') drawClock();
  }

  function bindScreen() {
    document.querySelectorAll('[data-role]').forEach(function (b) {
      b.addEventListener('click', function () { unlockAudio(); setRole(b.getAttribute('data-role'), true); });
    });
    document.querySelectorAll('[data-ton]').forEach(function (b) {
      b.addEventListener('click', function () { pickTons(+b.getAttribute('data-ton')); });
    });
    var send = $('gosend'); if (send) send.addEventListener('click', sendRequest);
    var next = $('gonext'); if (next) next.addEventListener('click', driverNext);
    var dreg = $('dreg'); if (dreg) dreg.addEventListener('click', function () { go('d-phone'); });
    var save = $('gosave'); if (save) save.addEventListener('click', saveDriver);
    var tofeed = $('tofeed'); if (tofeed) tofeed.addEventListener('click', function () { go('d-feed'); loadFeed(); });
    document.querySelectorAll('[data-take]').forEach(function (b) {
      b.addEventListener('click', function () { takeReq(b.getAttribute('data-take')); });
    });
    var ph = $('phone');
    if (ph) ph.addEventListener('input', function () {
      var n = this.value.replace(/\D/g, '').slice(0, 11); this.value = fmtPhone(n.length === 10 || n.length === 11 ? (n[0] === '8' || n[0] === '7' ? n : n) : n);
    });
    ['photo-cam', 'photo-gal'].forEach(function (id) {
      var inp = $(id); if (!inp) return;
      inp.addEventListener('change', function () { if (this.files && this.files[0]) loadPhoto(this.files[0]); });
    });
  }

  function pickTons(kg) {
    unlockAudio();
    state.tons = kg;
    if (state.role === 'driver') { go('d-consent'); return; }
    if (normPhone(state.phone)) sendRequest();
    else go('c-phone');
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

  function sendRequest() {
    unlockAudio();
    var inp = $('phone');
    var ph = normPhone(inp ? inp.value : state.phone);
    if (!ph) { state.err = 'Укажите телефон'; render(); return; }
    state.phone = ph; ls('vg-client-phone', ph);
    if (!getCity()) { openCitySheet(); state.err = 'Сначала выберите город в шапке'; render(); return; }
    if (!state.tons) { go('c-tons'); return; }
    rpc('vg_create_request', { p_dev: devToken(), p_phone: ph, p_tonnage: state.tons, p_city: getCity() }).then(function (r) {
      state.req = r; state.tick = Date.now(); state.left = WAIT;
      go('c-wait'); startWait();
    }).catch(function (e) { state.err = e.message; render(); });
  }

  function drawClock() {
    var el = $('clock'); if (!el) return;
    var left = Math.max(0, WAIT - Math.floor((Date.now() - state.tick) / 1000));
    state.left = left;
    var m = Math.floor(left / 60), s = left % 60;
    el.textContent = m + ':' + (s < 10 ? '0' : '') + s;
  }
  function startWait() {
    clearInterval(tickTimer); clearInterval(pollTimer);
    tickTimer = setInterval(function () {
      if (state.screen !== 'c-wait') { clearInterval(tickTimer); return; }
      drawClock();
      if (state.left <= 0) { clearInterval(tickTimer); clearInterval(pollTimer); openList(); }
    }, 250);
    pollTimer = setInterval(pollRequest, 3000);
    pollRequest();
  }
  function pollRequest() {
    if (!state.req || !state.req.id) return;
    rpc('vg_request_get', { p_dev: devToken(), p_id: state.req.id }).then(function (r) {
      if (r && r.status === 'taken' && r.driver) {
        clearInterval(tickTimer); clearInterval(pollTimer);
        state.match = r.driver; go('c-match'); chime();
      }
    }).catch(function () {});
  }
  function openList() {
    rpc('vg_list_drivers', { p_city: getCity(), p_tonnage: state.tons }).then(function (a) {
      state.list = a || []; go('c-list');
    }).catch(function (e) { state.err = e.message; state.list = []; go('c-list', false); });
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
      if (!state.photo) { go('d-feed'); loadFeed(); return; }
      return fetch(CFG.PHOTO_FN, {
        method: 'POST',
        headers: { apikey: KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: driverKey(), image: state.photo })
      }).then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error(humanErr(j && j.error));
          if (state.me) state.me.photo_path = j.photo;
          go('d-feed'); loadFeed();
          speak('Готово. Ждём заявки в вашем городе.');
        });
      });
    }).catch(function (e) { state.err = e.message; render(); });
  }

  function loadFeed() {
    rpc('vg_driver_feed', { p_key: driverKey() }).then(function (a) {
      a = a || [];
      var newOnes = a.filter(function (r) { return !state.seenIds[r.id]; });
      a.forEach(function (r) { state.seenIds[r.id] = 1; });
      var first = !state.feed.length && newOnes.length && state.screen === 'd-feed';
      /* «новая» — если уже смотрели ленту и появилась ещё одна */
      var notify = state.screen === 'd-feed' && newOnes.length && state.feedGot;
      state.feed = a; state.feedGot = true;
      if (state.screen === 'd-feed') render();
      if (notify) {
        var r = newOnes[0];
        chime();
        speak('Новая заявка, ' + tonSay(r.tonnage_kg));
      }
    }).catch(function () {});
  }
  function takeReq(id) {
    rpc('vg_take', { p_key: driverKey(), p_id: id }).then(function (r) {
      state.taken = r; go('d-taken'); chime();
    }).catch(function (e) { state.err = e.message; loadFeed(); render(); });
  }

  function onVoice(text) {
    var role = parseRole(text);
    if (state.screen === 'role' && role) { setRole(role, true); return; }
    if (/водител/.test(text.toLowerCase()) && state.role !== 'driver' && state.screen !== 'role') { setRole('driver', true); return; }
    if (/ищу|перевозк/.test(text.toLowerCase()) && state.role !== 'client' && state.screen !== 'role') { setRole('client', true); return; }
    var kg = parseTons(text);
    if (kg && (state.screen === 'c-tons' || state.screen === 'd-tons')) { pickTons(kg); return; }
    if (state.screen === 'c-phone' || state.screen === 'd-phone') {
      var p = parsePhoneSpeech(text);
      if (p) { state.phone = p; if (state.screen === 'c-phone') sendRequest(); else { render(); go('d-photo'); } return; }
    }
    if (state.screen === 'd-photo') {
      var pl = text.replace(/\s+/g, '').toUpperCase();
      if (/^[A-Z0-9А-Я]{4,12}$/i.test(pl)) { state.plate = pl; var i = $('plate'); if (i) i.value = pl; toast('Номер: ' + pl); return; }
    }
    if (state.screen === 'd-consent' && /соглас|да|подтверд|готово/.test(text.toLowerCase())) {
      var c = $('cons'); if (c) c.checked = true; saveDriver(); return;
    }
    if (state.screen === 'd-feed' && /беру|взял|возьм|отклик/.test(text.toLowerCase()) && state.feed[0]) {
      takeReq(state.feed[0].id); return;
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
    if (muted && window.speechSynthesis) speechSynthesis.cancel();
    else if (!muted) { unlockAudio(); speak(currentPrompt()); }
  });
  if (muted) { $('mutebtn').textContent = '🔇'; $('mutebtn').setAttribute('aria-pressed', 'true'); }
  $('sw-drv').addEventListener('click', function () { unlockAudio(); setRole('driver', true); });
  $('sw-cli').addEventListener('click', function () { unlockAudio(); setRole('client', true); });
  $('mic').addEventListener('click', function () { unlockAudio(); startListen(); });
  $('installbtn').addEventListener('click', doInstall);
  $('sharebtn').addEventListener('click', openShare);

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then(function (r) { if (r.update) r.update(); }).catch(function () {});
    });
  }

  showInstallUi();
  var chip = $('citybtn'); if (getCity()) chip.textContent = getCity();
  ensureCity(function () {
    if (state.role) setRole(state.role, false);
    else { go('role', false); }
  });
  feedTimer = setInterval(function () { if (state.role === 'driver' && state.me && document.visibilityState !== 'hidden') loadFeed(); }, 4000);
})();
