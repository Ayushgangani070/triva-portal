/* Triva Solution – DEMO backend.
 * Used only when the site is built without an Apps Script API URL.
 * Everything is stored in this browser (localStorage). Nothing is uploaded anywhere. */
(function () {
  var KEY = 'triva_demo_v1';
  var PASSWORD = 'demo1234';
  var SESSION = 'd'.repeat(64);
  var S = {
    RECEIVED: 'Submission Received', VERIFYING: 'Under Verification', APPROVED: 'Approved',
    REJECTED: 'Rejected', PROCESSING: 'Reward Processing', PAID: 'Reward Paid'
  };
  var STATUSES = [S.RECEIVED, S.VERIFYING, S.APPROVED, S.REJECTED, S.PROCESSING, S.PAID];
  var LIMITS = { maxProduct: 5, maxShots: 1, maxOriginalMb: 15, imageMaxPx: 1600, maxUploadKb: 2500 };
  var drafts = {};
  var photoMem = {};

  function hex(n) { var a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmt(ts, time) {
    var d = new Date(ts);
    var s = ('0' + d.getDate()).slice(-2) + ' ' + MON[d.getMonth()] + ' ' + d.getFullYear();
    if (time) { var h = d.getHours(); s += ', ' + ('0' + ((h % 12) || 12)).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ' ' + (h < 12 ? 'AM' : 'PM'); }
    return s;
  }
  function mask(m) { return '••••••' + String(m).slice(-4); }
  function svgPhoto(bg, fg) {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="' + bg + '"/>' +
      '<rect x="150" y="140" width="300" height="320" rx="36" fill="' + fg + '"/><circle cx="300" cy="300" r="80" fill="' + bg + '"/></svg>';
    return 'data:image/svg+xml;base64,' + btoa(svg);
  }

  function seed() {
    var now = Date.now(), day = 86400000;
    var people = [
      ['Asha Verma', '9811112345', 'Flipkart', 'OD432198765432109871', S.RECEIVED, 0.2],
      ['Ravi Kumar', '9876543210', 'Meesho', '229100137710', S.VERIFYING, 1.1],
      ['', '9822223344', 'Meesho', '229100244551', S.RECEIVED, 3.2],
      ['Priya S', '9833334455', 'Flipkart', 'OD432198765432109872', S.APPROVED, 4],
      ['Mohd Imran', '9844445566', 'Meesho', '229100355662', S.REJECTED, 5],
      ['Kavya R', '9855556677', 'Flipkart', 'OD432198765432109873', S.PAID, 9]
    ];
    var colors = [['#E7D8C4', '#7A4E36'], ['#D3E3F1', '#1E3A6E'], ['#E9E0F3', '#6B3FA0']];
    var subs = people.map(function (p, i) {
      var ts = now - p[5] * day;
      var token = hex(32);
      var photos = [0, 1].map(function (j) { return { id: 'UPL-' + hex(5).toUpperCase(), name: 'Product_Photo_' + (j + 1) + '.jpg', type: 'Product Photo', kb: 380 + j * 40, data: svgPhoto(colors[(i + j) % 3][0], colors[(i + j) % 3][1]) }; });
      var hist = [{ action: 'Submission created by customer', prev: '', next: S.RECEIVED, ts: ts, actor: 'customer', note: '' }];
      if (p[4] !== S.RECEIVED) hist.push({ action: 'Verification started', prev: S.RECEIVED, next: S.VERIFYING, ts: ts + 3600000, actor: 'admin', note: '' });
      if (p[4] === S.APPROVED || p[4] === S.PAID) hist.push({ action: 'Submission approved', prev: S.VERIFYING, next: S.APPROVED, ts: ts + 7200000, actor: 'admin', note: '' });
      if (p[4] === S.PAID) hist.push({ action: 'Reward paid', prev: S.APPROVED, next: S.PAID, ts: ts + 2 * day, actor: 'admin', note: '' });
      if (p[4] === S.REJECTED) hist.push({ action: 'Submission rejected', prev: S.VERIFYING, next: S.REJECTED, ts: ts + 7200000, actor: 'admin', note: 'Photos do not match the order' });
      return {
        trackingId: 'TRV-' + new Date().getFullYear() + '-' + ('0000' + (i + 1)).slice(-5), token: token,
        name: p[0], mobile: p[1], marketplace: p[2], other: '', orderId: p[3], ts: ts, updated: ts, status: p[4],
        feedback: i % 2 ? 'Good quality. Colour slightly lighter than the photo.' : '', promo: i % 2 === 0,
        reason: p[4] === S.REJECTED ? 'Photos do not match the order' : '', info: '', notes: '', resubmit: false,
        photos: photos, shots: 0, hist: hist,
        reward: p[4] === S.PAID ? { status: 'Paid', amount: 50, paidOn: ts + 2 * day, ref: 'UPI4471' } : null
      };
    });
    return { seq: subs.length, subs: subs.reverse() };
  }

  function load() { try { var d = JSON.parse(localStorage.getItem(KEY)); if (d && d.subs) return d; } catch (e) { /* fresh */ } var s = seed(); save(s); return s; }
  function save(d) {
    try { localStorage.setItem(KEY, JSON.stringify(d)); }
    catch (e) { // storage full: drop uploaded photo data but keep the records
      d.subs.forEach(function (s) { s.photos.forEach(function (p) { if (p.data && p.data.indexOf('data:image/svg') !== 0) { photoMem[p.id] = p.data; p.data = ''; } }); });
      try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e2) { /* ignore */ }
    }
  }
  function err(code, message) { return { ok: false, code: code, message: message }; }
  function norm(m) { m = String(m || '').replace(/\D/g, ''); if (m.length === 12 && m.indexOf('91') === 0) m = m.slice(2); if (m.length === 11 && m[0] === '0') m = m.slice(1); return m; }
  function details(a) {
    a = a || {};
    if (['Meesho', 'Flipkart', 'Other'].indexOf(a.marketplace) < 0) return err('MARKETPLACE', 'Please choose where you bought from.');
    if (a.marketplace === 'Other' && !String(a.marketplaceOther || '').trim()) return err('MARKETPLACE_OTHER', 'Please tell us where you bought from.');
    var o = String(a.orderId || '').toUpperCase().replace(/\s+/g, '');
    if (!/^[A-Z0-9-]{6,30}$/.test(o)) return err('ORDER', 'Please enter a valid order ID (6 to 30 letters or numbers).');
    var m = norm(a.mobile);
    if (!/^[6-9]\d{9}$/.test(m)) return err('MOBILE', 'Please enter a valid 10-digit mobile number.');
    return { ok: true, marketplace: a.marketplace, other: String(a.marketplaceOther || '').trim(), orderId: o, mobile: m, name: String(a.name || '').trim().slice(0, 60) };
  }
  function base() { return (window.TRIVA_API && window.TRIVA_API.base) || location.href.split('?')[0]; }
  function trackUrl(s) { return base() + '?t=' + s.token; }
  function findOrder(d, x) { return d.subs.find(function (s) { return !s.resubmit && s.marketplace === x.marketplace && s.orderId === x.orderId; }); }
  function dup(s, mobile) {
    return s.mobile === mobile
      ? { ok: false, code: 'DUPLICATE', canTrack: true, trackingId: s.trackingId, trackUrl: trackUrl(s), message: 'This order already has a submission.' }
      : { ok: false, code: 'DUPLICATE', canTrack: false, message: 'This order was already submitted with a different mobile number. If this is a mistake, please contact us.' };
  }
  function pub(s) {
    return {
      trackingId: s.trackingId, marketplace: s.marketplace === 'Other' && s.other ? s.other : s.marketplace, orderId: s.orderId,
      submittedAt: fmt(s.ts), status: s.status, rejectionReason: s.status === S.REJECTED ? s.reason : '',
      infoRequest: s.status === S.VERIFYING ? s.info : '', productPhotos: s.photos.length - s.shots, screenshots: s.shots,
      mobileMasked: mask(s.mobile), reviewTime: '2-3 days',
      reward: s.reward ? { status: s.reward.status, amount: s.reward.amount, paidOn: s.reward.paidOn ? fmt(s.reward.paidOn) : '', refLast4: String(s.reward.ref || '').slice(-4) } : null,
      history: s.hist.filter(function (h) { return h.next; }).slice().reverse().map(function (h) { return { status: h.next, at: fmt(h.ts, true) }; })
    };
  }
  function row(s, d) {
    return {
      trackingId: s.trackingId, name: s.name, mobileMasked: mask(s.mobile), marketplace: s.marketplace === 'Other' && s.other ? 'Other: ' + s.other : s.marketplace,
      orderId: s.orderId, submittedAt: fmt(s.ts), photos: s.photos.length, status: s.status, reward: s.reward ? s.reward.status : '',
      infoPending: s.status === S.VERIFYING && !!s.info, repeatMobile: d.subs.filter(function (o) { return o.mobile === s.mobile; }).length > 1
    };
  }
  function record(s, d) {
    return {
      trackingId: s.trackingId, name: s.name, mobile: s.mobile, marketplace: s.marketplace === 'Other' && s.other ? 'Other: ' + s.other : s.marketplace,
      orderId: s.orderId, submittedAt: fmt(s.ts, true), lastUpdated: fmt(s.updated, true), status: s.status, feedback: s.feedback,
      dataConsent: 'Yes', promoConsent: s.promo ? 'Yes' : 'No', rejectionReason: s.reason, infoRequest: s.info, notes: s.notes,
      resubmitAllowed: s.resubmit, trackUrl: trackUrl(s),
      uploads: s.photos.map(function (p) { return { uploadId: p.id, name: p.name, type: p.type, sizeKb: p.kb, uploadedAt: fmt(s.ts, true), driveUrl: '#demo-no-drive' }; }),
      activity: s.hist.slice().reverse().map(function (h) { return { action: h.action, prev: h.prev, next: h.next, at: fmt(h.ts, true), actor: h.actor, note: h.note }; }),
      otherSubmissions: d.subs.filter(function (o) { return o.mobile === s.mobile && o !== s; }).map(function (o) { return { trackingId: o.trackingId, status: o.status, orderId: o.orderId, submittedAt: fmt(o.ts) }; }),
      cashback: null
    };
  }
  function auth(a) { var t = typeof a === 'string' ? a : a && a.session; return t === SESSION; }
  var AUTH = err('AUTH', 'Please sign in again.');
  var TRANS = {
    start_verification: [[S.RECEIVED], S.VERIFYING, 'Verification started'],
    approve: [[S.VERIFYING], S.APPROVED, 'Submission approved'],
    reject: [[S.RECEIVED, S.VERIFYING], S.REJECTED, 'Submission rejected'],
    request_info: [[S.RECEIVED, S.VERIFYING], S.VERIFYING, 'Additional information requested'],
    reopen: [[S.REJECTED], S.VERIFYING, 'Reopened for verification'],
    allow_resubmit: [[S.REJECTED], S.REJECTED, 'Customer allowed to submit this order again']
  };

  var API = {
    api_config: function () { return { ok: true, reviewTime: '2-3 days', contact: '', accepting: true, limits: LIMITS }; },
    api_checkDetails: function (a) {
      var x = details(a); if (!x.ok) return x;
      var d = load(), ex = findOrder(d, x); if (ex) return dup(ex, x.mobile);
      var id = a.draftId && drafts[a.draftId] ? a.draftId : hex(16);
      drafts[id] = drafts[id] || { files: [] };
      return { ok: true, draftId: id };
    },
    api_uploadPhoto: function (a) {
      var dr = drafts[a && a.draftId]; if (!dr) return err('DRAFT_EXPIRED', 'Your session expired. Please start again from the first step.');
      var n = dr.files.filter(function (f) { return f.kind === a.kind; }).length;
      if (n >= (a.kind === 'product' ? LIMITS.maxProduct : LIMITS.maxShots)) return err('LIMIT', 'Photo limit reached.');
      var key = hex(8); dr.files.push({ key: key, kind: a.kind, data: 'data:' + a.mimeType + ';base64,' + a.data, kb: Math.round(a.data.length * 0.75 / 1024) });
      return { ok: true, key: key };
    },
    api_removePhoto: function (a) { var dr = drafts[a && a.draftId]; if (dr) dr.files = dr.files.filter(function (f) { return f.key !== a.key; }); return { ok: true }; },
    api_submit: function (a) {
      var x = details(a); if (!x.ok) return x;
      if (a.consentData !== true) return err('CONSENT', 'Please tick the box to agree before submitting.');
      var d = load(), ex = findOrder(d, x); if (ex) return dup(ex, x.mobile);
      var dr = drafts[a.draftId]; if (!dr) return err('DRAFT_EXPIRED', 'Your session expired. Please start again from the first step.');
      var prods = dr.files.filter(function (f) { return f.kind === 'product'; }), shots = dr.files.filter(function (f) { return f.kind === 'screenshot'; });
      if (!prods.length) return err('NO_PHOTO', 'Please add at least one product photo.');
      d.seq++;
      var now = Date.now();
      var s = {
        trackingId: 'TRV-' + new Date().getFullYear() + '-' + ('0000' + d.seq).slice(-5), token: hex(32), name: x.name, mobile: x.mobile,
        marketplace: x.marketplace, other: x.other, orderId: x.orderId, ts: now, updated: now, status: S.RECEIVED,
        feedback: String(a.feedback || '').slice(0, 1000), promo: a.consentPromo === true, reason: '', info: '', notes: '', resubmit: false,
        photos: prods.map(function (f, i) { return { id: 'UPL-' + hex(5).toUpperCase(), name: 'Product_Photo_' + (i + 1) + '.jpg', type: 'Product Photo', kb: f.kb, data: f.data }; })
          .concat(shots.map(function (f) { return { id: 'UPL-' + hex(5).toUpperCase(), name: 'Review_Screenshot.jpg', type: 'Review Screenshot', kb: f.kb, data: f.data }; })),
        shots: shots.length, hist: [{ action: 'Submission created by customer', prev: '', next: S.RECEIVED, ts: now, actor: 'customer', note: '' }], reward: null
      };
      d.subs.unshift(s); save(d); delete drafts[a.draftId];
      return { ok: true, trackingId: s.trackingId, trackUrl: trackUrl(s), reviewTime: '2-3 days' };
    },
    api_getTracking: function (t) { var s = load().subs.find(function (x) { return x.token === t; }); return s ? { ok: true, data: pub(s) } : err('NOT_FOUND', "We couldn't find a submission with these details."); },
    api_lookup: function (a) {
      var m = norm(a && a.mobile), id = String(a && a.trackingId || '').toUpperCase();
      var s = load().subs.find(function (x) { return x.trackingId === id && x.mobile === m; });
      return s ? { ok: true, data: pub(s), trackUrl: trackUrl(s) } : err('NOT_FOUND', "We couldn't find a submission with these details.");
    },
    adm_status: function () { return { ok: true, needsSetup: false }; },
    adm_login: function (a) { return a && a.password === PASSWORD ? { ok: true, session: SESSION } : err('WRONG', 'Wrong password. In demo mode the password is ' + PASSWORD + '.'); },
    adm_setupPassword: function () { return err('EXISTS', 'Demo mode: sign in with ' + PASSWORD + '.'); },
    adm_logout: function () { return { ok: true }; },
    adm_changePassword: function (a) { return auth(a) ? err('WRONG', 'Password change is turned off in demo mode.') : AUTH; },
    adm_dashboard: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), counts = {}, byMarket = {}, now = Date.now(), days = [];
      STATUSES.forEach(function (s) { counts[s] = 0; });
      for (var i = 29; i >= 0; i--) { var t = new Date(now - i * 86400000); days.push({ label: ('0' + t.getDate()).slice(-2) + ' ' + MON[t.getMonth()], key: t.toDateString(), n: 0 }); }
      d.subs.forEach(function (s) {
        counts[s.status]++; byMarket[s.marketplace] = (byMarket[s.marketplace] || 0) + 1;
        var k = new Date(s.ts).toDateString(); days.forEach(function (x) { if (x.key === k) x.n++; });
      });
      var paid = d.subs.filter(function (s) { return s.reward && s.reward.status === 'Paid'; });
      return {
        ok: true, total: d.subs.length, counts: counts, cashbackPaidCount: paid.length,
        cashbackPaidAmount: paid.reduce(function (t, s) { return t + s.reward.amount; }, 0),
        attention: { oldPending: d.subs.filter(function (s) { return s.status === S.RECEIVED && now - s.ts > 2 * 86400000; }).length, infoWaiting: d.subs.filter(function (s) { return s.status === S.VERIFYING && s.info; }).length, approved: counts[S.APPROVED] },
        days: days, byMarket: byMarket, recent: d.subs.slice(0, 10).map(function (s) { return row(s, d); }), storage: null
      };
    },
    adm_listSubmissions: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), counts = { All: d.subs.length }, q = String(a.q || '').trim().toLowerCase(), qd = q.replace(/\D/g, '');
      STATUSES.forEach(function (s) { counts[s] = 0; }); d.subs.forEach(function (s) { counts[s.status]++; });
      var rows = d.subs.filter(function (s) {
        if (a.status && a.status !== 'All' && s.status !== a.status) return false;
        if (a.marketplace && s.marketplace !== a.marketplace) return false;
        if (!q) return true;
        return (qd.length >= 4 && s.mobile.indexOf(qd.slice(-10)) >= 0) || s.trackingId.toLowerCase().indexOf(q) >= 0 || s.orderId.toLowerCase().indexOf(q) >= 0 || s.name.toLowerCase().indexOf(q) >= 0;
      });
      if (a.sort === 'asc') rows = rows.slice().reverse();
      var pages = Math.max(1, Math.ceil(rows.length / 50)), page = Math.min(Math.max(1, a.page || 1), pages);
      return { ok: true, rows: rows.slice((page - 1) * 50, page * 50).map(function (s) { return row(s, d); }), total: rows.length, page: page, pages: pages, counts: counts };
    },
    adm_getSubmission: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), s = d.subs.find(function (x) { return x.trackingId === a.trackingId; });
      return s ? { ok: true, record: record(s, d) } : err('NOT_FOUND', 'This submission no longer exists.');
    },
    adm_getPhoto: function (a) {
      if (!auth(a)) return AUTH;
      var p = null; load().subs.forEach(function (s) { s.photos.forEach(function (x) { if (x.id === a.uploadId) p = x; }); });
      if (!p) return err('NOT_FOUND', 'Photo not found.');
      var data = p.data || photoMem[p.id];
      return data ? { ok: true, dataUrl: data, name: p.name } : err('NOT_FOUND', 'Demo: photo not kept in this browser.');
    },
    adm_action: function (a) {
      if (!auth(a)) return AUTH;
      var t = TRANS[a.action]; if (!t) return err('ACTION', 'Unknown action.');
      if (a.action === 'reject' && !String(a.reason || '').trim()) return err('REASON', 'Please give a reason. The customer will see it.');
      if (a.action === 'request_info' && !String(a.message || '').trim()) return err('MESSAGE', 'Please write what the customer should send.');
      var d = load(), s = d.subs.find(function (x) { return x.trackingId === a.trackingId; });
      if (!s) return err('NOT_FOUND', 'This submission no longer exists.');
      if (a.expectedStatus && a.expectedStatus !== s.status) return err('CONFLICT', 'This submission was changed elsewhere. The page has been refreshed.');
      if (t[0].indexOf(s.status) < 0) return err('STATE', 'This action is not available while the status is "' + s.status + '".');
      var prev = s.status; s.status = t[1]; s.updated = Date.now();
      if (a.action === 'reject') { s.reason = a.reason; s.info = ''; }
      if (a.action === 'approve') { s.info = ''; s.reason = ''; }
      if (a.action === 'reopen') s.reason = '';
      if (a.action === 'request_info') s.info = a.message;
      if (a.action === 'allow_resubmit') s.resubmit = true;
      s.hist.push({ action: t[2], prev: prev, next: t[1] !== prev ? t[1] : '', ts: Date.now(), actor: 'admin', note: a.reason || a.message || '' });
      save(d);
      return { ok: true, record: record(s, d) };
    },
    adm_saveNotes: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), s = d.subs.find(function (x) { return x.trackingId === a.trackingId; });
      if (!s) return err('NOT_FOUND', 'This submission no longer exists.');
      s.notes = String(a.notes || '').slice(0, 2000); save(d); return { ok: true };
    }
  };

  window.TrivaDemo = {
    call: function (fn, arg) {
      return new Promise(function (resolve) {
        setTimeout(function () {
          var f = API[fn];
          resolve(f ? JSON.parse(JSON.stringify(f(arg))) : err('NOT_FOUND', 'Unknown request.'));
        }, 250 + Math.random() * 300);
      });
    },
    reset: function () { localStorage.removeItem(KEY); location.reload(); }
  };
})();
