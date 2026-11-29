/* ВЕЗУ — груз: обязательное согласие на обработку персональных данных (первый запуск). */
(function (w) {
  'use strict';
  var VERSION = 'pd_v1';
  var KEY = 'vg-consent';
  var CFG = w.VG_CFG || {};
  var BASE = String(CFG.SUPABASE_URL || '').replace(/\/$/, '');
  var SKEY = CFG.SUPABASE_KEY || '';
  var ready = false, queue = [], gate = null;

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; }
  }
  function ok() {
    var c = read();
    return !!(c && c.v === VERSION && c.at);
  }
  function rnd(n) {
    var a = new Uint8Array(n); crypto.getRandomValues(a);
    return btoa(String.fromCharCode.apply(null, a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function devToken() {
    var k = null;
    try { k = JSON.parse(localStorage.getItem('vg-dev') || 'null'); } catch (e) {}
    if (!k) {
      k = 'cd' + rnd(16);
      try { localStorage.setItem('vg-dev', JSON.stringify(k)); } catch (e) {}
    }
    return k;
  }
  function saveLocal() {
    var rec = { v: VERSION, at: new Date().toISOString() };
    try { localStorage.setItem(KEY, JSON.stringify(rec)); } catch (e) {}
    return rec;
  }
  function postServer() {
    if (!BASE || !SKEY) return Promise.resolve(null);
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var t = setTimeout(function () { try { if (ctrl) ctrl.abort(); } catch (e) {} }, 4000);
    return fetch(BASE + '/rest/v1/rpc/vg_record_consent', {
      method: 'POST',
      headers: { apikey: SKEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_dev: devToken(), p_version: VERSION, p_ua: String(navigator.userAgent || '').slice(0, 240) }),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) { return r.text(); }).catch(function () { return null; }).then(function (x) {
      clearTimeout(t); return x;
    });
  }
  function flush() {
    ready = true;
    var q = queue.splice(0); q.forEach(function (fn) { try { fn(); } catch (e) {} });
  }
  function removeGate() {
    if (gate && gate.parentNode) gate.parentNode.removeChild(gate);
    gate = null;
    document.documentElement.classList.remove('pd-locked');
  }
  function finish() {
    removeGate();
    flush();
  }
  function showGate() {
    if (gate || ok()) return;
    document.documentElement.classList.add('pd-locked');
    var el = document.createElement('div');
    el.id = 'vg-pd-gate';
    el.className = 'pd-gate';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'vg-pd-title');
    el.innerHTML =
      '<div class="pd-box">' +
        '<h1 id="vg-pd-title">Персональные данные</h1>' +
        '<p class="pd-warn">Мне 18+. Приложение «ВЕЗУ — груз» собирает и обрабатывает персональные данные, чтобы выполнять заявки: телефон, город и геолокация, голос и микрофон (для голосового ввода), а у водителей — фото машины и госномер. Эти данные передаются водителям и заказчикам для исполнения заявки. Пока данные хранятся у Supabase (Германия, ЕС) — это трансграничная передача, на которую вы соглашаетесь. Подробнее в <a href="privacy.html" target="_blank" rel="noopener">Политике конфиденциальности</a>.</p>' +
        '<label class="consent"><input type="checkbox" id="vg-pd-cb"><span>Я соглашаюсь на сбор и обработку персональных данных по <a href="privacy.html" target="_blank" rel="noopener">Политике конфиденциальности</a>.</span></label>' +
        '<button type="button" class="btn btn-grad" id="vg-pd-go" disabled>Продолжить</button>' +
      '</div>';
    function mount() {
      if (gate) return;
      (document.body || document.documentElement).appendChild(el);
      gate = el;
      var cb = el.querySelector('#vg-pd-cb');
      var btn = el.querySelector('#vg-pd-go');
      function sync() { btn.disabled = !cb.checked; }
      cb.checked = false;
      sync();
      cb.addEventListener('change', sync);
      el.querySelectorAll('a').forEach(function (a) {
        a.addEventListener('click', function (e) { e.stopPropagation(); });
      });
      btn.addEventListener('click', function () {
        if (!cb.checked) return;
        btn.disabled = true;
        btn.textContent = 'Сохраняем…';
        saveLocal();
        postServer().then(finish, finish);
      });
      try { cb.focus(); } catch (e) {}
    }
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount);
  }
  function whenReady(cb) {
    if (typeof cb !== 'function') return;
    if (ok() || ready) { cb(); return; }
    queue.push(cb);
    showGate();
  }

  w.VGConsent = {
    VERSION: VERSION,
    KEY: KEY,
    ok: ok,
    whenReady: whenReady,
    devToken: devToken
  };
  if (ok()) ready = true;
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { if (!ok()) showGate(); });
  else showGate();
})(window);
