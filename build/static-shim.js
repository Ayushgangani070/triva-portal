/* Triva Solution – runs the pages on GitHub Pages.
 * Replaces Apps Script's google.script.run with HTTPS calls to the Apps Script API
 * (or to the in-browser demo backend when no API URL is configured). */
(function () {
  // Never allow this site to be shown inside another site's frame (clickjacking).
  if (window.top !== window.self) {
    try { window.top.location = window.self.location.href; } catch (e) { document.documentElement.innerHTML = ''; }
  }

  var cfg = window.TRIVA_API || {};

  function call(fn, arg) {
    if (cfg.demo) return window.TrivaDemo.call(fn, arg);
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
