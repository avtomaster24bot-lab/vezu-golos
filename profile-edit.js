/* ВЕЗУ — груз: правка профиля водителя через заявку админу + запрос «Исправить» от админа.
   Изменения не применяются, пока админ не одобрит (vg_profile_change_submit → vg_profile_changes).
   Зависит от window.VGApp (app.js). */
(function () {
  'use strict';
  var A = null, P = null, bar = null, timer = 0, busy = false, shownLast = null;

  function ready(fn) {
    if (window.VGApp) return fn();
    var n = 0, t = setInterval(function () { if (window.VGApp) { clearInterval(t); fn(); } else if (++n > 100) clearInterval(t); }, 100);
  }
  function isDriver() { return A.state.role === 'driver' && A.hasKey(); }
  function humanErr(e) {
    var m = String((e && e.message) || e || '');
    if (/no_changes/.test(m)) return 'Вы ничего не изменили';
    if (/phone_taken/.test(m)) return 'Этот телефон уже занят другим водителем';
    if (/bad_phone/.test(m)) return 'Телефон нужен в формате +7 7XX XXX XX XX';
    if (/bad_city/.test(m)) return 'Укажите город';
    if (/bad_tonnage/.test(m)) return 'Выберите тоннаж';
    if (/bad_photo/.test(m)) return 'Фото не загрузилось, выберите ещё раз';
    if (/not_approved/.test(m)) return 'Профиль ещё на проверке. Сначала дождитесь решения';
    if (/rate_limited/.test(m)) return 'Слишком много заявок за сутки. Попробуйте завтра';
    return m || 'Не удалось отправить';
  }
  var FIELD_RU = { name: 'имя', car: 'автомобиль', phone: 'телефон', plate: 'госномер', tonnage_kg: 'тоннаж', city: 'город', photo_path: 'фото' };
  function fieldsRu(f) { return Object.keys(f || {}).map(function (k) { return FIELD_RU[k] || k; }).join(', '); }

  function ensureBar() {
    if (bar) return bar;
    var anchor = document.getElementById('reqban');
    if (!anchor) return null;
    bar = document.createElement('button');
    bar.type = 'button'; bar.id = 'vgnotebar'; bar.className = 'vgnotebar'; bar.hidden = true;
    anchor.parentNode.insertBefore(bar, anchor.nextSibling);
    bar.addEventListener('click', function () { if (shownLast && !(P && (P.fix || P.pending))) { shownLast = null; paint(); return; } openEdit(); });
    return bar;
  }
  function slotHtml() {
    if (!P) return '';
    var h = '';
    if (P.fix) h += '<p class="notice" id="vg-fixnote">✏️ Админ просит исправить: ' + A.esc(P.fix.comment) + '</p>';
    if (P.pending) h += '<p class="notice" id="vg-pendnote">⏳ Изменения (' + A.esc(fieldsRu(P.pending.fields)) + ') ждут решения админа. Пока действуют прежние данные.</p>';
    if (shownLast) {
      h += '<p class="notice" id="vg-lastnote">' + (shownLast.status === 'approved' ? '✅ Изменения одобрены' : '❌ Изменения отклонены') +
        (shownLast.comment ? ': ' + A.esc(shownLast.comment) : '') + '</p>';
    }
    return h;
  }
  function paint() {
    var b = ensureBar();
    if (b) {
      if (P && P.fix) { b.hidden = false; b.className = 'vgnotebar'; b.textContent = '✏️ Админ просит исправить: ' + P.fix.comment + ' — нажмите, чтобы исправить'; }
      else if (P && P.pending) { b.hidden = false; b.className = 'vgnotebar wait'; b.textContent = '⏳ Изменения профиля на проверке у админа'; }
      else if (shownLast) {
        b.hidden = false; b.className = 'vgnotebar ' + (shownLast.status === 'approved' ? 'good' : '');
        b.textContent = (shownLast.status === 'approved' ? '✅ Изменения профиля одобрены' : '❌ Изменения отклонены') + (shownLast.comment ? ': ' + shownLast.comment : '');
      } else b.hidden = true;
    }
    var slot = document.getElementById('vg-profile-slot');
    if (slot) slot.innerHTML = slotHtml();
  }

  function pollProfile() {
    if (!A || document.hidden || !isDriver() || busy) return Promise.resolve();
    return A.rpc('vg_profile_get', { p_key: A.driverKey() }).then(function (r) {
      var prev = P; P = r;
      var seenFix = A.ls('vg-fix-seen') || '';
      if (r.fix && r.fix.id !== seenFix) {
        A.ls('vg-fix-seen', r.fix.id);
        A.announce('Админ просит исправить профиль: ' + r.fix.comment, 'Администратор просит исправить профиль');
      }
      if (r.last && !r.last.seen) {
        var ok = r.last.status === 'approved';
        if (!prev || !prev.last || prev.last.id !== r.last.id || prev.last.seen) {
          A.announce(ok ? 'Изменения профиля одобрены' : 'Изменения профиля отклонены' + (r.last.comment ? ': ' + r.last.comment : ''),
            ok ? 'Изменения профиля одобрены' : 'Изменения профиля отклонены');
        }
        if (ok) A.refreshProfile();
        A.rpc('vg_profile_seen', { p_key: A.driverKey(), p_id: r.last.id }).catch(function () {});
        shownLast = r.last;
      }
      paint();
    }).catch(function () { /* нет карточки или нет связи — молчим */ });
  }

  function openEdit() {
    if (!A || !isDriver()) return;
    A.unlockAudio();
    A.rpc('vg_profile_get', { p_key: A.driverKey() }).then(function (r) {
      P = r;
      if (r.mod_status !== 'approved') { A.toast('Профиль на проверке. Правки — после решения админа'); return; }
      render(r);
    }).catch(function (e) { A.toast(humanErr(e)); });
  }

  function render(r) {
    var cur = {}, pf = (r.pending && r.pending.fields) || {};
    ['name', 'car', 'phone', 'plate', 'tonnage_kg', 'city'].forEach(function (k) { cur[k] = pf[k] != null ? pf[k] : r[k]; });
    var tons = cur.tonnage_kg, newPhoto = null;
    var prev = r.photo_path ? A.photoUrl(r.photo_path) : '';
    var box = A.sheet('Редактировать профиль',
      (r.fix ? '<div class="pe-fixbox">✏️ Админ просит исправить: ' + A.esc(r.fix.comment) + '</div>' : '') +
      '<div class="pe-form">' +
      '<label class="fld"><span>Имя</span><input class="inp" id="pe-name" maxlength="60" autocomplete="name" value="' + A.esc(cur.name || '') + '"></label>' +
      '<label class="fld"><span>Автомобиль (марка, модель)</span><input class="inp" id="pe-car" maxlength="60" value="' + A.esc(cur.car || '') + '"></label>' +
      '<label class="fld"><span>Госномер</span><input class="inp" id="pe-plate" maxlength="12" value="' + A.esc(cur.plate || '') + '"></label>' +
      '<label class="fld"><span>Телефон</span><input class="inp" id="pe-phone" type="tel" inputmode="tel" value="' + A.esc(A.fmtPhone(cur.phone)) + '"></label>' +
      '<label class="fld"><span>Город</span><input class="inp" id="pe-city" list="pe-cities" maxlength="40" value="' + A.esc(cur.city || '') + '"></label>' +
      '<datalist id="pe-cities">' + A.cities.map(function (c) { return '<option value="' + A.esc(c) + '">'; }).join('') + '</datalist>' +
      '<p class="fld-lab">Тоннаж</p><div class="pe-tons" id="pe-tons">' + A.tons.map(function (t) {
        return '<button type="button" data-ton="' + t.kg + '"' + (t.kg === tons ? ' class="on"' : '') + '>' + A.esc(t.label) + '</button>';
      }).join('') + '</div>' +
      '<p class="fld-lab">Фото машины с номером</p>' +
      '<div class="pe-photo"><img id="pe-img" alt="" ' + (prev ? 'src="' + A.esc(prev) + '"' : 'hidden') + '>' +
      '<div style="flex:1"><label class="btn btn-card">📷 Снять<input id="pe-cam" type="file" accept="image/*" capture="environment" hidden></label>' +
      '<label class="btn btn-card" style="margin-top:8px">🖼 Из галереи<input id="pe-gal" type="file" accept="image/*" hidden></label></div></div>' +
      '</div>' +
      '<p class="err" id="pe-err" hidden></p>' +
      '<p class="fine">Правки уйдут админу на проверку. Пока не одобрено, у клиентов остаются прежние данные.</p>' +
      '<button type="button" class="btn btn-grad btn-xl" id="pe-send">Отправить админу</button>');
    var err = box.querySelector('#pe-err');
    box.querySelectorAll('[data-ton]').forEach(function (b) {
      b.addEventListener('click', function () {
        tons = +b.getAttribute('data-ton');
        box.querySelectorAll('[data-ton]').forEach(function (x) { x.classList.toggle('on', x === b); });
      });
    });
    ['pe-cam', 'pe-gal'].forEach(function (id) {
      box.querySelector('#' + id).addEventListener('change', function () {
        var f = this.files && this.files[0]; if (!f) return;
        A.shrinkJpeg(f).then(function (d) {
          newPhoto = d; var im = box.querySelector('#pe-img'); im.src = d; im.hidden = false;
        }).catch(function (e) { err.textContent = humanErr(e); err.hidden = false; });
      });
    });
    box.querySelector('#pe-send').addEventListener('click', function () {
      var b = this; err.hidden = true;
      var phone = A.normPhone(box.querySelector('#pe-phone').value);
      if (!phone) { err.textContent = 'Телефон нужен в формате +7 7XX XXX XX XX'; err.hidden = false; return; }
      var city = (box.querySelector('#pe-city').value || '').trim();
      if (city.length < 2) { err.textContent = 'Укажите город'; err.hidden = false; return; }
      if (!tons) { err.textContent = 'Выберите тоннаж'; err.hidden = false; return; }
      var fields = {
        name: box.querySelector('#pe-name').value, car: box.querySelector('#pe-car').value,
        plate: box.querySelector('#pe-plate').value, phone: phone, city: city, tonnage_kg: tons
      };
      b.disabled = true; busy = true;
      var up = newPhoto ? fetch(A.cfg.PHOTO_FN, {
        method: 'POST', headers: { apikey: A.cfg.SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: A.driverKey(), image: newPhoto, mode: 'change' })
      }).then(function (x) { return x.json().then(function (j) { if (!x.ok || !j.photo) throw new Error('Фото не загрузилось, попробуйте ещё раз'); return j.photo; }); }) : Promise.resolve(null);
      up.then(function (path) {
        if (path) fields.photo_path = path;
        return A.rpc('vg_profile_change_submit', { p_key: A.driverKey(), p_fields: fields });
      }).then(function (res) {
        busy = false; P = res;
        box.close();
        A.toast('Отправлено админу. Пока не одобрено, действуют прежние данные');
        paint(); A.refreshProfile();
      }).catch(function (e) { busy = false; b.disabled = false; err.textContent = humanErr(e); err.hidden = false; });
    });
  }

  ready(function () {
    A = window.VGApp;
    ensureBar();
    document.addEventListener('click', function (e) {
      var t = e.target && e.target.closest && e.target.closest('[data-vg-profile-edit]');
      if (t) { e.preventDefault(); openEdit(); }
    });
    window.VGProfileEdit = { open: openEdit, poll: pollProfile };
    var app = document.getElementById('app');
    if (app && window.MutationObserver) new MutationObserver(function () {
      var slot = document.getElementById('vg-profile-slot');
      if (slot && !slot.innerHTML && P) slot.innerHTML = slotHtml();
    }).observe(app, { childList: true });
    timer = setInterval(pollProfile, 30000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) pollProfile(); });
    setTimeout(pollProfile, 3000);
    if (/(^|[?&])profile=1(&|$)/.test(location.search)) setTimeout(function () { pollProfile().then(function () { if (isDriver() && P && P.mod_status === 'approved') openEdit(); }); }, 1800);
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', function (ev) {
      var k = ev.data && ev.data.type === 'vg-push-click' && ev.data.kind;
      if (k === 'fix_request' || k === 'profile_ok' || k === 'profile_no') pollProfile().then(function () { if (k === 'fix_request') openEdit(); });
    });
  });
})();
