/** Toza URL + PWA + mobil viewport himoyasi. */
(function () {
  // ── Viewport BIRINCHI (ba'zi Android/WebView script dan oldin meta ni o‘tkazib yuboradi) ──
  try {
    var VP = 'width=device-width, initial-scale=1, viewport-fit=cover';
    var head0 = document.head || document.getElementsByTagName('head')[0];
    var vp = document.querySelector('meta[name="viewport"]');
    if (!vp && head0) {
      vp = document.createElement('meta');
      vp.setAttribute('name', 'viewport');
      vp.setAttribute('content', VP);
      head0.insertBefore(vp, head0.firstChild);
    } else if (vp) {
      var cur = String(vp.getAttribute('content') || '');
      if (!/width\s*=\s*device-width/i.test(cur)) vp.setAttribute('content', VP);
    }
  } catch (eVp) { /* ignore */ }

  // ── Telefon: Desktop site / keng layout → mayda ko‘rinishni oldini olish ──
  function markPhoneUi() {
    try {
      var sw = Math.min(Number(screen.width) || 9999, Number(screen.height) || 9999);
      var layoutW = Math.max(
        Number(document.documentElement && document.documentElement.clientWidth) || 0,
        Number(window.innerWidth) || 0
      );
      var touch = ('ontouchstart' in window) || (Number(navigator.maxTouchPoints) || 0) > 1;
      var coarse = false;
      try { coarse = window.matchMedia('(pointer: coarse)').matches; } catch (eM) { /* ignore */ }
      // Ekran telefon, lekin CSS layout desktop (≥900) — shrink bo‘lgan holat
      var shrunk = sw > 0 && sw <= 520 && layoutW >= 900;
      var phoneTouch = (touch || coarse) && sw > 0 && sw <= 920;
      if (shrunk || phoneTouch) {
        document.documentElement.classList.add('vm-phone');
        if (document.body) document.body.classList.add('vm-phone');
      }
    } catch (ePh) { /* ignore */ }
  }
  markPhoneUi();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', markPhoneUi);
  } else {
    markPhoneUi();
  }
  window.addEventListener('orientationchange', function () { setTimeout(markPhoneUi, 120); });
  window.addEventListener('resize', function () { setTimeout(markPhoneUi, 120); });

  // ── PWA head (sync — «Uyg‘onga qo‘shish» dan oldin DOM da bo‘lsin) ──
  try {
    var head = document.head || document.getElementsByTagName('head')[0];
    if (head && !document.getElementById('vm-pwa-meta')) {
      var box = document.createElement('div');
      box.id = 'vm-pwa-meta';
      box.style.display = 'none';
      function addMeta(name, content) {
        if (document.querySelector('meta[name="' + name + '"]')) return;
        var m = document.createElement('meta');
        m.setAttribute('name', name);
        m.setAttribute('content', content);
        head.appendChild(m);
      }
      function addLink(rel, href, sizes, typ) {
        var sel = 'link[rel="' + rel + '"]' + (href ? '[href="' + href + '"]' : '');
        if (document.querySelector(sel)) return;
        var l = document.createElement('link');
        l.setAttribute('rel', rel);
        l.setAttribute('href', href);
        if (sizes) l.setAttribute('sizes', sizes);
        if (typ) l.setAttribute('type', typ);
        head.appendChild(l);
      }
      addMeta('theme-color', '#0b1f3a');
      addMeta('apple-mobile-web-app-capable', 'yes');
      addMeta('mobile-web-app-capable', 'yes');
      addMeta('apple-mobile-web-app-status-bar-style', 'black-translucent');
      addMeta('apple-mobile-web-app-title', 'GPS');
      addMeta('application-name', 'GPS');
      try {
        head.querySelectorAll('link[rel=\"icon\"], link[rel=\"shortcut icon\"], link[rel=\"apple-touch-icon\"], link[rel=\"manifest\"]').forEach(function (n) {
          n.parentNode.removeChild(n);
        });
      } catch (eRm) { /* ignore */ }
      addLink('manifest', '/site.webmanifest?v=5');
      addLink('apple-touch-icon', '/logo/apple-touch-icon.png?v=5', '180x180');
      addLink('icon', '/logo/favicon-pin.svg?v=5', null, 'image/svg+xml');
      addLink('icon', '/logo/favicon-32.png?v=5', '32x32', 'image/png');
      addLink('icon', '/logo/icon-192.png?v=5', '192x192', 'image/png');
      addLink('shortcut icon', '/favicon.ico?v=5');
      void box;
    }
  } catch (e) { /* ignore */ }

  // ── .html → toza path ──
  var path = (location.pathname || '').replace(/\\/g, '/');
  var m = path.match(/^\/([^/?#]+)\.html$/i);
  if (m) {
    var map = {
      index: '/',
      live: '/live',
      fuel: '/fuel',
      attendance: '/attendance',
      admin: '/admin',
      driver: '/driver',
      profile: '/profile',
      login: '/login',
      offline: '/offline.html',
    };
    var dest = map[m[1].toLowerCase()];
    if (dest != null) {
      location.replace(dest + location.search + location.hash);
      return;
    }
  }

  // ── Service worker (faqat https yoki localhost) ──
  try {
    var okProto = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (okProto && 'serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('/sw.js?v=7', { scope: '/' }).catch(function () { /* ignore */ });
      });
    }
  } catch (e2) { /* ignore */ }
})();
