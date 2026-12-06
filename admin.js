/* Админка ВЕЗУ Голос: вход через Telegram, проверка карточек, заявки. */
(function () {
  'use strict';
  var CFG = window.VG_CFG || {}, BASE = (CFG.SUPABASE_URL || '').replace(/\/$/, ''), KEY = CFG.SUPABASE_KEY || '';
  var TONS = { 500: 'До 500 кг', 1000: 'До 1 тонны', 2000: 'До 2 тонн', 3000: 'До 3 тонн', 5000: 'До 5 тонн' };
  var state = { session: null, tab: 'pending', pending: [], drivers: [], requests: [], err: '', notice: '', linked: false, bot: 'vezu_orders_bot', login: null };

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

  function badge(st) {
    var map = { pending: 'На проверке', approved: 'Одобрен', rejected: 'Отклонён / исправить' };
    return '<span class="badge ' + esc(st || 'pending') + '">' + esc(map[st] || st || '') + '</span>';
  }
  function livePending(d) {
    var live = (d.phone ? fmtPhone(d.phone) : 'нет телефона') + ' · ' + (d.plate || 'без номера') + ' · ' + (TONS[d.tonnage_kg] || '') + ' · ' + (d.city || '');
    var p = d.pending;
    if (!p) return '<p class="admin-meta">' + esc(live) + '</p>';
    var pend = (p.phone ? fmtPhone(p.phone) : '') + ' · ' + (p.plate || '') + ' · ' + (TONS[p.tonnage_kg] || '') + ' · ' + (p.city || '');
    return '<p class="admin-meta">Сейчас: ' + esc(live) + '</p><p class="admin-meta">Новые данные: ' + esc(pend) + '</p>';
  }
  function photoOf(d) {
    var path = (d.pending && d.pending.photo_path) || d.photo_path;
    return path ? '<img class="admin-photo" src="' + esc(photoUrl(path)) + '" alt="Фото машины">' : '<p class="admin-meta">Фото ещё нет</p>';
  }
  function driverForm(d) {
    var p = d.pending || {};
    return '<div class="fld-row">' +
      '<label class="fld"><span>Телефон</span><input class="inp" data-f="phone" value="' + esc(fmtPhone(p.phone || d.phone)) + '"></label>' +
      '<label class="fld"><span>Госномер</span><input class="inp" data-f="plate" value="' + esc(p.plate || d.plate || '') + '"></label>' +
      '<label class="fld"><span>Город</span><input class="inp" data-f="city" value="' + esc(p.city || d.city || '') + '"></label>' +
      '<label class="fld"><span>Тоннаж, кг</span><input class="inp" data-f="tonnage_kg" inputmode="numeric" value="' + esc(String(p.tonnage_kg || d.tonnage_kg || '')) + '"></label>' +
      '</div>';
  }
  function readPatch(card) {
    var get = function (f) { var el = card.querySelector('[data-f="' + f + '"]'); return el ? el.value : ''; };
    var tons = parseInt(get('tonnage_kg'), 10);
    return { phone: get('phone'), plate: get('plate'), city: get('city'), tonnage_kg: tons || null };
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
  function paidBlock(d) {
    return '<div class="paid-box">' +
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
    return '<article class="admin-card" data-driver="' + esc(d.id) + '">' +
      badge(d.pending_review ? 'pending' : d.mod_status) +
      (d.pending_review ? '<span class="badge pending">Есть правки</span>' : '') +
      '<h2>' + esc(d.plate || 'Без номера') + '</h2>' +
      photoOf(d) + livePending(d) + reason +
      (withForm ? driverForm(d) : '') +
      paidBlock(d) +
      '<label class="fld"><span>Причина, если отклоняете или просите исправить</span>' +
      '<input class="inp" data-f="reason" maxlength="400" placeholder="Например: госномер не виден"></label>' +
      '<div class="admin-actions">' +
      '<button type="button" class="btn btn-ok" data-decide="ok">Одобрить</button>' +
      '<button type="button" class="btn btn-warn" data-decide="fix">Исправить</button>' +
      '<button type="button" class="btn btn-no" data-decide="no">Отклонить</button>' +
      '</div></article>';
  }

  function requestCardHtml(r, drivers) {
    var st = r.status === 'taken' || r.status === 'delivered' ? 'В работе' : (r.status === 'done' ? 'Выполнена' : (r.status === 'cancelled' ? 'Отменена' : (r.status === 'expired' ? (r.done_note === 'auto: not delivered 12h' || r.cancel_reason === 'auto: not delivered 12h' ? 'Закрыта (не доставлена)' : 'Истекла') : 'Открыта')));
    var drv = r.driver ? (fmtPhone(r.driver.phone) + ' · ' + (r.driver.plate || '')) : 'ещё без водителя';
    var same = (drivers || []).filter(function (d) {
      return d.mod_status === 'approved' && d.photo_path && d.city === r.city && d.tonnage_kg >= r.tonnage_kg;
    });
    var assign = '';
    if (r.status === 'open') {
      assign = '<div class="assign-row">' +
        '<select data-assign-driver>' +
        '<option value="">Водитель…</option>' +
        same.map(function (d) {
          return '<option value="' + esc(d.id) + '">' + esc((d.plate || '') + ' · ' + fmtPhone(d.phone) + ' · ' + (TONS[d.tonnage_kg] || '')) + '</option>';
        }).join('') +
        '</select>' +
        '<button type="button" class="btn btn-grad" data-assign>Отправить в работу</button>' +
        '</div>';
      if (!same.length) assign += '<p class="admin-meta">В этом городе нет одобренных машин нужного тоннажа.</p>';
    }
    return '<article class="admin-card" data-request="' + esc(r.id) + '">' +
      '<h2>' + esc(st) + ' · ' + esc(r.city || '') + '</h2>' +
      '<p class="admin-meta">' + esc((r.cargo || 'груз не указан') + ' · ' + (TONS[r.tonnage_kg] || '') + ' · ' + priceFmt(r.agreed_price != null ? r.agreed_price : r.price_tenge)) + '</p>' +
      '<p class="admin-meta">Клиент: ' + esc(fmtPhone(r.phone)) + '</p>' +
      '<p class="admin-meta">Водитель: ' + esc(drv) + '</p>' +
      assign + '</article>';
  }

  function loginHtml() {
    var linkBox = state.login
      ? '<p class="lead">Откройте бота @' + esc(state.bot) + ' и подтвердите вход. Окно можно не закрывать — войдём сами.</p>' +
        '<a class="btn btn-grad btn-xl" href="' + esc(state.login.url) + '" target="_blank" rel="noopener">Открыть Telegram</a>'
      : '<p class="lead">Вход только для владельца сайта, через бота @' + esc(state.bot) + '.</p>' +
        '<button type="button" class="btn btn-grad btn-xl" id="tglogin">Войти через Telegram</button>';
    var bind = state.linked
      ? '<p class="fine">Telegram админа уже подключён. Можно войти ссылкой выше или командой /admin в боте.</p>'
      : '<p class="lead">Сначала подключите Telegram админа — заявки на проверку будут приходить в этот чат.</p>' +
        '<button type="button" class="btn btn-card btn-xl" id="tglink">Подключить Telegram</button>' +
        (state.bindUrl ? '<p class="lead"><a href="' + esc(state.bindUrl) + '" target="_blank" rel="noopener">Открыть ссылку подключения</a></p>' : '');
    return '<div class="login-box"><h1>Админка <span>ВЕЗУ — груз</span></h1>' +
      (state.notice ? '<p class="notice">' + esc(state.notice) + '</p>' : '') +
      (state.err ? '<p class="err">' + esc(state.err) + '</p>' : '') +
      bind + linkBox +
      '<p class="fine">Сессия держится 30 дней. Команда /admin в @' + esc(state.bot) + ' тоже выдаёт ссылку для входа.</p></div>';
  }

  function appHtml() {
    var tabs = '<div class="admin-tabs">' +
      [['pending', 'На проверке'], ['drivers', 'Водители'], ['requests', 'Заявки']].map(function (t) {
        return '<button type="button" class="btn ' + (state.tab === t[0] ? 'btn-grad' : 'btn-card') + '" data-tab="' + t[0] + '" id="tab-' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</div>';
    var body = '';
    if (state.tab === 'pending') {
      body = state.pending.length ? state.pending.map(function (d) { return driverCardHtml(d, true); }).join('') : '<p class="admin-empty" id="pending-empty">Нет карточек на проверке.</p>';
    } else if (state.tab === 'drivers') {
      body = state.drivers.length ? state.drivers.map(function (d) { return driverCardHtml(d, true); }).join('') : '<p class="admin-empty">Пока нет водителей.</p>';
    } else {
      body = state.requests.length ? state.requests.map(function (r) { return requestCardHtml(r, state.drivers); }).join('') : '<p class="admin-empty">Заявок за последние 7 дней нет.</p>';
    }
    return '<h1>Админка <span>ВЕЗУ — груз</span></h1>' +
      (state.notice ? '<p class="notice admin-status" id="admin-notice">' + esc(state.notice) + '</p>' : '') +
      (state.err ? '<p class="err">' + esc(state.err) + '</p>' : '') +
      tabs + body +
      '<button type="button" class="btn btn-glass" id="logout">Выйти</button>';
  }

  function render() {
    var app = $('app');
    app.innerHTML = state.session ? appHtml() : loginHtml();
    bind();
  }

  function bind() {
    var login = $('tglogin'); if (login) login.addEventListener('click', startLogin);
    var link = $('tglink'); if (link) link.addEventListener('click', connectTelegram);
    var out = $('logout'); if (out) out.addEventListener('click', logout);
    document.querySelectorAll('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () { state.tab = b.getAttribute('data-tab'); state.err = ''; loadTab(); });
    });
    document.querySelectorAll('[data-decide]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-driver]');
        if (!card) return;
        decide(card.getAttribute('data-driver'), b.getAttribute('data-decide'), card);
      });
    });
    document.querySelectorAll('[data-assign]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-request]');
        if (!card) return;
        var sel = card.querySelector('[data-assign-driver]');
        assign(card.getAttribute('data-request'), sel && sel.value);
      });
    });
    document.querySelectorAll('[data-paid-add]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-driver]');
        if (!card) return;
        setPaidUntil(card.getAttribute('data-driver'), { p_add: b.getAttribute('data-paid-add') });
      });
    });
    document.querySelectorAll('[data-paid-set]').forEach(function (b) {
      b.addEventListener('click', function () {
        var card = b.closest('[data-driver]');
        if (!card) return;
        var inp = card.querySelector('[data-f="paid_until"]');
        var ymd = inp && inp.value;
        if (!ymd) { state.err = 'Укажите дату оплаты'; render(); return; }
        setPaidUntil(card.getAttribute('data-driver'), { p_paid_until: ymd + 'T00:00:00+05:00' });
      });
    });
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
      state.notice = kind === 'ok' ? 'Карточка одобрена' : (kind === 'fix' ? 'Отправлено на исправление' : 'Отклонено');
      loadAll();
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function assign(reqId, driverId) {
    if (!driverId) { state.err = 'Выберите водителя'; render(); return; }
    var priceEl = null;
    rpc('vg_admin_assign', { p_session: session(), p_request: reqId, p_driver: driverId, p_price: null }).then(function () {
      state.notice = 'Заявка отправлена в работу';
      loadAll();
    }).catch(function (e) { state.err = e.message; render(); });
  }

  function setPaidUntil(id, args) {
    state.err = '';
    var body = { p_session: session(), p_driver: id };
    if (args && args.p_add) body.p_add = args.p_add;
    if (args && args.p_paid_until) body.p_paid_until = args.p_paid_until;
    rpc('vg_admin_set_paid_until', body).then(function (d) {
      var when = d && d.paid_until ? fmtPaidDate(d.paid_until) : '';
      state.notice = when ? ('Оплачено до ' + when) : 'Дата оплаты обновлена';
      loadAll();
    }).catch(function (e) { state.err = e.message; render(); });
  }
  function loadTab() {
    if (state.tab === 'pending') {
      rpc('vg_admin_pending', { p_session: session() }).then(function (rows) { state.pending = rows || []; render(); }).catch(failSess);
    } else if (state.tab === 'drivers') {
      rpc('vg_admin_drivers', { p_session: session() }).then(function (rows) { state.drivers = rows || []; render(); }).catch(failSess);
    } else {
      Promise.all([
        rpc('vg_admin_requests', { p_session: session() }),
        rpc('vg_admin_drivers', { p_session: session() })
      ]).then(function (arr) { state.requests = arr[0] || []; state.drivers = arr[1] || []; render(); }).catch(failSess);
    }
  }
  function loadAll() {
    Promise.all([
      rpc('vg_admin_pending', { p_session: session() }),
      rpc('vg_admin_drivers', { p_session: session() }),
      rpc('vg_admin_requests', { p_session: session() })
    ]).then(function (arr) {
      state.pending = arr[0] || [];
      state.drivers = arr[1] || [];
      state.requests = arr[2] || [];
      render();
    }).catch(failSess);
  }
  function failSess(e) {
    if (/Сессия истекла|no_session/.test(e.message)) { logout(); state.err = 'Сессия истекла, войдите снова'; render(); return; }
    state.err = e.message; render();
  }

  function boot() {
    var q = new URLSearchParams(location.search);
    var login = q.get('login');
    state.session = ls('vg-admin-session');
    rpc('vg_admin_tg_status', {}).then(function (st) {
      state.linked = !!(st && st.linked);
      state.bot = (st && st.bot) || 'vezu_orders_bot';
      if (login && /^[a-f0-9]{32}$/.test(login)) { redeem(login); return; }
      if (state.session) {
        return rpc('vg_admin_session_ok', { p_session: state.session }).then(function () { loadAll(); }).catch(function () {
          state.session = null; ls('vg-admin-session', null); render();
        });
      }
      render();
    }).catch(function () { render(); });
  }
  boot();
})();
