/* ВЕЗУ Голос: необязательный маршрут — карта (Leaflet + OSM), адреса (Nominatim), км (OSRM). Без платных ключей. */
(function () {
  'use strict';
  var CFG = window.VG_CFG || {};
  var EST = CFG.PRICE_EST || {};
  var NOMI = 'https://nominatim.openstreetmap.org/';
  var OSRM = 'https://router.project-osrm.org/route/v1/driving/';
  var DEF_CENTER = [49.806, 73.085]; /* Караганда */
  var COL_CAR = '#3d8bff', COL_DEL = '#2ecc71';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  /* ---------- цена ---------- */
  function estimate(tons, km) {
    var c = EST.tons && EST.tons[tons];
    if (!c || km == null || isNaN(km)) return null;
    var step = EST.round || 500;
    var v = c.base + c.perKm * Math.max(0, +km);
    return Math.max(c.base, Math.ceil(v / step) * step);
  }
  function fmtKm(km) {
    if (km == null || isNaN(km)) return '—';
    var v = Math.round(+km * 10) / 10;
    return String(v).replace('.', ',') + ' км';
  }
  function haversine(a, b) {
    var R = 6371, toR = Math.PI / 180;
    var dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  /* ---------- очередь запросов (Nominatim: не чаще 1 запроса в секунду) ---------- */
  function throttled(minGap) {
    var last = 0, chain = Promise.resolve();
    return function (fn) {
      var p = chain.then(function () {
        var wait = Math.max(0, last + minGap - Date.now());
        return new Promise(function (ok) { setTimeout(ok, wait); }).then(function () { last = Date.now(); return fn(); });
      });
      chain = p.catch(function () {});
      return p;
    };
  }
  var nomiQ = throttled(1100), osrmQ = throttled(400);
  function getJson(url) {
    return fetch(url, { headers: { 'Accept': 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });
  }
  function shortAddr(j) {
    var a = (j && j.address) || {};
    var street = a.road || a.pedestrian || a.residential || a.neighbourhood || a.suburb || '';
    var house = a.house_number || '';
    var town = a.city || a.town || a.village || a.hamlet || a.county || '';
    var name = j && j.name;
    var parts = [];
    if (street) parts.push(street + (house ? ', ' + house : ''));
    else if (name) parts.push(name);
    if (town) parts.push(town);
    var s = parts.join(', ');
    return s || (j && j.display_name ? String(j.display_name).split(',').slice(0, 3).join(',') : '');
  }
  var cityBoxCache = {};
  function cityBox(city) {
    if (!city) return Promise.resolve(null);
    if (cityBoxCache[city] !== undefined) return Promise.resolve(cityBoxCache[city]);
    var saved = lsGet('vg-citygeo:' + city);
    if (saved) { cityBoxCache[city] = saved.c ? saved : null; return Promise.resolve(cityBoxCache[city]); }
    return nomiQ(function () {
      return getJson(NOMI + 'search?format=jsonv2&limit=1&accept-language=ru&countrycodes=kz,ru&q=' + encodeURIComponent(city));
    }).then(function (a) {
      var hit = a && a[0];
      var v = hit ? { c: [+hit.lat, +hit.lon] } : { c: null };
      lsSet('vg-citygeo:' + city, v);
      cityBoxCache[city] = v.c ? v : null;
      return cityBoxCache[city];
    }).catch(function () { cityBoxCache[city] = null; return null; });
  }
  function search(q, city) {
    q = String(q || '').trim();
    if (q.length < 3) return Promise.resolve([]);
    return cityBox(city).then(function (box) {
      var url = NOMI + 'search?format=jsonv2&addressdetails=1&limit=5&accept-language=ru&countrycodes=kz,ru&q=' + encodeURIComponent(q);
      if (box && box.c) {
        var la = box.c[0], ln = box.c[1];
        url += '&viewbox=' + (ln - 0.6) + ',' + (la + 0.4) + ',' + (ln + 0.6) + ',' + (la - 0.4);
      }
      return nomiQ(function () { return getJson(url); });
    }).then(function (a) {
      return (a || []).map(function (j) { return { lat: +j.lat, lng: +j.lon, addr: shortAddr(j) || j.display_name }; });
    });
  }
  function reverse(lat, lng) {
    return nomiQ(function () {
      return getJson(NOMI + 'reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=ru&lat=' + lat + '&lon=' + lng);
    }).then(function (j) { return shortAddr(j) || ''; }).catch(function () { return ''; });
  }

  /* ---------- OSRM ---------- */
  var routeCache = {};
  function key(a, b) { return [a.lat.toFixed(5), a.lng.toFixed(5), b.lat.toFixed(5), b.lng.toFixed(5)].join(','); }
  function route(a, b) {
    var k = key(a, b);
    if (routeCache[k]) return routeCache[k];
    var url = OSRM + a.lng + ',' + a.lat + ';' + b.lng + ',' + b.lat + '?overview=full&geometries=geojson&alternatives=false&steps=false';
    var p = osrmQ(function () { return getJson(url); }).then(function (j) {
      var r = j && j.code === 'Ok' && j.routes && j.routes[0];
      if (!r) throw new Error('no_route');
      return { km: r.distance / 1000, min: r.duration / 60, coords: r.geometry.coordinates.map(function (c) { return [c[1], c[0]]; }), exact: true };
    }).catch(function () {
      delete routeCache[k];
      /* запасной вариант: прямая × 1.3 */
      return { km: haversine(a, b) * 1.3, coords: [[a.lat, a.lng], [b.lat, b.lng]], exact: false };
    });
    routeCache[k] = p;
    return p;
  }

  /* ---------- Leaflet (грузим только когда нужен маршрут) ---------- */
  var leafletP = null;
  function ensureLeaflet() {
    if (window.L && window.L.map) return Promise.resolve(window.L);
    if (leafletP) return leafletP;
    leafletP = new Promise(function (ok, no) {
      var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css';
      document.head.appendChild(css);
      var s = document.createElement('script'); s.src = 'vendor/leaflet/leaflet.js';
      s.onload = function () { ok(window.L); };
      s.onerror = function () { leafletP = null; no(new Error('leaflet')); };
      document.head.appendChild(s);
    });
    return leafletP;
  }
  function pin(L, txt, cls) {
    return L.divIcon({ className: 'rt-pin ' + cls, html: '<span>' + txt + '</span>', iconSize: [34, 34], iconAnchor: [17, 17] });
  }
  function baseMap(L, el, center) {
    var map = L.map(el, { zoomControl: true, attributionControl: true, tap: true }).setView(center || DEF_CENTER, 12);
    if (map.attributionControl) map.attributionControl.setPrefix(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
    }).addTo(map);
    return map;
  }

  /* ---------- позиция машины (водитель) ---------- */
  var car = null, carWatch = null, carSubs = [], carAsked = false, carDenied = false;
  function onCar(fn) { carSubs.push(fn); if (car) fn(car); }
  function startCar() {
    if (carAsked || !navigator.geolocation) return;
    carAsked = true;
    var push = function (pos) {
      var p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      if (car && haversine(car, p) < 0.3) return;
      car = p;
      carSubs = carSubs.filter(function (f) { try { return f(car) !== false; } catch (e) { return false; } });
    };
    navigator.geolocation.getCurrentPosition(push, function () { carDenied = true; }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    try { carWatch = navigator.geolocation.watchPosition(push, function () {}, { enableHighAccuracy: false, maximumAge: 60000, timeout: 30000 }); } catch (e) {}
  }

  /* ---------- ссылки в навигаторы ---------- */
  function navLinks(rt) {
    var f = rt.from, t = rt.to;
    var y = 'https://yandex.kz/maps/?rtext=~' + f.lat + ',' + f.lng + '~' + t.lat + ',' + t.lng + '&rtt=auto';
    var g = 'https://www.google.com/maps/dir/?api=1&waypoints=' + f.lat + ',' + f.lng + '&destination=' + t.lat + ',' + t.lng + '&travelmode=driving';
    var d = 'https://2gis.kz/directions/points/%7C' + f.lng + '%2C' + f.lat + '%7C' + t.lng + '%2C' + t.lat;
    return '<p class="rt-navt">Открыть в навигаторе</p><div class="rt-nav">' +
      '<a class="btn btn-card" target="_blank" rel="noopener" href="' + d + '">2ГИС</a>' +
      '<a class="btn btn-card" target="_blank" rel="noopener" href="' + y + '">Яндекс</a>' +
      '<a class="btn btn-card" target="_blank" rel="noopener" href="' + g + '">Google</a></div>';
  }

  /* ---------- карта водителя: машина → загрузка (синий пунктир), загрузка → выгрузка (зелёный) ---------- */
  var cards = {};
  function legendHtml(st) {
    var carLine = st.carKm != null ? fmtKm(st.carKm) + (st.carExact ? '' : ' (≈)') : (st.carState === 'denied' ? 'нет геолокации' : 'определяем…');
    var del = st.delKm != null ? st.delKm : st.rt.km;
    var r1 = function (x) { return Math.round(+x * 10) / 10; };
    var total = (st.carKm != null && del != null) ? fmtKm(r1(st.carKm) + r1(del)) : fmtKm(del);
    return '<div class="rt-leg"><span class="sw sw-car"></span><span>До загрузки</span><b data-k="car">' + esc(carLine) + '</b></div>' +
      '<div class="rt-leg"><span class="sw sw-del"></span><span>Доставка</span><b data-k="del">' + esc(fmtKm(del)) + '</b></div>' +
      '<div class="rt-leg rt-tot"><span></span><span>Всего</span><b data-k="tot">' + esc(total) + '</b></div>';
  }
  function driverCard(id, rt) {
    var c = cards[id];
    if (c) return c;
    var el = document.createElement('div');
    el.className = 'rt-box';
    el.setAttribute('data-rt', id);
    el.innerHTML = '<div class="rt-map" aria-label="Карта маршрута"></div>' +
      '<div class="rt-legend"></div>' +
      '<p class="rt-addr"><span class="rt-a">🟢 Загрузка:</span> ' + esc(rt.from.addr || (rt.from.lat.toFixed(5) + ', ' + rt.from.lng.toFixed(5))) + '<br>' +
      '<span class="rt-b">🏁 Выгрузка:</span> ' + esc(rt.to.addr || (rt.to.lat.toFixed(5) + ', ' + rt.to.lng.toFixed(5))) + '</p>' +
      navLinks(rt);
    var st = { rt: rt, el: el, carKm: null, delKm: rt.km != null ? +rt.km : null, carState: 'wait' };
    cards[id] = st;
    var leg = el.querySelector('.rt-legend');
    var paint = function () { leg.innerHTML = legendHtml(st); };
    paint();
    ensureLeaflet().then(function (L) {
      var F = [rt.from.lat, rt.from.lng], T = [rt.to.lat, rt.to.lng];
      var map = baseMap(L, el.querySelector('.rt-map'), F);
      st.map = map;
      L.marker(F, { icon: pin(L, 'А', 'rt-pin-a'), title: 'Загрузка' }).addTo(map);
      L.marker(T, { icon: pin(L, 'Б', 'rt-pin-b'), title: 'Выгрузка' }).addTo(map);
      var fit = function () {
        var pts = [F, T]; if (car) pts.push([car.lat, car.lng]);
        map.fitBounds(L.latLngBounds(pts).pad(0.2), { maxZoom: 15 });
      };
      fit();
      route(rt.from, rt.to).then(function (r) {
        L.polyline(r.coords, { color: COL_DEL, weight: 6, opacity: 0.9 }).addTo(map);
        if (st.delKm == null || r.exact) st.delKm = r.km;
        paint();
      });
      startCar();
      setTimeout(function () { if (!car) { st.carState = carDenied ? 'denied' : st.carState; paint(); } }, 11000);
      onCar(function (p) {
        if (st.carMarker) st.carMarker.setLatLng([p.lat, p.lng]);
        else st.carMarker = L.marker([p.lat, p.lng], { icon: pin(L, '🚚', 'rt-pin-car'), title: 'Машина' }).addTo(map);
        fit();
        route(p, rt.from).then(function (r) {
          if (st.carLine) map.removeLayer(st.carLine);
          st.carLine = L.polyline(r.coords, { color: COL_CAR, weight: 5, opacity: 0.95, dashArray: '10 10' }).addTo(map);
          st.carKm = r.km; st.carExact = r.exact; st.carState = 'ok';
          paint();
        });
      });
    }).catch(function () { el.querySelector('.rt-map').innerHTML = '<p class="fine">Карта не загрузилась</p>'; });
    return st;
  }
  /* вставить карточки маршрутов в слоты после перерисовки экрана */
  function attach(root, lookup) {
    (root || document).querySelectorAll('[data-rslot]').forEach(function (slot) {
      var id = slot.getAttribute('data-rslot');
      var rt = lookup(id);
      if (!rt) return;
      var st = driverCard(id, rt);
      slot.appendChild(st.el);
      if (st.map) setTimeout(function () { st.map.invalidateSize(); }, 0);
    });
  }

  /* ---------- карта клиента (шаг «Маршрут») ---------- */
  var cmap = null;
  function clientMap(el, center, onTap) {
    return ensureLeaflet().then(function (L) {
      if (cmap && cmap.el) {
        el.appendChild(cmap.el);
        setTimeout(function () { cmap.map.invalidateSize(); }, 0);
        cmap.onTap = onTap;
        return cmap;
      }
      var box = document.createElement('div'); box.className = 'rt-map rt-map-c';
      el.appendChild(box);
      var map = baseMap(L, box, center);
      cmap = { L: L, el: box, map: map, onTap: onTap };
      map.on('click', function (e) { if (cmap.onTap) cmap.onTap(e.latlng.lat, e.latlng.lng); });
      return cmap;
    });
  }
  function clientDraw(rt) {
    if (!cmap) return Promise.resolve(null);
    var L = cmap.L, map = cmap.map;
    ['mA', 'mB', 'line'].forEach(function (k) { if (cmap[k]) { map.removeLayer(cmap[k]); cmap[k] = null; } });
    var pts = [];
    if (rt.from) { cmap.mA = L.marker([rt.from.lat, rt.from.lng], { icon: pin(L, 'А', 'rt-pin-a') }).addTo(map); pts.push([rt.from.lat, rt.from.lng]); }
    if (rt.to) { cmap.mB = L.marker([rt.to.lat, rt.to.lng], { icon: pin(L, 'Б', 'rt-pin-b') }).addTo(map); pts.push([rt.to.lat, rt.to.lng]); }
    if (pts.length === 1) map.setView(pts[0], 15);
    if (pts.length === 2) map.fitBounds(L.latLngBounds(pts).pad(0.2), { maxZoom: 15 });
    if (!(rt.from && rt.to)) return Promise.resolve(null);
    return route(rt.from, rt.to).then(function (r) {
      if (cmap.line) map.removeLayer(cmap.line);
      cmap.line = L.polyline(r.coords, { color: COL_DEL, weight: 6, opacity: 0.9 }).addTo(map);
      return r;
    });
  }
  function centerFor(city) {
    return cityBox(city).then(function (b) { return (b && b.c) || DEF_CENTER; });
  }
  function myPos() {
    return new Promise(function (ok, no) {
      if (!navigator.geolocation) { no(new Error('Геолокация недоступна')); return; }
      navigator.geolocation.getCurrentPosition(function (p) { ok({ lat: p.coords.latitude, lng: p.coords.longitude }); },
        function () { no(new Error('Нет доступа к геолокации. Разрешите её в браузере или введите адрес.')); },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
    });
  }

  window.VGRoute = {
    estimate: estimate, fmtKm: fmtKm, search: search, reverse: reverse, route: route,
    ensureLeaflet: ensureLeaflet, attach: attach, clientMap: clientMap, clientDraw: clientDraw,
    centerFor: centerFor, myPos: myPos, navLinks: navLinks, colors: { car: COL_CAR, del: COL_DEL }
  };
})();
