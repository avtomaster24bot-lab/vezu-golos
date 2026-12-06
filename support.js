/* ВЕЗУ — груз: «Написать в поддержку» (водитель и заказчик). Чат с админом, ответы в приложении, push и Telegram.
   Зависит от window.VGApp (app.js). Новый код отделён от app.js. */
(function () {
  'use strict';
  var A = null, btn = null, badge = null, pollTimer = 0, seenReply = '', sheetApi = null;

  function ready(fn) {
    if (window.VGApp) return fn();
    var n = 0, t = setInterval(function () { if (window.VGApp) { clearInterval(t); fn(); } else if (++n > 100) clearInterval(t); }, 100);
  }
  function fmtTime(iso) {
    try { return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' }); } catch (e) { return ''; }
  }
  function setBadge(n) {
    if (!badge) return;
    badge.textContent = n > 9 ? '9+' : String(n);
    badge.hidden = !(n > 0);
  }
  function humanErr(e) {
    var m = String((e && e.message) || e || '');
    if (/rate_limited|Слишком много/.test(m)) return 'Слишком много сообщений. Попробуйте через час';
    if (/bad_text/.test(m)) return 'Напишите хотя бы пару слов';
    return m || 'Не удалось отправить';
  }
  function msgsHtml(list) {
    if (!list || !list.length) return '<p class="supempty">Напишите нам — ответим здесь и в Telegram, если он подключён.</p>';
    return '<div class="supthread" id="supthread">' + list.map(function (m) {
      return '<div class="supmsg ' + (m.dir === 'in' ? 'in' : 'out') + '">' + A.esc(m.body) +
        '<small>' + (m.dir === 'in' ? 'Вы' : 'Поддержка') + ' · ' + A.esc(fmtTime(m.at)) + '</small></div>';
    }).join('') + '</div>';
  }
  function isDriver() { return A.state.role === 'driver' && A.hasKey(); }

  function open() {
    if (!A) return;
    A.unlockAudio();
    var rid = A.currentReqId();
    var box = A.sheet('Поддержка',
      '<div id="supbody"><p class="supempty">Загружаем…</p></div>' +
      '<label class="fld"><span>Ваше сообщение</span><textarea class="suptext" id="suptext" maxlength="2000" placeholder="Что случилось? Опишите вопрос или проблему"></textarea></label>' +
      (rid ? '<label class="supattach"><input type="checkbox" id="supreq" checked><span>Прикрепить мою текущую заявку</span></label>' : '') +
      '<p class="err" id="superr" hidden></p>' +
      '<button type="button" class="btn btn-grad btn-xl" id="supsend">Отправить</button>');
    sheetApi = box;
    var body = box.querySelector('#supbody'), err = box.querySelector('#superr');
    function show(list) {
      body.innerHTML = msgsHtml(list);
      var th = box.querySelector('#supthread'); if (th) th.scrollTop = th.scrollHeight;
    }
    A.rpc('vg_support_thread', { p_dev: A.devToken(), p_mark_read: true }).then(function (r) {
      show(r && r.messages); setBadge(0);
    }).catch(function () { body.innerHTML = '<p class="supempty">Не удалось загрузить переписку</p>'; });
    box.querySelector('#supsend').addEventListener('click', function () {
      var ta = box.querySelector('#suptext'), text = (ta.value || '').trim();
      err.hidden = true;
      if (text.length < 2) { err.textContent = 'Напишите хотя бы пару слов'; err.hidden = false; return; }
      var att = box.querySelector('#supreq');
      var b = this; b.disabled = true;
      A.rpc('vg_support_send', {
        p_dev: A.devToken(), p_key: isDriver() ? A.driverKey() : null, p_body: text,
        p_request: (att && att.checked && rid) ? rid : null
      }).then(function (r) {
        ta.value = ''; b.disabled = false;
        show(r && r.messages);
        A.toast('Отправлено. Ответим здесь');
      }).catch(function (e) { b.disabled = false; err.textContent = humanErr(e); err.hidden = false; });
    });
  }

  function poll() {
    if (!A || document.hidden) return;
    A.rpc('vg_support_poll', { p_dev: A.devToken() }).then(function (r) {
      var n = (r && r.unread) || 0;
      var sheetOpen = !!document.querySelector('#supbody');
      if (sheetOpen && n > 0) {
        /* окно открыто — просто обновляем переписку */
        A.rpc('vg_support_thread', { p_dev: A.devToken(), p_mark_read: true }).then(function (t) {
          var body = document.querySelector('#supbody');
          if (body) { body.innerHTML = msgsHtml(t && t.messages); var th = document.querySelector('#supthread'); if (th) th.scrollTop = th.scrollHeight; }
          setBadge(0);
        }).catch(function () {});
        return;
      }
      setBadge(n);
      if (n > 0 && r.last && r.last.id !== seenReply) {
        seenReply = r.last.id;
        A.announce('Ответ поддержки: ' + r.last.body, 'Пришёл ответ от поддержки');
      }
    }).catch(function () {});
  }

  function mount() {
    var legal = document.querySelector('.legal');
    if (legal && !document.getElementById('supbtn')) {
      btn = document.createElement('button');
      btn.type = 'button'; btn.id = 'supbtn'; btn.className = 'supbtn';
      btn.innerHTML = '💬 Написать в поддержку <span class="supbadge" id="supbadge" hidden>0</span>';
      legal.insertBefore(btn, legal.firstChild);
      badge = btn.querySelector('#supbadge');
    }
  }

  ready(function () {
    A = window.VGApp;
    mount();
    document.addEventListener('click', function (e) {
      var t = e.target && e.target.closest && e.target.closest('#supbtn,[data-vg-support]');
      if (t) { e.preventDefault(); open(); }
    });
    window.VGSupport = { open: open, poll: poll };
    pollTimer = setInterval(poll, 25000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
    setTimeout(poll, 2500);
    if (/(^|[?&])support=1(&|$)/.test(location.search)) setTimeout(open, 1200);
    if (navigator.serviceWorker) {
      navigator.serviceWorker.addEventListener('message', function (ev) {
        if (ev.data && ev.data.type === 'vg-push-click' && ev.data.kind === 'support_reply') open();
      });
    }
  });
})();
