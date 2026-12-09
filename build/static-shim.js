/* Triva Solution – runs the pages on GitHub Pages.
 * Replaces Apps Script's google.script.run with HTTPS calls to the Apps Script API
 * (or to the in-browser demo backend when no API URL is configured). */
(function () {
  // Never allow this site to be shown inside another site's frame (clickjacking).
  if (window.top !== window.self) {
    try { window.top.location = window.self.location.href; } catch (e) { document.documentElement.innerHTML = ''; }
  }

  var cfg = window.TRIVA_API || {};

  function b64Blob(b64, type) {
    var bin = atob(b64), arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: type });
  }

  function call(fn, arg) {
    if (cfg.demo) return window.TrivaDemo.call(fn, arg);
    if (cfg.multipart && (fn === 'api_uploadPhoto' || fn === 'api_uploadExtra') && arg && arg.data) {
      var meta = Object.assign({}, arg); delete meta.data; delete meta.thumb;
      var form = new FormData();
      form.append('meta', JSON.stringify({ fn: fn, arg: meta }));
      form.append('file', b64Blob(arg.data, arg.mimeType || 'image/jpeg'), 'photo');
      if (arg.thumb) form.append('thumb', b64Blob(arg.thumb, 'image/jpeg'), 'thumb.jpg');
      return fetch(cfg.apiUrl, { method: 'POST', body: form, credentials: 'omit', cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    }
    return fetch(cfg.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ fn: fn, arg: arg === undefined ? null : arg, base: cfg.base }),
      redirect: 'follow',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function runner() {
    var ok = function () {}, fail = function () {};
    var r = new Proxy({}, {
      get: function (_, p) {
        if (p === 'withSuccessHandler') return function (f) { ok = f; return r; };
        if (p === 'withFailureHandler') return function (f) { fail = f; return r; };
        return function (arg) { call(p, arg).then(function (v) { ok(v); }, function (e) { fail(e); }); };
      }
    });
    return r;
  }

  window.google = { script: { run: new Proxy({}, { get: function (_, p) { return runner()[p]; } }) } };

  // Customer pages: load live settings (limits, review time, paused) from the Settings sheet.
  if (cfg.page !== 'admin') {
    call('api_config').then(function (c) {
      if (!c || !c.ok) return;
      Object.assign(BOOT.limits, c.limits);
      BOOT.reviewTime = c.reviewTime;
      BOOT.contact = c.contact;
      BOOT.accepting = c.accepting;
      document.querySelectorAll('.review-time').forEach(function (el) { el.textContent = c.reviewTime; });
      var cl = document.getElementById('contact-line');
      if (cl && c.contact) cl.textContent = ' · ' + c.contact;
      var pn = document.getElementById('paused-note'), bs = document.getElementById('btn-start');
      if (pn && bs && !c.accepting) { pn.hidden = false; bs.disabled = true; }
      var cs = document.getElementById('card-shot');
      if (cs && !BOOT.limits.maxShots) cs.hidden = true;
    }).catch(function () { /* defaults stay in place */ });
  }
})();
