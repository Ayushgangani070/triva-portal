/* Triva Solution – DEMO backend.
 * Used only when the site is built without an Apps Script API URL.
 * Everything is stored in this browser (localStorage). Nothing is uploaded anywhere. */
(function () {
  var KEY = 'triva_demo_v2';
  var TEMPLATES = ['Thank you! We are checking your photos.', 'Please add a clearer photo of the product.', 'Your reward has been sent. Thank you!'];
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
        reward: p[4] === S.PAID ? { status: 'Paid', amount: 50, method: 'UPI', paidOn: ts + 2 * day, ref: 'UPI4471', upi: 'kavya.r@okhdfc', upiName: 'Kavya R', remarks: '', updated: ts + 2 * day }
          : p[4] === S.APPROVED ? { status: 'Pending', amount: 50, method: 'UPI', paidOn: 0, ref: '', upi: 'priya.s@ybl', upiName: 'Priya S', remarks: '', updated: ts + 7200000 } : null,
        msgs: [], extra: 0
      };
    });
    subs[1].info = 'Please add one clear photo of the product label.';
    subs[1].hist.push({ action: 'Additional information requested', prev: S.VERIFYING, next: '', ts: subs[1].ts + 3700000, actor: 'admin', note: subs[1].info });
    subs[1].msgs = [
      { from: 'admin', text: subs[1].info, ts: subs[1].ts + 3700000, read: true },
      { from: 'customer', text: 'Sure, I will add it tonight. Is the side view also okay?', ts: subs[1].ts + 9000000, read: false }
    ];
    subs[3].msgs = [{ from: 'customer', text: 'Thank you for the quick approval!', ts: subs[3].ts + 8000000, read: true }];
    return { seq: subs.length, subs: subs.reverse(), deletions: [], log: [] };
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
      reward: s.reward ? { status: s.reward.status, amount: s.reward.amount, paidOn: s.reward.paidOn ? fmt(s.reward.paidOn) : '', refLast4: String(s.reward.ref || '').slice(-4),
        upiMasked: maskUpi(s.reward.upi), canEditUpi: s.reward.status !== 'Paid' && s.reward.status !== 'Processing' } : null,
      messages: s.msgs.map(function (m) { return { from: m.from, text: m.text, at: fmt(m.ts, true) }; }),
      canReply: true, resubmitAllowed: s.status === S.REJECTED && !!s.resubmit, canAddPhotos: s.status === S.VERIFYING && !!s.info && s.extra < 5, extraPhotosLeft: 5 - s.extra,
      history: s.hist.filter(function (h) { return h.next; }).slice().reverse().map(function (h) { return { status: h.next, at: fmt(h.ts, true) }; })
    };
  }
  function maskUpi(u) { u = String(u || ''); var at = u.indexOf('@'); return !u ? '' : at < 1 ? '\u2022\u2022\u2022\u2022' : u.slice(0, Math.min(2, at)) + '\u2022\u2022\u2022\u2022' + u.slice(at); }
  function unread(s) { return s.msgs.filter(function (m) { return m.from === 'customer' && !m.read; }).length; }
  function cbView(s) {
    var r = s.reward; if (!r) return null;
    var pd = r.paidOn ? new Date(r.paidOn) : null;
    return { status: r.status, amount: r.amount, method: r.method || 'UPI', reference: r.ref || '', upi: r.upi || '', upiName: r.upiName || '', remarks: r.remarks || '',
      paymentDate: pd ? pd.getFullYear() + '-' + ('0' + (pd.getMonth() + 1)).slice(-2) + '-' + ('0' + pd.getDate()).slice(-2) : '',
      paidOn: pd ? fmt(r.paidOn) : '', updated: fmt(r.updated || s.updated, true) };
  }
  function thread(s, markCust) { if (markCust) s.msgs.forEach(function (m) { if (m.from === 'customer') m.read = true; }); return s.msgs.map(function (m) { return { from: m.from, text: m.text, at: fmt(m.ts, true) }; }); }
  function findTok(d, t) { return d.subs.find(function (x) { return x.token === t; }); }
  function findId(d, id) { return d.subs.find(function (x) { return x.trackingId === String(id || '').toUpperCase(); }); }
  function row(s, d) {
    return {
      trackingId: s.trackingId, name: s.name, mobileMasked: mask(s.mobile), marketplace: s.marketplace === 'Other' && s.other ? 'Other: ' + s.other : s.marketplace,
      orderId: s.orderId, submittedAt: fmt(s.ts), photos: s.photos.length, status: s.status, reward: s.reward ? s.reward.status : '',
      unread: unread(s), infoPending: s.status === S.VERIFYING && !!s.info, repeatMobile: d.subs.filter(function (o) { return o.mobile === s.mobile; }).length > 1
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
      cashback: cbView(s), messages: thread(s, false), templates: TEMPLATES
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

  function due(d) {
    var r = (d.retention || {}).rejectedDays || 0, p = (d.retention || {}).paidDays || 0, now = Date.now();
    return d.subs.filter(function (s) {
      var age = (now - (s.updated || s.ts)) / 86400000;
      return s.photos.length && ((s.status === S.REJECTED && r > 0 && age >= r) || (s.status === S.PAID && p > 0 && age >= p));
    });
  }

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
        shots: shots.length, hist: [{ action: 'Submission created by customer', prev: '', next: S.RECEIVED, ts: now, actor: 'customer', note: '' }], reward: null,
        msgs: [], extra: 0
      };
      d.subs.unshift(s); save(d); delete drafts[a.draftId];
      return { ok: true, trackingId: s.trackingId, trackUrl: trackUrl(s), reviewTime: '2-3 days' };
    },
    api_getTracking: function (t) {
      var d = load(), s = findTok(d, t); if (!s) return err('NOT_FOUND', "We couldn't find a submission with these details.");
      s.msgs.forEach(function (m) { if (m.from === 'admin') m.read = true; }); save(d); return { ok: true, data: pub(s) }; },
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
        attention: { unread: d.subs.reduce(function (t, s) { return t + unread(s); }, 0),
          rewardsToPay: d.subs.filter(function (s) { return s.reward && (s.reward.status === 'Approved' || s.reward.status === 'Processing'); }).length, oldPending: d.subs.filter(function (s) { return s.status === S.RECEIVED && now - s.ts > 2 * 86400000; }).length, infoWaiting: d.subs.filter(function (s) { return s.status === S.VERIFYING && s.info; }).length, approved: counts[S.APPROVED] },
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
      if (!s) return err('NOT_FOUND', 'This submission no longer exists.');
      var rec = record(s, d); thread(s, true); save(d); return { ok: true, record: rec };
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
      if (a.action === 'request_info') { s.info = a.message; s.msgs.push({ from: 'admin', text: a.message, ts: Date.now(), read: false }); }
      if (a.action === 'approve' && !s.reward) s.reward = { status: 'Pending', amount: 50, method: 'UPI', paidOn: 0, ref: '', upi: '', upiName: '', remarks: '', updated: Date.now() };
      if (a.action === 'allow_resubmit') { s.resubmit = true; s.msgs.push({ from: 'admin', text: 'Good news: you can submit this order again. Tap "Submit again" on this page and upload clear photos of the product.', ts: Date.now(), read: false }); }
      s.hist.push({ action: t[2], prev: prev, next: t[1] !== prev ? t[1] : '', ts: Date.now(), actor: 'admin', note: a.reason || a.message || '' });
      save(d);
      return { ok: true, record: record(s, d) };
    },
    api_sendMessage: function (a) {
      var d = load(), s = findTok(d, a && a.token); if (!s) return err('NOT_FOUND', "We couldn't find a submission with these details.");
      var text = String(a.text || '').trim().slice(0, 500); if (!text) return err('EMPTY', 'Please write a message.');
      s.msgs.push({ from: 'customer', text: text, ts: Date.now(), read: false }); save(d); return { ok: true, data: pub(s) };
    },
    api_uploadExtra: function (a) {
      var d = load(), s = findTok(d, a && a.token); if (!s) return err('NOT_FOUND', "We couldn't find a submission with these details.");
      if (s.status !== S.VERIFYING || !s.info) return err('STATE', 'Adding photos is only possible when we ask for more information.');
      if (s.extra >= 5) return err('LIMIT', 'You have already added the maximum number of photos.');
      s.extra++;
      var name = 'Extra_Photo_' + s.extra + '.jpg';
      s.photos.push({ id: 'UPL-' + hex(5).toUpperCase(), name: name, type: 'Product Photo', kb: Math.round(a.data.length * 0.75 / 1024), data: 'data:' + a.mimeType + ';base64,' + a.data });
      s.msgs.push({ from: 'customer', text: '[Added a photo: ' + name + ']', ts: Date.now(), read: false });
      s.updated = Date.now(); save(d); return { ok: true, data: pub(s) };
    },
    api_saveUpi: function (a) {
      var d = load(), s = findTok(d, a && a.token); if (!s) return err('NOT_FOUND', "We couldn't find a submission with these details.");
      var upi = String(a.upi || '').trim();
      if (!/^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9.-]{1,40}$/.test(upi)) return err('UPI', 'Please enter a valid UPI ID, like name@okaxis or 98765xxxxx@ybl.');
      if (!s.reward || (s.status !== S.APPROVED && s.status !== S.PROCESSING)) return err('STATE', 'You can add payment details after your submission is approved.');
      if (s.reward.status === 'Paid' || s.reward.status === 'Processing') return err('STATE', 'Your reward is already being sent.');
      s.reward.upi = upi; s.reward.upiName = String(a.upiName || '').slice(0, 60); s.reward.updated = Date.now();
      s.hist.push({ action: 'Customer added UPI details', prev: '', next: '', ts: Date.now(), actor: 'customer', note: '' });
      save(d); return { ok: true, data: pub(s) };
    },
    adm_listConversations: function (a) {
      if (!auth(a)) return AUTH;
      var q = String(a.q || '').toLowerCase();
      var rows = load().subs.filter(function (s) { return s.msgs.length && (!q || s.trackingId.toLowerCase().indexOf(q) >= 0 || s.name.toLowerCase().indexOf(q) >= 0); })
        .map(function (s) { var last = s.msgs[s.msgs.length - 1]; return { trackingId: s.trackingId, name: s.name, status: s.status, last: last.text.slice(0, 90), lastFrom: last.from, at: fmt(last.ts, true), ts: last.ts, unread: unread(s) }; })
        .sort(function (x, y) { return (y.unread > 0) - (x.unread > 0) || y.ts - x.ts; });
      return { ok: true, rows: rows, total: rows.length, page: 1, pages: 1 };
    },
    adm_getThread: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), s = findId(d, a.trackingId); if (!s) return err('NOT_FOUND', 'This submission no longer exists.');
      var m = thread(s, true); save(d);
      return { ok: true, trackingId: s.trackingId, name: s.name, status: s.status, messages: m, templates: TEMPLATES };
    },
    adm_sendMessage: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), s = findId(d, a.trackingId); if (!s) return err('NOT_FOUND', 'This submission no longer exists.');
      var text = String(a.text || '').trim().slice(0, 1000); if (!text) return err('EMPTY', 'Please write a message.');
      s.msgs.push({ from: 'admin', text: text, ts: Date.now(), read: false }); var m = thread(s, true); save(d); return { ok: true, messages: m };
    },
    adm_listCashback: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), q = String(a.q || '').toLowerCase(), f = a.filter || 'All';
      var all = d.subs.filter(function (s) { return s.reward; });
      var counts = { All: all.length, Pending: 0, Approved: 0, Processing: 0, Paid: 0 }, toPay = 0, paidTotal = 0, paidMonth = 0, now = new Date();
      all.forEach(function (s) {
        var r = s.reward; counts[r.status]++;
        if (r.status === 'Paid') { paidTotal += r.amount; var p = new Date(r.paidOn); if (p.getMonth() === now.getMonth() && p.getFullYear() === now.getFullYear()) paidMonth += r.amount; }
        if (r.status === 'Approved' || r.status === 'Processing') toPay += r.amount;
      });
      var rows = all.filter(function (s) { return (f === 'All' || s.reward.status === f) && (!q || s.trackingId.toLowerCase().indexOf(q) >= 0 || s.name.toLowerCase().indexOf(q) >= 0 || String(s.reward.upi).toLowerCase().indexOf(q) >= 0 || s.mobile.indexOf(q) >= 0); })
        .map(function (s) { var v = cbView(s); v.trackingId = s.trackingId; v.name = s.name; v.mobile = s.mobile; v.submissionStatus = s.status; return v; });
      return { ok: true, counts: counts, total: rows.length, page: 1, pages: 1, totals: { toPay: toPay, paidTotal: paidTotal, paidMonth: paidMonth }, rows: rows };
    },
    adm_rewardAction: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), s = findId(d, a.trackingId); if (!s) return err('NOT_FOUND', 'This submission no longer exists.');
      var r = s.reward; if (!r) return err('STATE', 'Approve the submission first.');
      if (a.expectedStatus && a.expectedStatus !== r.status) return err('CONFLICT', 'This reward was changed elsewhere.');
      if (r.status === 'Paid') { if (a.action !== 'save') return err('STATE', 'This reward is already paid.'); r.remarks = a.remarks || ''; save(d); return { ok: true, cashback: cbView(s) }; }
      var amount = a.amount === undefined || a.amount === '' ? r.amount : Number(a.amount);
      if (!(amount > 0) || amount > 100000) return err('AMOUNT', 'Enter a reward amount between ₹1 and ₹1,00,000.');
      var method = 'UPI', next = r.status, pd = null;
      if (a.action === 'approve') { if (r.status !== 'Pending') return err('STATE', 'Reward is already approved.'); next = 'Approved'; }
      if (a.action === 'processing') { if (r.status !== 'Approved') return err('STATE', 'Approve the reward first.'); next = 'Processing'; }
      if (a.action === 'paid') {
        if (r.status !== 'Approved' && r.status !== 'Processing') return err('STATE', 'Approve the reward first.');
        if (!r.upi) return err('UPI', 'The customer has not added a UPI ID yet. Send them a message, then mark it paid once they add it.');
        pd = a.paymentDate ? new Date(a.paymentDate + 'T12:00:00') : new Date();
        if (isNaN(pd.getTime()) || pd.getTime() > Date.now() + 86400000) return err('DATE', 'Payment date cannot be in the future.');
        next = 'Paid';
      }
      r.amount = amount; r.method = method; r.ref = a.reference || ''; r.remarks = a.remarks || ''; r.updated = Date.now();
      if (pd) r.paidOn = pd.getTime();
      if (next !== r.status) {
        var subTo = next === 'Processing' ? S.PROCESSING : next === 'Paid' ? S.PAID : null;
        s.hist.push({ action: 'Reward ' + next.toLowerCase() + ' (₹' + amount + ' via UPI)', prev: subTo ? s.status : '', next: subTo || '', ts: Date.now(), actor: 'admin', note: r.remarks });
        if (subTo) s.status = subTo;
        r.status = next;
      }
      save(d); return { ok: true, cashback: cbView(s) };
    },
    adm_exportCsv: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), cell = function (v) { v = String(v == null ? '' : v); if (/^[=+\-@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
      var lines = a.kind === 'cashback'
        ? [['Tracking ID', 'Reward Amount', 'Payment Method', 'Payment Status', 'Payment Date', 'UPI ID']].concat(d.subs.filter(function (s) { return s.reward; }).map(function (s) { var v = cbView(s); return [s.trackingId, v.amount, v.method, v.status, v.paymentDate, v.upi]; }))
        : [['Tracking ID', 'Name', 'Mobile', 'Marketplace', 'Order ID', 'Submission Date', 'Status']].concat(d.subs.map(function (s) { return [s.trackingId, s.name, s.mobile, s.marketplace, s.orderId, fmt(s.ts), s.status]; }));
      return { ok: true, csv: '﻿' + lines.map(function (l) { return l.map(cell).join(','); }).join('\r\n'), fileName: 'triva-demo-' + (a.kind || 'submissions') + '.csv' };
    },
    adm_listPhotos: function (a) {
      if (!auth(a)) return AUTH;
      var q = String(a.q || '').toLowerCase(), rows = [];
      load().subs.forEach(function (s) {
        if (a.marketplace && s.marketplace !== a.marketplace) return;
        if (a.promoOnly && !s.promo) return;
        if (q && s.trackingId.toLowerCase().indexOf(q) < 0 && s.orderId.toLowerCase().indexOf(q) < 0) return;
        s.photos.forEach(function (p) {
          if (a.kind === 'product' && p.type !== 'Product Photo') return;
          if (a.kind === 'screenshot' && p.type !== 'Review Screenshot') return;
          rows.push({ uploadId: p.id, trackingId: s.trackingId, name: p.name, type: p.type, marketplace: s.marketplace, orderId: s.orderId, promo: s.promo, uploadedAt: fmt(s.ts), sizeKb: p.kb, driveUrl: '#demo-no-drive' });
        });
      });
      var page = Math.max(1, a.page || 1), pages = Math.max(1, Math.ceil(rows.length / 48));
      return { ok: true, total: rows.length, page: page, pages: pages, rows: rows.slice((page - 1) * 48, page * 48) };
    },
    adm_deleteImage: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), hit = null;
      d.subs.forEach(function (s) { s.photos.forEach(function (p, i) { if (p.id === a.uploadId) hit = { s: s, i: i, p: p }; }); });
      if (!hit) return err('NOT_FOUND', 'Photo not found or already deleted.');
      hit.s.photos.splice(hit.i, 1);
      if (hit.p.type === 'Review Screenshot') hit.s.shots = Math.max(0, hit.s.shots - 1);
      hit.s.hist.push({ action: 'Image deleted: ' + hit.p.name, prev: '', next: '', ts: Date.now(), actor: 'admin', note: 'Permanently deleted' });
      d.deletions.unshift({ ts: Date.now(), trackingId: hit.s.trackingId, what: 'Image (' + hit.p.name + ')', files: 1, by: 'admin', note: 'deleted' });
      save(d); return { ok: true, result: 'deleted' };
    },
    adm_deleteRecord: function (a) {
      if (!auth(a)) return AUTH;
      if (String(a.confirm || '').toUpperCase() !== String(a.trackingId || '').toUpperCase()) return err('CONFIRM', 'Type the Tracking ID exactly to confirm.');
      var d = load(), s = findId(d, a.trackingId); if (!s) return err('NOT_FOUND', 'This submission no longer exists.');
      d.subs = d.subs.filter(function (x) { return x !== s; });
      d.deletions.unshift({ ts: Date.now(), trackingId: s.trackingId, what: 'Complete record', files: s.photos.length, by: 'admin', note: 'deleted' });
      save(d); return { ok: true, filesDeleted: s.photos.length, mode: 'deleted' };
    },
    adm_storage: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), n = 0, kb = 0; d.subs.forEach(function (s) { s.photos.forEach(function (p) { n++; kb += p.kb || 0; }); });
      d.retention = d.retention || { rejectedDays: 0, paidDays: 0 };
      return { ok: true, storage: { used: 3.4e9, limit: 16106127360 }, photoCount: n, photoKb: kb, retention: d.retention, dueCount: due(d).length,
        log: d.deletions.map(function (l) { return { at: fmt(l.ts, true), trackingId: l.trackingId, what: l.what, files: l.files, by: l.by, note: l.note }; }) };
    },
    adm_saveRetention: function (a) {
      if (!auth(a)) return AUTH;
      var r = parseInt(a.rejectedDays, 10), p = parseInt(a.paidDays, 10);
      if (isNaN(r) || isNaN(p) || r < 0 || p < 0 || r > 3650 || p > 3650) return err('DAYS', 'Days must be between 0 (off) and 3650.');
      var d = load(); d.retention = { rejectedDays: r, paidDays: p }; save(d); return { ok: true, dueCount: due(d).length };
    },
    adm_runRetention: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(), list = due(d);
      list.forEach(function (s) {
        d.deletions.unshift({ ts: Date.now(), trackingId: s.trackingId, what: 'Photos (retention rule)', files: s.photos.length, by: 'rule', note: s.status });
        s.photos = []; s.shots = 0;
      });
      save(d); return { ok: true, result: { processed: list.length, remaining: 0 } };
    },
    adm_listActivity: function (a) {
      if (!auth(a)) return AUTH;
      var q = String(a.q || '').toLowerCase(), rows = [];
      load().subs.forEach(function (s) { s.hist.forEach(function (h) { rows.push({ ts: h.ts, trackingId: s.trackingId, action: h.action, prev: h.prev, next: h.next, actor: h.actor, note: h.note }); }); });
      rows = rows.filter(function (r) { return !q || r.trackingId.toLowerCase().indexOf(q) >= 0 || r.action.toLowerCase().indexOf(q) >= 0 || r.actor === q; })
        .sort(function (x, y) { return y.ts - x.ts; });
      var page = Math.max(1, a.page || 1), pages = Math.max(1, Math.ceil(rows.length / 50));
      return { ok: true, total: rows.length, page: page, pages: pages, rows: rows.slice((page - 1) * 50, page * 50).map(function (r) { r.at = fmt(r.ts, true); return r; }) };
    },
    adm_getSettings: function (a) {
      if (!auth(a)) return AUTH;
      var v = load().settings || {};
      var spec = [['ACCEPTING_SUBMISSIONS', 'bool', 'Accept new submissions', 'TRUE'], ['REVIEW_TIME_TEXT', 'text', 'Review time shown to customers', '2-3 days'],
        ['CONTACT_TEXT', 'text', 'Contact line on customer pages', ''], ['REWARD_AMOUNT', 'int', 'Default reward (₹)', '50'],
        ['MAX_PRODUCT_PHOTOS', 'int', 'Product photos per submission', '5'], ['MAX_SCREENSHOTS', 'int', 'Review screenshots (0 hides it)', '1'],
        ['MAX_EXTRA_PHOTOS', 'int', 'Extra photos after info request', '5'], ['MAX_SUBMISSIONS_PER_MOBILE_PER_DAY', 'int', 'Submissions per mobile per day', '3'],
        ['REPLY_TEMPLATES', 'text', 'Quick replies (one per line)', TEMPLATES.join('\n')], ['PUBLIC_URL', 'url', 'Public website address (optional)', '']];
      var out = {}; spec.forEach(function (x) { out[x[0]] = { type: x[1], label: x[2], value: v[x[0]] != null ? v[x[0]] : x[3] }; });
      return { ok: true, settings: out };
    },
    adm_saveSettings: function (a) {
      if (!auth(a)) return AUTH;
      var d = load(); d.settings = d.settings || {};
      Object.keys(a.values || {}).forEach(function (k) { d.settings[k] = typeof a.values[k] === 'boolean' ? (a.values[k] ? 'TRUE' : 'FALSE') : String(a.values[k]); });
      save(d); return { ok: true };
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
