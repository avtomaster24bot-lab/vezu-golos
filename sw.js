/* ВЕЗУ Голос: сеть в первую очередь, кэш — для офлайна start_url */
var CACHE = 'vezu-golos-v2';
var SHELL = ['./', 'index.html', 'privacy.html', 'style.css', 'app.js', 'config.js',
  'favicon.svg', 'manifest.webmanifest', 'vendor/qrcode.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-192.png', 'icons/maskable-512.png',
  'icons/apple-touch-icon.png'];
self.addEventListener('install', function (e) {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL.map(function (u) { return new Request(u, { cache: 'reload' }); }));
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
  var nav = req.mode === 'navigate';
  var rest = u.href.split(/[?#]/)[0].slice(self.registration.scope.length);
  if (nav && !PAGES.test(rest)) return;
  var net = nav ? fetch(new Request(req.url, { cache: 'no-cache', redirect: 'manual', credentials: 'same-origin' })) : fetch(req, { cache: 'no-cache' });
  e.respondWith(net.then(function (res) {
    if (res && res.ok && res.type === 'basic' && !res.redirected) {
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
