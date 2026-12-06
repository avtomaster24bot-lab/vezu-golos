/* ВЕЗУ Голос: сеть в первую очередь, кэш — для офлайна start_url */
var CACHE = 'vezu-golos-v46';
var SHELL = ['./', 'index.html', 'privacy.html', 'style.css', 'app.js', 'consent.js', 'config.js',
  'favicon.svg', 'manifest.webmanifest', 'vendor/qrcode.js', 'route.js', 'calc.js', 'extras.css', 'support.js', 'profile-edit.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-192.png', 'icons/maskable-512.png',
  'icons/apple-touch-icon.png'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL.map(function (u) { return new Request(u, { cache: 'reload' }); }));
  }).then(function () {
    if (!self.registration.active) return self.skipWaiting();
  }).catch(function () {}));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE && k.indexOf('vezu-golos-') === 0; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
var PAGES = /^(|index\.html|privacy\.html)$/;
self.addEventListener('fetch', function (e) {
  var req = e.request, u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== location.origin) return;
  if (/\/rest\/|\/functions\/|\/rpc|supabase\./i.test(u.href)) return;
  var nav = req.mode === 'navigate';
  var rest = u.href.split(/[?#]/)[0].slice(self.registration.scope.length);
  if (nav && !PAGES.test(rest)) return;
  var isStatic = nav || /\.(js|css|html|svg|png|jpe?g|webp|webmanifest|woff2?)$/i.test(u.pathname) || PAGES.test(rest);
  var net = fetch(new Request(req.url, {
    cache: 'reload',
    credentials: 'same-origin',
    redirect: nav ? 'manual' : 'follow'
  }));
  e.respondWith(net.then(function (res) {
    if (isStatic && res && res.ok && res.type === 'basic' && !res.redirected) {
      var copy = res.clone(), url = new URL(req.url); url.search = '';
      caches.open(CACHE).then(function (c) { c.put(url.href, copy); });
    }
    return res;
  }).catch(function () {
    return caches.match(req, { ignoreSearch: true }).then(function (r) {
      if (r) return r;
      if (!nav) return Response.error();
      return caches.match('./').then(function (a) { return a || caches.match('index.html') || Response.error(); });
    });
  }));
});
self.addEventListener('message', function (e) { if (e.data === 'skip') self.skipWaiting(); });

self.addEventListener('push', function (e) {
  var data = {};
  try { data = e.data ? e.data.json() : {}; } catch (err) {
    try { data = { body: e.data && e.data.text() }; } catch (e2) {}
  }
  var title = data.title || 'ВЕЗУ — груз';
  var body = data.body || 'Есть обновление по заявке';
  var url = data.url || './';
  e.waitUntil(self.registration.showNotification(title, {
    body: body,
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    data: { url: url, kind: data.kind || '', request_id: data.request_id || '' },
    tag: data.request_id ? ('vg-req-' + data.request_id) : undefined,
    renotify: !!data.request_id,
    vibrate: data.kind === 'new_request' ? [250, 120, 250, 120, 450] : [120, 60, 120]
  }));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].url.indexOf(self.registration.scope) === 0 && list[i].focus) {
        try { list[i].postMessage({ type: 'vg-push-click', kind: (e.notification.data || {}).kind, request_id: (e.notification.data || {}).request_id }); } catch (err) {}
        return list[i].focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
  }));
});
