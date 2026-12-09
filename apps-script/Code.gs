/**
 * TRIVA SOLUTION – Customer Feedback, Photo Submission & Cashback Portal
 * ---------------------------------------------------------------------
 * Phase 1: customer portal, photo uploads, submission, basic tracking page.
 *
 * Backend : Google Apps Script (this file)
 * Database: Google Sheets (created by setup())
 * Storage : Google Drive  (folder "Triva Customer Feedback", private)
 *
 * FIRST RUN: select the function `setup` in the editor toolbar and click Run.
 */

/* =====================================================================
 * 1. CONSTANTS
 * ===================================================================== */

var APP = {
  NAME: 'Triva Solution',
  ROOT_FOLDER_NAME: 'Triva Customer Feedback',
  DRAFTS_FOLDER_NAME: '_drafts (temporary uploads)',
  TIMEZONE: 'Asia/Kolkata',
  ID_PREFIX: 'TRV',
  SHEETS: {
    CUSTOMERS: 'Customers',
    UPLOADS: 'Uploads',
    CONVERSATIONS: 'Conversations',
    CASHBACK: 'Cashback',
    ACTIVITY: 'Activity Logs',
    SETTINGS: 'Settings',
    DELETIONS: 'Deletion Log'
  },
  STATUS: {
    RECEIVED: 'Submission Received',
    VERIFYING: 'Under Verification',
    APPROVED: 'Approved',
    REJECTED: 'Rejected',
    PROCESSING: 'Reward Processing',
    PAID: 'Reward Paid'
  },
  MARKETPLACES: ['Meesho', 'Flipkart', 'Other'],
  ALLOWED_MIME: ['image/jpeg', 'image/png', 'image/webp'],
  KINDS: { product: 'Product Photo', screenshot: 'Review Screenshot' }
};

var HEADERS = {
  'Customers': ['Customer ID', 'Tracking ID', 'Name', 'Mobile', 'Marketplace', 'Order ID',
    'Submission Date', 'Status', 'Token', 'Marketplace Other', 'Feedback', 'Data Consent',
    'Promo Consent', 'Product Photos', 'Screenshots', 'Last Updated', 'Rejection Reason',
    'Info Request', 'Admin Notes', 'Order Key'],
  'Uploads': ['Upload ID', 'Tracking ID', 'Drive File ID', 'File Name', 'File Type',
    'Upload Date', 'MIME Type', 'Size (KB)', 'Status'],
  'Conversations': ['Message ID', 'Tracking ID', 'Sender', 'Message', 'Timestamp', 'Read Status'],
  'Cashback': ['Tracking ID', 'Reward Amount', 'Payment Method', 'Payment Reference',
    'Payment Status', 'Payment Date', 'UPI ID', 'Remarks', 'Last Updated', 'UPI Name'],
  'Activity Logs': ['Activity ID', 'Tracking ID', 'Admin Action', 'Previous Status',
    'New Status', 'Timestamp', 'Actor', 'Note'],
  'Settings': ['Key', 'Value', 'Description'],
  'Deletion Log': ['Deletion ID', 'Timestamp', 'Tracking ID', 'What', 'Files Deleted', 'By', 'Note']
};

/** Column numbers (1-based) by sheet and header, e.g. COL['Customers']['Status'] */
var COL = (function () {
  var out = {};
  Object.keys(HEADERS).forEach(function (sheet) {
    out[sheet] = {};
    HEADERS[sheet].forEach(function (h, i) { out[sheet][h] = i + 1; });
  });
  return out;
})();

var DEFAULT_SETTINGS = [
  ['ACCEPTING_SUBMISSIONS', 'TRUE', 'Set to FALSE to pause new customer submissions.'],
  ['REVIEW_TIME_TEXT', '2-3 days', 'How long checking usually takes. Shown to customers.'],
  ['MAX_PRODUCT_PHOTOS', '5', 'Maximum product photos per submission.'],
  ['MAX_SCREENSHOTS', '1', 'Maximum review screenshots per submission (0 hides the screenshot section).'],
  ['MAX_ORIGINAL_MB', '15', 'Largest photo a customer may pick, before it is shrunk in the browser.'],
  ['IMAGE_MAX_PX', '1600', 'Longest side of a photo after shrinking in the browser.'],
  ['MAX_UPLOAD_KB', '2500', 'Largest single photo the server accepts after shrinking.'],
  ['MAX_SUBMISSIONS_PER_MOBILE_PER_DAY', '3', 'Spam guard: submissions allowed per mobile number in 24 hours.'],
  ['DRAFT_EXPIRY_HOURS', '24', 'Unsubmitted uploads older than this are removed by the nightly clean-up.'],
  ['CONTACT_TEXT', '', 'Optional line shown at the bottom of customer pages, e.g. an email address.'],
  ['REWARD_AMOUNT', '50', 'Default thank-you reward in rupees, filled in when a submission is approved.'],
  ['MAX_EXTRA_PHOTOS', '5', 'Photos a customer may add later, when you request more information.'],
  ['RETENTION_REJECTED_DAYS', '0', 'Delete photos of Rejected submissions after this many days (0 = off).'],
  ['RETENTION_PAID_DAYS', '0', 'Delete photos of Reward Paid submissions after this many days (0 = off).'],
  ['REPLY_TEMPLATES', 'Thank you! We are checking your photos.\nPlease add a clearer photo of the product.\nYour reward has been sent. Thank you!', 'Quick replies for the admin, one per line.'],
  ['PUBLIC_URL', '', 'Optional. Your website address (e.g. https://trivafeedback.in/). Tracking links use it. Leave empty to detect automatically.']
];

var MSG = {
  BUSY: "We're a bit busy right now. Please try again in a minute.",
  TOO_MANY: 'Too many tries. Please wait 15 minutes and try again.',
  NOT_FOUND: "We couldn't find a submission with these details.",
  SERVER: 'Something went wrong on our side. Please try again.',
  EXPIRED: 'Your session expired. Please start again from the first step.'
};

/* =====================================================================
 * 2. SETUP (run once from the editor)
 * ===================================================================== */

/**
 * Creates the database sheets, default settings, Drive folders and the
 * nightly clean-up trigger. Safe to run again: it only adds what is missing.
 */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var ss = null;
  var existingId = props.getProperty('DB_ID');
  if (existingId) {
    try { ss = SpreadsheetApp.openById(existingId); } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.getActiveSpreadsheet();          // script bound to a Sheet
    if (!ss) ss = SpreadsheetApp.create('Triva Solution Database'); // standalone script
    props.setProperty('DB_ID', ss.getId());
  }

  Object.keys(HEADERS).forEach(function (name) { ensureSheet_(ss, name, HEADERS[name]); });

  // Default settings: add only keys that are missing, never overwrite your edits.
  var settingsSheet = ss.getSheetByName(APP.SHEETS.SETTINGS);
  var existing = {};
  if (settingsSheet.getLastRow() > 1) {
    settingsSheet.getRange(2, 1, settingsSheet.getLastRow() - 1, 1).getValues()
      .forEach(function (r) { existing[String(r[0])] = true; });
  }
  DEFAULT_SETTINGS.forEach(function (row) {
    if (!existing[row[0]]) settingsSheet.appendRow([row[0], txt_(row[1]), row[2]]);
  });

  // Remove the empty default sheet if present.
  var blank = ss.getSheetByName('Sheet1');
  if (blank && ss.getSheets().length > 1 && blank.getLastRow() === 0) ss.deleteSheet(blank);

  var root = getRootFolder_();
  getDraftsFolder_();
  ensureDailyTrigger_('cleanupDrafts', 2);
  CacheService.getScriptCache().remove('settings_v1');
  var code = ensureSetupCode_();

  var msg = 'Setup complete.\n' +
    'Database: ' + ss.getUrl() + '\n' +
    'Drive folder: ' + root.getUrl() + '\n' +
    (code ? 'ADMIN SETUP CODE: ' + code + '  (enter it on the admin page to create your password)\n' : 'Admin password is already set.\n') +
    'Next: Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).';
  Logger.log(msg);
  return msg;
}

function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold').setBackground('#0F1E3D').setFontColor('#FFFFFF');
    sh.setFrozenRows(1);
  }
  return sh;
}

function ensureDailyTrigger_(fnName, hour) {
  var exists = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === fnName;
  });
  if (!exists) {
    ScriptApp.newTrigger(fnName).timeBased().everyDays(1).atHour(hour)
      .inTimezone(APP.TIMEZONE).create();
  }
}

/* =====================================================================
 * 3. WEB APP ENTRY
 * ===================================================================== */

/**
 * Routes:
 *   /exec               -> customer portal (Index.html)
 *   /exec?t=<token>     -> that customer's tracking page
 *   /exec?view=track    -> tracking lookup (Tracking ID + mobile)
 */
function doGet(e) {
  var p = (e && e.parameter) || {};
  var s = getSettingsSafe_();
  var boot = {
    appUrl: getAppUrl_(),
    reviewTime: s.REVIEW_TIME_TEXT,
    contact: s.CONTACT_TEXT,
    accepting: isTrue_(s.ACCEPTING_SUBMISSIONS),
    limits: {
      maxProduct: toInt_(s.MAX_PRODUCT_PHOTOS, 5),
      maxShots: toInt_(s.MAX_SCREENSHOTS, 1),
      maxOriginalMb: toInt_(s.MAX_ORIGINAL_MB, 15),
      imageMaxPx: toInt_(s.IMAGE_MAX_PX, 1600),
      maxUploadKb: toInt_(s.MAX_UPLOAD_KB, 2500)
    }
  };

  var page = 'Index';
  if (p.view === 'admin') {
    page = 'Admin';
    boot.mode = 'admin';
  } else if (p.t) {
    page = 'CustomerTracking';
    boot.mode = 'token';
    boot.token = isToken_(p.t) ? p.t : '';
  } else if (p.view === 'track') {
    page = 'CustomerTracking';
    boot.mode = 'lookup';
  }

  var tpl;
  try {
    tpl = HtmlService.createTemplateFromFile(page);
  } catch (err) {
    // Only Code.gs is in this project: the pages are served from GitHub Pages.
    return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">Triva Solution API is running.</p>')
      .setTitle('Triva Solution');
  }
  tpl.bootJson = JSON.stringify(boot).replace(/</g, '\\u003c');
  return tpl.evaluate()
    .setTitle('Triva Solution')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/** Used by templates: <?!= include('CSS'); ?> */
function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/* =====================================================================
 * 4. CUSTOMER API (called from the browser with google.script.run)
 *    Every function re-validates its input; nothing trusts the browser.
 * ===================================================================== */

/**
 * Step 1 "Continue": validates details, checks for an existing submission
 * for the same order, and opens a temporary upload folder (a "draft").
 */
function api_checkDetails(input) {
  return safe_(function () {
    var s = getSettings_();
    if (!isTrue_(s.ACCEPTING_SUBMISSIONS)) {
      throw userError_('PAUSED', 'We are not accepting new submissions right now. Please try again later.');
    }
    input = input || {};
    var d = validateDetails_(input);
    rateLimit_('draft_m_' + d.mobile, 10, 3600, MSG.TOO_MANY);
    rateLimit_('draft_global', 300, 600, MSG.BUSY);

    var existing = findCustomerBy_('Order Key', d.orderKey);
    if (existing) return duplicateResponse_(existing, d.mobile);

    var subs = toInt_(CacheService.getScriptCache().get('sub_m_' + d.mobile), 0);
    if (subs >= toInt_(s.MAX_SUBMISSIONS_PER_MOBILE_PER_DAY, 3)) {
      throw userError_('LIMIT', 'This mobile number has reached today\'s submission limit. Please try again tomorrow.');
    }

    // Re-use the draft if the customer went back to edit their details.
    var draftId = null;
    if (input.draftId && isDraftId_(input.draftId)) {
      try { getDraftFolder_(input.draftId); draftId = input.draftId; } catch (e) { draftId = null; }
    }
    if (!draftId) draftId = newDraft_();
    return { ok: true, draftId: draftId };
  });
}

/**
 * Step 2: one call per photo. The browser has already shrunk the image.
 * req = { draftId, kind: 'product'|'screenshot', mimeType, data: base64 }
 * Returns an opaque key (never a Drive file ID).
 */
function api_uploadPhoto(req) {
  return safe_(function () {
    req = req || {};
    var s = getSettings_();
    var folder = getDraftFolder_(req.draftId);
    var kind = String(req.kind || '');
    if (!APP.KINDS.hasOwnProperty(kind)) throw userError_('KIND', 'Unknown photo type.');
    var mime = String(req.mimeType || '').toLowerCase();
    if (APP.ALLOWED_MIME.indexOf(mime) < 0) throw userError_('TYPE', 'Please choose a JPG, PNG or WEBP photo.');

    var maxBytes = toInt_(s.MAX_UPLOAD_KB, 2500) * 1024;
    if (typeof req.data !== 'string' || req.data.length === 0) throw userError_('EMPTY', 'This photo is empty. Please choose another.');
    if (req.data.length > Math.ceil(maxBytes * 4 / 3) + 8) throw userError_('SIZE', 'This photo is too large. Please choose a smaller one.');

    var bytes;
    try { bytes = Utilities.base64Decode(req.data); } catch (e) { throw userError_('TYPE', 'This file could not be read. Please choose another photo.'); }
    if (bytes.length > maxBytes) throw userError_('SIZE', 'This photo is too large. Please choose a smaller one.');
    if (!magicMatches_(bytes, mime)) throw userError_('TYPE', 'This file is not a valid photo. Please choose a JPG or PNG.');

    rateLimit_('upl_' + req.draftId, 40, 21600, 'Too many uploads. Please refresh the page and start again.');

    var files = listDraftFiles_(folder);
    var count = files.filter(function (f) { return f.kind === kind; }).length;
    var max = kind === 'product' ? toInt_(s.MAX_PRODUCT_PHOTOS, 5) : toInt_(s.MAX_SCREENSHOTS, 1);
    if (count >= max) {
      throw userError_('LIMIT', kind === 'product'
        ? 'You can add up to ' + max + ' product photos.'
        : 'You can add up to ' + max + ' review screenshot' + (max === 1 ? '.' : 's.'));
    }

    var key = uuidHex_().slice(0, 16);
    var blob = Utilities.newBlob(bytes, mime, kind + '_' + key + '.' + extFor_(mime));
    var file = folder.createFile(blob);
    file.setDescription(JSON.stringify({ kind: kind, key: key, at: Date.now(), size: bytes.length }));
    return { ok: true, key: key };
  });
}

/** Removes a photo the customer deleted before submitting. req = { draftId, key } */
function api_removePhoto(req) {
  return safe_(function () {
    req = req || {};
    if (!/^[a-f0-9]{16}$/.test(String(req.key || ''))) return { ok: true };
    var folder = getDraftFolder_(req.draftId);
    listDraftFiles_(folder).forEach(function (f) {
      if (f.key === req.key) f.file.setTrashed(true);
    });
    return { ok: true };
  });
}

/**
 * Step 3 "Submit": validates everything again, creates the Tracking ID and
 * secret token, moves photos into the submission folder and writes the rows.
 */
function api_submit(req) {
  return safe_(function () {
    req = req || {};
    var s = getSettings_();
    if (!isTrue_(s.ACCEPTING_SUBMISSIONS)) {
      throw userError_('PAUSED', 'We are not accepting new submissions right now. Please try again later.');
    }
    if (req.website) throw userError_('SPAM', MSG.SERVER);   // hidden honeypot field filled = bot
    var d = validateDetails_(req);
    if (req.consentData !== true) throw userError_('CONSENT', 'Please tick the box to agree before submitting.');
    var feedback = cleanText_(req.feedback, 1000);
    var promo = req.consentPromo === true;

    // A retry after a lost network response lands here: answer with the existing
    // submission (same mobile only) instead of "session expired".
    var already = findCustomerBy_('Order Key', d.orderKey);
    if (already) return duplicateResponse_(already, d.mobile);

    var folder = getDraftFolder_(req.draftId);
    var meta = parseJson_(folder.getDescription());
    if (meta.created && Date.now() - meta.created < 8000) {
      throw userError_('TOO_FAST', 'Please check your photos and tap Submit again.');
    }

    var files = listDraftFiles_(folder).sort(function (a, b) { return a.at - b.at; });
    var products = files.filter(function (f) { return f.kind === 'product'; });
    var shots = files.filter(function (f) { return f.kind === 'screenshot'; });
    if (!products.length) throw userError_('NO_PHOTO', 'Please add at least one product photo.');
    if (products.length > toInt_(s.MAX_PRODUCT_PHOTOS, 5) || shots.length > toInt_(s.MAX_SCREENSHOTS, 1)) {
      throw userError_('LIMIT', 'Too many photos. Please remove some and try again.');
    }

    var cache = CacheService.getScriptCache();
    var subs = toInt_(cache.get('sub_m_' + d.mobile), 0);
    if (subs >= toInt_(s.MAX_SUBMISSIONS_PER_MOBILE_PER_DAY, 3)) {
      throw userError_('LIMIT', 'This mobile number has reached today\'s submission limit. Please try again tomorrow.');
    }

    var now = new Date();
    var trackingId, token, targetFolder;
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(25000)) throw userError_('BUSY', MSG.BUSY);
    try {
      var existing = findCustomerBy_('Order Key', d.orderKey);
      if (existing) return duplicateResponse_(existing, d.mobile);

      trackingId = nextTrackingId_(now);
      token = uuidHex_() + uuidHex_();
      targetFolder = getMonthFolder_(now).createFolder(trackingId);

      getSheet_(APP.SHEETS.CUSTOMERS).appendRow([
        txt_('CUS-' + uuidHex_().slice(0, 10).toUpperCase()),
        txt_(trackingId), txt_(d.name), txt_(d.mobile), txt_(d.marketplace), txt_(d.orderId),
        now, txt_(APP.STATUS.RECEIVED), txt_(token), txt_(d.other), txt_(feedback),
        txt_('Yes'), txt_(promo ? 'Yes' : 'No'), products.length, shots.length, now,
        '', '', '', txt_(d.orderKey)
      ]);
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }

    // Move photos out of the draft into TRV folder (outside the lock: slower Drive work).
    var uploadsSheet = getSheet_(APP.SHEETS.UPLOADS);
    var place = function (list, baseName, kindLabel) {
      list.forEach(function (f, i) {
        var mime = f.file.getMimeType();
        var name = baseName + (list.length > 1 || kindLabel === APP.KINDS.product ? '_' + (i + 1) : '') + '.' + extFor_(mime);
        f.file.setName(name);
        f.file.setDescription('');
        f.file.moveTo(targetFolder);
        uploadsSheet.appendRow([
          txt_('UPL-' + uuidHex_().slice(0, 10).toUpperCase()), txt_(trackingId), txt_(f.file.getId()),
          txt_(name), txt_(kindLabel), now, txt_(mime), Math.round((f.size || f.file.getSize()) / 1024), txt_('Active')
        ]);
      });
    };
    place(products, 'Product_Photo', APP.KINDS.product);
    place(shots, 'Review_Screenshot', APP.KINDS.screenshot);

    logActivity_(trackingId, 'Submission created by customer', '', APP.STATUS.RECEIVED, 'customer', '');
    folder.setTrashed(true);
    cache.remove('draft_' + req.draftId);
    cache.put('sub_m_' + d.mobile, String(subs + 1), 86400);

    return {
      ok: true,
      trackingId: trackingId,
      trackUrl: trackUrl_(token),
      reviewTime: s.REVIEW_TIME_TEXT
    };
  });
}

/** Tracking page data for a secret token. */
function api_getTracking(token) {
  return safe_(function () {
    if (!isToken_(token)) throw userError_('NOT_FOUND', MSG.NOT_FOUND);
    rateLimit_('track_global', 900, 60, MSG.BUSY);
    var c = findCustomerBy_('Token', token);
    if (!c) throw userError_('NOT_FOUND', MSG.NOT_FOUND);
    return { ok: true, data: publicView_(c, true) };
  });
}

/**
 * "Track Existing Submission": req = { trackingId, mobile }
 * or (duplicate check) req = { marketplace, orderId, mobile }.
 * Returns the tracking data plus the private link, only when the mobile matches.
 */
function api_lookup(req) {
  return safe_(function () {
    req = req || {};
    var mobile = normaliseMobile_(req.mobile);
    if (!/^[6-9]\d{9}$/.test(mobile)) throw userError_('MOBILE', 'Please enter a valid 10-digit mobile number.');

    var field, value;
    if (req.trackingId) {
      value = String(req.trackingId).trim().toUpperCase();
      if (!/^TRV-\d{4}-\d{5,}$/.test(value)) throw userError_('TRACKING_ID', 'Please enter a Tracking ID like TRV-2026-00123.');
      field = 'Tracking ID';
    } else {
      var d = validateDetails_({ marketplace: req.marketplace, marketplaceOther: 'x', orderId: req.orderId, mobile: mobile });
      value = d.orderKey;
      field = 'Order Key';
    }
    rateLimit_('lk_' + value, 5, 900, MSG.TOO_MANY);
    rateLimit_('lk_m_' + mobile, 10, 900, MSG.TOO_MANY);
    rateLimit_('lk_global', 300, 600, MSG.BUSY);

    var c = findCustomerBy_(field, value);
    if (!c || c['Mobile'] !== mobile) throw userError_('NOT_FOUND', MSG.NOT_FOUND);
    return { ok: true, data: publicView_(c), trackUrl: trackUrl_(c['Token']) };
  });
}

/* =====================================================================
 * 5. CUSTOMER-SAFE VIEW
 * ===================================================================== */

/** Only fields a customer may see about their own submission. */
function publicView_(c, markRead) {
  var s = getSettingsSafe_();
  var status = c['Status'];
  var trackingId = c['Tracking ID'];

  var history = findRowsBy_(APP.SHEETS.ACTIVITY, 'Tracking ID', trackingId)
    .filter(function (r) { return r['New Status']; })
    .map(function (r) { return { status: r['New Status'], at: fmtDate_(r['Timestamp'], true), ts: toTime_(r['Timestamp']) }; })
    .sort(function (a, b) { return b.ts - a.ts; })
    .map(function (h) { return { status: h.status, at: h.at }; });

  var reward = null;
  var cb = findRowsBy_(APP.SHEETS.CASHBACK, 'Tracking ID', trackingId)[0];
  if (cb) {
    var ref = String(cb['Payment Reference'] || '');
    var upi = String(cb['UPI ID'] || '');
    reward = {
      status: cb['Payment Status'] || '',
      amount: cb['Reward Amount'] === '' ? null : Number(cb['Reward Amount']),
      paidOn: cb['Payment Date'] ? fmtDate_(cb['Payment Date'], false) : '',
      refLast4: ref ? ref.slice(-4) : '',
      upiMasked: upi ? maskUpi_(upi) : '',
      canEditUpi: cb['Payment Status'] !== 'Paid' && cb['Payment Status'] !== 'Processing'
    };
  }

  var messages = findRowsBy_(APP.SHEETS.CONVERSATIONS, 'Tracking ID', trackingId)
    .sort(function (a, b) { return (toTime_(a['Timestamp']) - toTime_(b['Timestamp'])) || (a._row - b._row); });
  if (markRead) {
    var conv = getSheet_(APP.SHEETS.CONVERSATIONS);
    messages.forEach(function (m) {
      if (m['Sender'] === 'Admin' && m['Read Status'] === 'Unread') conv.getRange(m._row, COL['Conversations']['Read Status']).setValue(txt_('Read'));
    });
  }
  var extraUsed = findRowsBy_(APP.SHEETS.UPLOADS, 'Tracking ID', trackingId)
    .filter(function (u) { return String(u['File Name']).indexOf('Extra_Photo') === 0; }).length;

  var mobile = String(c['Mobile'] || '');
  return {
    trackingId: trackingId,
    marketplace: c['Marketplace'] === 'Other' && c['Marketplace Other'] ? c['Marketplace Other'] : c['Marketplace'],
    orderId: c['Order ID'],
    submittedAt: fmtDate_(c['Submission Date'], false),
    status: status,
    rejectionReason: status === APP.STATUS.REJECTED ? String(c['Rejection Reason'] || '') : '',
    infoRequest: status === APP.STATUS.VERIFYING ? String(c['Info Request'] || '') : '',
    productPhotos: toInt_(c['Product Photos'], 0),
    screenshots: toInt_(c['Screenshots'], 0),
    mobileMasked: mobile ? '••••••' + mobile.slice(-4) : '',
    reward: reward,
    history: history,
    reviewTime: s.REVIEW_TIME_TEXT,
    messages: messages.map(function (m) {
      return { from: m['Sender'] === 'Admin' ? 'admin' : 'customer', text: m['Message'], at: fmtDate_(m['Timestamp'], true) };
    }),
    canReply: true,
    resubmitAllowed: status === APP.STATUS.REJECTED && String(c['Order Key']).indexOf('#R') > 0,
    canAddPhotos: status === APP.STATUS.VERIFYING && !!c['Info Request'] && extraUsed < toInt_(s.MAX_EXTRA_PHOTOS, 5),
    extraPhotosLeft: Math.max(0, toInt_(s.MAX_EXTRA_PHOTOS, 5) - extraUsed),
    rewardAmountDefault: toInt_(s.REWARD_AMOUNT, 0)
  };
}

function duplicateResponse_(existing, mobile) {
  if (existing['Mobile'] === mobile) {
    return {
      ok: false, code: 'DUPLICATE', canTrack: true,
      trackingId: existing['Tracking ID'], trackUrl: trackUrl_(existing['Token']),
      message: 'This order already has a submission.'
    };
  }
  return {
    ok: false, code: 'DUPLICATE', canTrack: false,
    message: 'This order was already submitted with a different mobile number. If this is a mistake, please contact us.'
  };
}

/* =====================================================================
 * 6. VALIDATION
 * ===================================================================== */

function validateDetails_(input) {
  var marketplace = String(input.marketplace || '');
  if (APP.MARKETPLACES.indexOf(marketplace) < 0) throw userError_('MARKETPLACE', 'Please choose where you bought from.');
  var other = '';
  if (marketplace === 'Other') {
    other = cleanText_(input.marketplaceOther, 40);
    if (!other) throw userError_('MARKETPLACE_OTHER', 'Please tell us where you bought from.');
  }
  var orderId = String(input.orderId || '').toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9-]{6,30}$/.test(orderId)) throw userError_('ORDER', 'Please enter a valid order ID (6 to 30 letters or numbers).');
  var mobile = normaliseMobile_(input.mobile);
  if (!/^[6-9]\d{9}$/.test(mobile)) throw userError_('MOBILE', 'Please enter a valid 10-digit mobile number.');
  var name = cleanText_(input.name, 60);
  return {
    marketplace: marketplace, other: other, orderId: orderId, mobile: mobile, name: name,
    orderKey: marketplace.toUpperCase() + '|' + orderId
  };
}

function normaliseMobile_(v) {
  var m = String(v || '').replace(/\D/g, '');
  if (m.length === 12 && m.indexOf('91') === 0) m = m.slice(2);
  if (m.length === 11 && m.charAt(0) === '0') m = m.slice(1);
  return m;
}

function cleanText_(v, max) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim().slice(0, max);
}

/** Checks the file's first bytes really are the image type it claims to be. */
function magicMatches_(bytes, mime) {
  var b = function (i) { return bytes[i] & 0xff; };
  if (bytes.length < 12) return false;
  if (mime === 'image/jpeg') return b(0) === 0xFF && b(1) === 0xD8 && b(2) === 0xFF;
  if (mime === 'image/png') return b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4E && b(3) === 0x47;
  if (mime === 'image/webp') {
    return b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 &&
      b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50;
  }
  return false;
}

function isToken_(t) { return /^[a-f0-9]{64}$/.test(String(t || '')); }
function isDraftId_(t) { return /^[a-f0-9]{32}$/.test(String(t || '')); }

/* =====================================================================
 * 7. DRIVE: folders, drafts, clean-up
 * ===================================================================== */

function getRootFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('ROOT_FOLDER_ID');
  if (id) {
    try {
      var f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) { /* recreate below */ }
  }
  var folder = DriveApp.createFolder(APP.ROOT_FOLDER_NAME);
  props.setProperty('ROOT_FOLDER_ID', folder.getId());
  return folder;
}

function getDraftsFolder_() {
  return getChildFolderCached_(getRootFolder_(), APP.DRAFTS_FOLDER_NAME, 'DRAFTS_FOLDER_ID');
}

/** Year / Month folder, e.g. "2026/December". Called inside the script lock. */
function getMonthFolder_(date) {
  var year = Utilities.formatDate(date, APP.TIMEZONE, 'yyyy');
  var month = Utilities.formatDate(date, APP.TIMEZONE, 'MMMM');
  var yearFolder = getChildFolderCached_(getRootFolder_(), year, 'FOLDER_' + year);
  return getChildFolderCached_(yearFolder, month, 'FOLDER_' + year + '_' + month);
}

function getChildFolderCached_(parent, name, propKey) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(propKey);
  if (id) {
    try {
      var f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) { /* fall through */ }
  }
  var it = parent.getFoldersByName(name);
  var folder = it.hasNext() ? it.next() : parent.createFolder(name);
  props.setProperty(propKey, folder.getId());
  return folder;
}

function newDraft_() {
  var id = uuidHex_();
  var folder = getDraftsFolder_().createFolder(id);
  folder.setDescription(JSON.stringify({ created: Date.now() }));
  CacheService.getScriptCache().put('draft_' + id, folder.getId(), 21600);
  return id;
}

function getDraftFolder_(draftId) {
  if (!isDraftId_(draftId)) throw userError_('DRAFT_EXPIRED', MSG.EXPIRED);
  var cache = CacheService.getScriptCache();
  var folder = null;
  var cachedId = cache.get('draft_' + draftId);
  if (cachedId) {
    try { folder = DriveApp.getFolderById(cachedId); } catch (e) { folder = null; }
  }
  if (!folder) {
    var it = getDraftsFolder_().getFoldersByName(draftId);
    folder = it.hasNext() ? it.next() : null;
    if (folder) cache.put('draft_' + draftId, folder.getId(), 21600);
  }
  if (!folder || folder.isTrashed()) throw userError_('DRAFT_EXPIRED', MSG.EXPIRED);
  return folder;
}

function listDraftFiles_(folder) {
  var out = [];
  var it = folder.getFiles();
  while (it.hasNext()) {
    var file = it.next();
    if (file.isTrashed()) continue;
    var m = parseJson_(file.getDescription());
    if (!m.kind || !m.key) continue;
    out.push({ file: file, kind: m.kind, key: m.key, at: m.at || 0, size: m.size || 0 });
  }
  return out;
}

/**
 * Nightly (2 AM) clean-up of uploads that were never submitted.
 * Draft folders are moved to Drive trash, which Google empties after 30 days.
 */
function cleanupDrafts() {
  var started = Date.now();
  var hours = toInt_(getSettingsSafe_().DRAFT_EXPIRY_HOURS, 24);
  var cutoff = Date.now() - hours * 3600 * 1000;
  var it = getDraftsFolder_().getFolders();
  var removed = 0;
  while (it.hasNext() && Date.now() - started < 4 * 60 * 1000) {
    var f = it.next();
    var meta = parseJson_(f.getDescription());
    var created = meta.created || f.getDateCreated().getTime();
    if (created < cutoff) { f.setTrashed(true); removed++; }
  }
  Logger.log('cleanupDrafts removed ' + removed + ' expired drafts');
  try { runRetention_(started); } catch (e) { console.error('retention failed: ' + e); }
  return removed;
}

/* =====================================================================
 * 8. SHEETS helpers
 * ===================================================================== */

function getDb_() {
  var id = PropertiesService.getScriptProperties().getProperty('DB_ID');
  if (!id) throw new Error('Database not set up. Run setup() from the Apps Script editor first.');
  return SpreadsheetApp.openById(id);
}

function getSheet_(name) {
  var sh = getDb_().getSheetByName(name);
  if (!sh) throw new Error('Missing sheet "' + name + '". Run setup() again.');
  return sh;
}

/** First row in Customers whose column `field` equals `value`, as an object. */
function findCustomerBy_(field, value) {
  return findRowsBy_(APP.SHEETS.CUSTOMERS, field, value, true)[0] || null;
}

/** Rows whose column `field` exactly equals `value` (uses TextFinder: fast on big sheets). */
function findRowsBy_(sheetName, field, value, firstOnly) {
  var sh = getSheet_(sheetName);
  var last = sh.getLastRow();
  if (last < 2 || !value) return [];
  var col = COL[sheetName][field];
  var width = HEADERS[sheetName].length;
  var finder = sh.getRange(2, col, last - 1, 1).createTextFinder(String(value))
    .matchEntireCell(true).matchCase(true);
  var cells = firstOnly ? [finder.findNext()].filter(Boolean) : finder.findAll();
  return cells.map(function (cell) {
    var row = cell.getRow();
    var vals = sh.getRange(row, 1, 1, width).getValues()[0];
    return rowObj_(sheetName, vals, row);
  });
}

function rowObj_(sheetName, values, rowNumber) {
  var o = { _row: rowNumber };
  HEADERS[sheetName].forEach(function (h, i) {
    var v = values[i];
    o[h] = (v instanceof Date) ? v : (v === null || v === undefined ? '' : (typeof v === 'string' ? v : v));
  });
  // Mobile / IDs must compare as text.
  ['Mobile', 'Tracking ID', 'Order ID', 'Token', 'Order Key'].forEach(function (k) {
    if (o.hasOwnProperty(k)) o[k] = String(o[k]);
  });
  return o;
}

function logActivity_(trackingId, action, prev, next, actor, note) {
  getSheet_(APP.SHEETS.ACTIVITY).appendRow([
    txt_('ACT-' + uuidHex_().slice(0, 10).toUpperCase()), txt_(trackingId), txt_(action),
    txt_(prev || ''), txt_(next || ''), new Date(), txt_(actor || 'admin'), txt_(note || '')
  ]);
}

/** Next Tracking ID for the year, e.g. TRV-2026-00001. Must be called inside the script lock. */
function nextTrackingId_(date) {
  var year = Utilities.formatDate(date, APP.TIMEZONE, 'yyyy');
  var props = PropertiesService.getScriptProperties();
  var key = 'SEQ_' + year;
  var n = toInt_(props.getProperty(key), 0) + 1;
  props.setProperty(key, String(n));
  return APP.ID_PREFIX + '-' + year + '-' + ('0000' + n).slice(-Math.max(5, String(n).length));
}

/* =====================================================================
 * 9. SETTINGS
 * ===================================================================== */

function getSettings_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('settings_v1');
  if (hit) return JSON.parse(hit);
  var s = {};
  DEFAULT_SETTINGS.forEach(function (r) { s[r[0]] = r[1]; });
  var sh = getSheet_(APP.SHEETS.SETTINGS);
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
      if (r[0]) s[String(r[0]).trim()] = String(r[1]).trim();
    });
  }
  cache.put('settings_v1', JSON.stringify(s), 300);
  return s;
}

function getSettingsSafe_() {
  try { return getSettings_(); } catch (e) {
    var s = {};
    DEFAULT_SETTINGS.forEach(function (r) { s[r[0]] = r[1]; });
    return s;
  }
}

/* =====================================================================
 * 10. SMALL UTILITIES
 * ===================================================================== */

/** Wraps an API call so the browser always gets {ok:false, message} instead of a raw error. */
function safe_(fn) {
  try {
    return fn();
  } catch (e) {
    if (e && e.userFacing) return { ok: false, code: e.code, message: e.message };
    console.error(e && e.stack ? e.stack : e);
    return { ok: false, code: 'SERVER', message: MSG.SERVER };
  }
}

function userError_(code, message) {
  var e = new Error(message);
  e.userFacing = true;
  e.code = code;
  return e;
}

/** Simple counter in CacheService. Approximate (not atomic) but enough to stop floods. */
function rateLimit_(key, max, seconds, message) {
  var cache = CacheService.getScriptCache();
  var n = toInt_(cache.get('rl_' + key), 0);
  if (n >= max) throw userError_('RATE_LIMIT', message);
  cache.put('rl_' + key, String(n + 1), seconds);
}

/** Text cell: leading apostrophe keeps numbers as text and blocks formula injection. */
function txt_(v) {
  var s = String(v == null ? '' : v);
  return s === '' ? '' : "'" + s;
}

function uuidHex_() { return Utilities.getUuid().replace(/-/g, '').toLowerCase(); }

function extFor_(mime) {
  return mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
}

function trackUrl_(token) { return publicBase_() + '?t=' + token; }

/** Base address customers see: PUBLIC_URL setting, else the GitHub Pages site that called us, else the script URL. */
function publicBase_() {
  var p = String(getSettingsSafe_().PUBLIC_URL || '').trim();
  if (/^https:\/\/[^\s?#"'<>]+$/.test(p)) return p.replace(/\/?$/, '/');
  if (REQUEST_BASE) return REQUEST_BASE;
  return getAppUrl_();
}

function getAppUrl_() {
  try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
}

function fmtDate_(d, withTime) {
  if (!(d instanceof Date)) { d = d ? new Date(d) : null; }
  if (!d || isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, APP.TIMEZONE, withTime ? 'dd MMM yyyy, hh:mm a' : 'dd MMM yyyy');
}

function toTime_(d) { var t = (d instanceof Date) ? d.getTime() : new Date(d).getTime(); return isNaN(t) ? 0 : t; }
function toInt_(v, dflt) { var n = parseInt(v, 10); return isNaN(n) ? dflt : n; }
function isTrue_(v) { return String(v).toUpperCase() === 'TRUE'; }
function parseJson_(s) { try { return JSON.parse(s || '{}') || {}; } catch (e) { return {}; } }

/* =====================================================================
 * 11. ADMIN AUTHENTICATION  (Phase 2)
 *  - First password is created on the admin page with a one-time SETUP CODE
 *    printed by setup() (or by running showAdminSetupCode).
 *  - Password stored only as a salted, repeated SHA-256 hash.
 *  - Sessions: random 64-char token kept in CacheService for 6 hours of activity.
 *  - 5 wrong passwords lock sign-in for 15 minutes.
 * ===================================================================== */

var ADMIN = { SESSION_TTL: 21600, ITERATIONS: 300, MIN_PASSWORD: 8 };

/** Run from the editor if you lost the setup code. */
function showAdminSetupCode() {
  var code = ensureSetupCode_();
  var msg = code ? 'Admin setup code: ' + code
    : 'An admin password is already set. Run resetAdminPassword() if you forgot it.';
  Logger.log(msg);
  return msg;
}

/** Run from the editor if you forgot the admin password. Signs out every session. */
function resetAdminPassword() {
  var p = PropertiesService.getScriptProperties();
  p.deleteProperty('ADMIN_HASH');
  p.deleteProperty('ADMIN_SALT');
  p.deleteProperty('ADMIN_SETUP_CODE');
  p.setProperty('ADMIN_EPOCH', String(toInt_(p.getProperty('ADMIN_EPOCH'), 1) + 1));
  return showAdminSetupCode();
}

function ensureSetupCode_() {
  var p = PropertiesService.getScriptProperties();
  if (p.getProperty('ADMIN_HASH')) return null;
  var code = p.getProperty('ADMIN_SETUP_CODE');
  if (!code) {
    code = uuidHex_().slice(0, 8).toUpperCase();
    p.setProperty('ADMIN_SETUP_CODE', code);
  }
  return code;
}

function hashPassword_(password, salt) {
  var toArr = function (b) { return Array.prototype.slice.call(b); };
  var saltBytes = toArr(Utilities.newBlob(salt).getBytes());
  var bytes = toArr(Utilities.newBlob(salt + '|' + password).getBytes());
  for (var i = 0; i < ADMIN.ITERATIONS; i++) {
    bytes = toArr(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes.concat(saltBytes)));
  }
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function adminEpoch_() {
  return PropertiesService.getScriptProperties().getProperty('ADMIN_EPOCH') || '1';
}

function newAdminSession_() {
  var token = uuidHex_() + uuidHex_();
  CacheService.getScriptCache().put('adm_s_' + token, adminEpoch_(), ADMIN.SESSION_TTL);
  return token;
}

/** Throws AUTH unless the session token is valid; extends the session on use. */
function requireAdmin_(token) {
  if (!isToken_(token)) throw userError_('AUTH', 'Please sign in again.');
  var cache = CacheService.getScriptCache();
  var v = cache.get('adm_s_' + token);
  if (!v || v !== adminEpoch_()) throw userError_('AUTH', 'Your session has ended. Please sign in again.');
  cache.put('adm_s_' + token, v, ADMIN.SESSION_TTL);
}

function checkNewPassword_(pw) {
  pw = String(pw || '');
  if (pw.length < ADMIN.MIN_PASSWORD) throw userError_('WEAK', 'Use at least ' + ADMIN.MIN_PASSWORD + ' characters.');
  if (pw.length > 100) throw userError_('WEAK', 'Password is too long.');
  return pw;
}

/** Tells the login page whether to show "Create password" or "Sign in". */
function adm_status() {
  return safe_(function () {
    return { ok: true, needsSetup: !PropertiesService.getScriptProperties().getProperty('ADMIN_HASH') };
  });
}

function adm_setupPassword(req) {
  return safe_(function () {
    req = req || {};
    var p = PropertiesService.getScriptProperties();
    if (p.getProperty('ADMIN_HASH')) throw userError_('EXISTS', 'An admin password is already set. Please sign in.');
    rateLimit_('adm_setup', 5, 900, MSG.TOO_MANY);
    var code = p.getProperty('ADMIN_SETUP_CODE');
    if (!code || String(req.code || '').trim().toUpperCase() !== code) {
      throw userError_('CODE', 'Setup code is not correct. Run showAdminSetupCode in Apps Script to see it.');
    }
    var pw = checkNewPassword_(req.password);
    var salt = uuidHex_();
    p.setProperty('ADMIN_SALT', salt);
    p.setProperty('ADMIN_HASH', hashPassword_(pw, salt));
    p.deleteProperty('ADMIN_SETUP_CODE');
    return { ok: true, session: newAdminSession_() };
  });
}

function adm_login(req) {
  return safe_(function () {
    req = req || {};
    var p = PropertiesService.getScriptProperties();
    var hash = p.getProperty('ADMIN_HASH');
    if (!hash) throw userError_('SETUP', 'Create your admin password first.');
    var cache = CacheService.getScriptCache();
    var fails = toInt_(cache.get('adm_fail'), 0);
    if (fails >= 5) throw userError_('LOCKED', 'Too many wrong tries. Please wait 15 minutes.');
    if (hashPassword_(String(req.password || ''), p.getProperty('ADMIN_SALT')) !== hash) {
      cache.put('adm_fail', String(fails + 1), 900);
      throw userError_('WRONG', 'Wrong password.' + (fails + 1 >= 3 ? ' ' + (5 - fails - 1) + ' tries left.' : ''));
    }
    cache.remove('adm_fail');
    return { ok: true, session: newAdminSession_() };
  });
}

function adm_logout(session) {
  return safe_(function () {
    if (isToken_(session)) CacheService.getScriptCache().remove('adm_s_' + session);
    return { ok: true };
  });
}

function adm_changePassword(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var p = PropertiesService.getScriptProperties();
    if (hashPassword_(String(req.current || ''), p.getProperty('ADMIN_SALT')) !== p.getProperty('ADMIN_HASH')) {
      throw userError_('WRONG', 'Current password is not correct.');
    }
    var pw = checkNewPassword_(req.next);
    var salt = uuidHex_();
    p.setProperty('ADMIN_SALT', salt);
    p.setProperty('ADMIN_HASH', hashPassword_(pw, salt));
    // Sign out other devices, keep this one.
    p.setProperty('ADMIN_EPOCH', String(toInt_(p.getProperty('ADMIN_EPOCH'), 1) + 1));
    return { ok: true, session: newAdminSession_() };
  });
}

/* =====================================================================
 * 12. ADMIN DATA  (Phase 2)
 * ===================================================================== */

var UNREAD_CACHE = null;
var STATUS_LIST = ['Submission Received', 'Under Verification', 'Approved', 'Rejected', 'Reward Processing', 'Reward Paid'];

function readAll_(sheetName) {
  var sh = getSheet_(sheetName);
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, HEADERS[sheetName].length).getValues()
    .map(function (vals, i) { return rowObj_(sheetName, vals, i + 2); })
    .filter(function (o) { return o[HEADERS[sheetName][0]] !== ''; });
}

function cashbackMap_() {
  var m = {};
  readAll_(APP.SHEETS.CASHBACK).forEach(function (r) { m[r['Tracking ID']] = r; });
  return m;
}

function maskMobile_(m) { m = String(m || ''); return m ? '••••••' + m.slice(-4) : ''; }

function marketplaceLabel_(c) {
  return c['Marketplace'] === 'Other' && c['Marketplace Other'] ? 'Other: ' + c['Marketplace Other'] : c['Marketplace'];
}

function listRow_(c, cb, mobileCount) {
  return {
    trackingId: c['Tracking ID'],
    name: c['Name'] || '',
    mobileMasked: maskMobile_(c['Mobile']),
    marketplace: marketplaceLabel_(c),
    orderId: c['Order ID'],
    submittedAt: fmtDate_(c['Submission Date'], false),
    photos: toInt_(c['Product Photos'], 0) + toInt_(c['Screenshots'], 0),
    status: c['Status'],
    reward: cb ? (cb['Payment Status'] || '') : '',
    unread: (UNREAD_CACHE && UNREAD_CACHE[c['Tracking ID']]) || 0,
    infoPending: c['Status'] === APP.STATUS.VERIFYING && !!c['Info Request'],
    repeatMobile: (mobileCount[c['Mobile']] || 0) > 1
  };
}

function adm_dashboard(session) {
  return safe_(function () {
    requireAdmin_(session);
    UNREAD_CACHE = unreadMap_().byId;
    var all = readAll_(APP.SHEETS.CUSTOMERS);
    var cbRows = readAll_(APP.SHEETS.CASHBACK);
    var counts = {};
    STATUS_LIST.forEach(function (s) { counts[s] = 0; });
    var byMarket = {};
    var now = Date.now();
    var old = 0, infoWaiting = 0;
    var days = [];
    var dayIndex = {};
    for (var i = 29; i >= 0; i--) {
      var d = new Date(now - i * 86400000);
      var key = Utilities.formatDate(d, APP.TIMEZONE, 'yyyy-MM-dd');
      dayIndex[key] = days.length;
      days.push({ label: Utilities.formatDate(d, APP.TIMEZONE, 'dd MMM'), n: 0 });
    }
    var mobileCount = {};
    all.forEach(function (c) {
      counts[c['Status']] = (counts[c['Status']] || 0) + 1;
      var mp = c['Marketplace'] || 'Other';
      byMarket[mp] = (byMarket[mp] || 0) + 1;
      mobileCount[c['Mobile']] = (mobileCount[c['Mobile']] || 0) + 1;
      var t = toTime_(c['Submission Date']);
      if (c['Status'] === APP.STATUS.RECEIVED && now - t > 2 * 86400000) old++;
      if (c['Status'] === APP.STATUS.VERIFYING && c['Info Request']) infoWaiting++;
      var k = t ? Utilities.formatDate(new Date(t), APP.TIMEZONE, 'yyyy-MM-dd') : '';
      if (dayIndex.hasOwnProperty(k)) days[dayIndex[k]].n++;
    });
    var paid = cbRows.filter(function (r) { return r['Payment Status'] === 'Paid'; });
    var paidAmount = paid.reduce(function (sum, r) { return sum + (Number(r['Reward Amount']) || 0); }, 0);
    var cbMap = {};
    cbRows.forEach(function (r) { cbMap[r['Tracking ID']] = r; });
    var recent = all.slice().sort(function (a, b) { return (toTime_(b['Submission Date']) - toTime_(a['Submission Date'])) || (b._row - a._row); })
      .slice(0, 10).map(function (c) { return listRow_(c, cbMap[c['Tracking ID']], mobileCount); });

    var storage = null;
    try { storage = { used: DriveApp.getStorageUsed(), limit: DriveApp.getStorageLimit() }; } catch (e) { storage = null; }

    return {
      ok: true,
      total: all.length,
      counts: counts,
      cashbackPaidCount: paid.length,
      cashbackPaidAmount: paidAmount,
      attention: {
        oldPending: old, infoWaiting: infoWaiting, approved: counts[APP.STATUS.APPROVED] || 0,
        unread: unreadMap_().total,
        rewardsToPay: cbRows.filter(function (r) { return r['Payment Status'] === 'Approved' || r['Payment Status'] === 'Processing'; }).length
      },
      days: days,
      byMarket: byMarket,
      recent: recent,
      storage: storage
    };
  });
}

/**
 * req = { session, status: 'All'|status, q, marketplace, page, sort: 'desc'|'asc' }
 * Filtering, search and paging happen on the server: 50 rows per page.
 */
function adm_listSubmissions(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    UNREAD_CACHE = unreadMap_().byId;
    var all = readAll_(APP.SHEETS.CUSTOMERS);
    var cb = cashbackMap_();
    var mobileCount = {};
    var counts = { All: all.length };
    STATUS_LIST.forEach(function (s) { counts[s] = 0; });
    all.forEach(function (c) {
      mobileCount[c['Mobile']] = (mobileCount[c['Mobile']] || 0) + 1;
      counts[c['Status']] = (counts[c['Status']] || 0) + 1;
    });

    var status = String(req.status || 'All');
    var market = String(req.marketplace || '');
    var q = String(req.q || '').trim().toLowerCase();
    var qDigits = q.replace(/\D/g, '');
    var isPhoneSearch = qDigits.length >= 4 && /^[\d\s+()-]+$/.test(q);

    var rows = all.filter(function (c) {
      if (status !== 'All' && c['Status'] !== status) return false;
      if (market && c['Marketplace'] !== market) return false;
      if (!q) return true;
      if (isPhoneSearch && String(c['Mobile']).indexOf(qDigits.slice(-10)) >= 0) return true;
      return String(c['Tracking ID']).toLowerCase().indexOf(q) >= 0 ||
        String(c['Order ID']).toLowerCase().indexOf(q.replace(/\s+/g, '')) >= 0 ||
        String(c['Name']).toLowerCase().indexOf(q) >= 0;
    });
    var dir = req.sort === 'asc' ? 1 : -1;
    rows.sort(function (a, b) { return dir * ((toTime_(a['Submission Date']) - toTime_(b['Submission Date'])) || (a._row - b._row)); });

    var size = 50;
    var pages = Math.max(1, Math.ceil(rows.length / size));
    var page = Math.min(Math.max(1, toInt_(req.page, 1)), pages);
    var slice = rows.slice((page - 1) * size, page * size)
      .map(function (c) { return listRow_(c, cb[c['Tracking ID']], mobileCount); });
    return { ok: true, rows: slice, total: rows.length, page: page, pages: pages, counts: counts };
  });
}

/** Full record for the admin record page. */
function adm_getSubmission(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var c = findCustomerBy_('Tracking ID', String(req.trackingId || '').toUpperCase());
    if (!c) throw userError_('NOT_FOUND', 'This submission no longer exists.');
    var id = c['Tracking ID'];

    var uploads = findRowsBy_(APP.SHEETS.UPLOADS, 'Tracking ID', id)
      .filter(function (u) { return u['Status'] !== 'Deleted'; })
      .map(function (u) {
        return {
          uploadId: u['Upload ID'], name: u['File Name'], type: u['File Type'],
          sizeKb: u['Size (KB)'], uploadedAt: fmtDate_(u['Upload Date'], true),
          driveUrl: 'https://drive.google.com/file/d/' + u['Drive File ID'] + '/view'
        };
      });

    var activity = findRowsBy_(APP.SHEETS.ACTIVITY, 'Tracking ID', id)
      .sort(function (a, b) { return toTime_(b['Timestamp']) - toTime_(a['Timestamp']); })
      .map(function (a) {
        return { action: a['Admin Action'], prev: a['Previous Status'], next: a['New Status'],
          at: fmtDate_(a['Timestamp'], true), actor: a['Actor'], note: a['Note'] };
      });

    var others = findRowsBy_(APP.SHEETS.CUSTOMERS, 'Mobile', c['Mobile'])
      .filter(function (o) { return o['Tracking ID'] !== id; })
      .map(function (o) { return { trackingId: o['Tracking ID'], status: o['Status'], orderId: o['Order ID'], submittedAt: fmtDate_(o['Submission Date'], false) }; });

    var cb = findRowsBy_(APP.SHEETS.CASHBACK, 'Tracking ID', id)[0] || null;
    var messages = threadFor_(id, true);

    return {
      ok: true,
      record: {
        trackingId: id,
        name: c['Name'],
        mobile: c['Mobile'],
        marketplace: marketplaceLabel_(c),
        orderId: c['Order ID'],
        submittedAt: fmtDate_(c['Submission Date'], true),
        lastUpdated: fmtDate_(c['Last Updated'], true),
        status: c['Status'],
        feedback: c['Feedback'],
        dataConsent: c['Data Consent'],
        promoConsent: c['Promo Consent'],
        rejectionReason: c['Rejection Reason'],
        infoRequest: c['Info Request'],
        notes: c['Admin Notes'],
        resubmitAllowed: String(c['Order Key']).indexOf('#R') > 0,
        trackUrl: trackUrl_(c['Token']),
        uploads: uploads,
        activity: activity,
        otherSubmissions: others,
        cashback: cb ? cashbackView_(cb) : null,
        messages: messages,
        templates: replyTemplates_()
      }
    };
  });
}

/** Image bytes for the admin viewer. req = { session, uploadId, size: 'thumb'|'full' } */
function adm_getPhoto(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var uploadId = String(req.uploadId || '');
    if (!/^UPL-[A-F0-9]{10}$/.test(uploadId)) throw userError_('NOT_FOUND', 'Photo not found.');
    var cache = CacheService.getScriptCache();
    var thumb = req.size === 'thumb';
    if (thumb) {
      var hit = cache.get('thumb_' + uploadId);
      if (hit) return { ok: true, dataUrl: hit };
    }
    var u = findRowsBy_(APP.SHEETS.UPLOADS, 'Upload ID', uploadId)[0];
    if (!u || u['Status'] === 'Deleted') throw userError_('NOT_FOUND', 'Photo not found.');
    var file;
    try { file = DriveApp.getFileById(u['Drive File ID']); } catch (e) { throw userError_('NOT_FOUND', 'This photo is missing from Google Drive.'); }
    var blob = null;
    if (thumb) { try { blob = file.getThumbnail(); } catch (e) { blob = null; } }
    if (!blob) blob = file.getBlob();
    var dataUrl = 'data:' + (blob.getContentType() || u['MIME Type'] || 'image/jpeg') + ';base64,' + Utilities.base64Encode(blob.getBytes());
    if (thumb && dataUrl.length < 95000) cache.put('thumb_' + uploadId, dataUrl, 21600);
    return { ok: true, dataUrl: dataUrl, name: u['File Name'] };
  });
}

var ADMIN_ACTIONS = {
  start_verification: { from: ['Submission Received'], to: 'Under Verification', label: 'Verification started' },
  approve: { from: ['Under Verification'], to: 'Approved', label: 'Submission approved' },
  reject: { from: ['Submission Received', 'Under Verification'], to: 'Rejected', label: 'Submission rejected' },
  request_info: { from: ['Submission Received', 'Under Verification'], to: 'Under Verification', label: 'Additional information requested' },
  reopen: { from: ['Rejected'], to: 'Under Verification', label: 'Reopened for verification' },
  allow_resubmit: { from: ['Rejected'], to: 'Rejected', label: 'Customer allowed to submit this order again' }
};

/**
 * Status changes. req = { session, trackingId, action, reason, message, expectedStatus }
 * expectedStatus protects against two tabs changing the same record.
 */
function adm_action(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var spec = ADMIN_ACTIONS[req.action];
    if (!spec) throw userError_('ACTION', 'Unknown action.');
    var reason = cleanText_(req.reason, 300);
    var message = cleanText_(req.message, 500);
    if (req.action === 'reject' && !reason) throw userError_('REASON', 'Please give a reason. The customer will see it.');
    if (req.action === 'request_info' && !message) throw userError_('MESSAGE', 'Please write what the customer should send.');

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw userError_('BUSY', MSG.BUSY);
    try {
      var c = findCustomerBy_('Tracking ID', String(req.trackingId || '').toUpperCase());
      if (!c) throw userError_('NOT_FOUND', 'This submission no longer exists.');
      var prev = c['Status'];
      if (req.expectedStatus && req.expectedStatus !== prev) {
        throw userError_('CONFLICT', 'This submission was changed elsewhere (now "' + prev + '"). The page has been refreshed.');
      }
      if (spec.from.indexOf(prev) < 0) {
        throw userError_('STATE', 'This action is not available while the status is "' + prev + '".');
      }
      var sh = getSheet_(APP.SHEETS.CUSTOMERS);
      var row = c._row;
      var set = function (col, v) { sh.getRange(row, COL['Customers'][col]).setValue(v); };
      var now = new Date();

      set('Status', txt_(spec.to));
      set('Last Updated', now);
      if (req.action === 'reject') { set('Rejection Reason', txt_(reason)); set('Info Request', ''); }
      if (req.action === 'approve') {
        set('Info Request', ''); set('Rejection Reason', '');
        if (!findRowsBy_(APP.SHEETS.CASHBACK, 'Tracking ID', c['Tracking ID'])[0]) {
          getSheet_(APP.SHEETS.CASHBACK).appendRow([txt_(c['Tracking ID']), toInt_(getSettingsSafe_().REWARD_AMOUNT, 0), txt_('UPI'), '',
            txt_('Pending'), '', '', '', now, '']);
        }
      }
      if (req.action === 'reopen') { set('Rejection Reason', ''); }
      if (req.action === 'request_info') { set('Info Request', txt_(message)); }
      if (req.action === 'allow_resubmit' && String(c['Order Key']).indexOf('#R') < 0) {
        set('Order Key', txt_(c['Order Key'] + '#R' + now.getTime()));
        getSheet_(APP.SHEETS.CONVERSATIONS).appendRow([
          txt_('MSG-' + uuidHex_().slice(0, 10).toUpperCase()), txt_(c['Tracking ID']), txt_('Admin'),
          txt_('Good news: you can submit this order again. Tap "Submit again" on this page and upload clear photos of the product.'), now, txt_('Unread')
        ]);
      }
      if (req.action === 'request_info') {
        getSheet_(APP.SHEETS.CONVERSATIONS).appendRow([
          txt_('MSG-' + uuidHex_().slice(0, 10).toUpperCase()), txt_(c['Tracking ID']), txt_('Admin'),
          txt_(message), now, txt_('Unread')
        ]);
      }
      logActivity_(c['Tracking ID'], spec.label, prev, spec.to !== prev ? spec.to : '', 'admin', reason || message);
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
    return adm_getSubmission({ session: req.session, trackingId: req.trackingId });
  });
}

/** Private admin notes (never shown to the customer). req = { session, trackingId, notes } */
function adm_saveNotes(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var c = findCustomerBy_('Tracking ID', String(req.trackingId || '').toUpperCase());
    if (!c) throw userError_('NOT_FOUND', 'This submission no longer exists.');
    getSheet_(APP.SHEETS.CUSTOMERS).getRange(c._row, COL['Customers']['Admin Notes']).setValue(txt_(cleanText_(req.notes, 2000)));
    return { ok: true };
  });
}


/* =====================================================================
 * 13. JSON API for the GitHub Pages website
 *  The website sends: POST text/plain  {"fn": "...", "arg": ..., "base": "https://<you>.github.io/<repo>/"}
 *  Only the functions listed in API_FUNCTIONS can be called.
 * ===================================================================== */

var REQUEST_BASE = '';

function api_config() {
  return safe_(function () {
    var s = getSettings_();
    return {
      ok: true,
      reviewTime: s.REVIEW_TIME_TEXT,
      contact: s.CONTACT_TEXT,
      accepting: isTrue_(s.ACCEPTING_SUBMISSIONS),
      limits: {
        maxProduct: toInt_(s.MAX_PRODUCT_PHOTOS, 5),
        maxShots: toInt_(s.MAX_SCREENSHOTS, 1),
        maxOriginalMb: toInt_(s.MAX_ORIGINAL_MB, 15),
        imageMaxPx: toInt_(s.IMAGE_MAX_PX, 1600),
        maxUploadKb: toInt_(s.MAX_UPLOAD_KB, 2500)
      }
    };
  });
}

function apiFunctions_() {
  return {
    api_config: api_config, api_checkDetails: api_checkDetails, api_uploadPhoto: api_uploadPhoto,
    api_removePhoto: api_removePhoto, api_submit: api_submit, api_getTracking: api_getTracking, api_lookup: api_lookup,
    adm_status: adm_status, adm_setupPassword: adm_setupPassword, adm_login: adm_login, adm_logout: adm_logout,
    adm_changePassword: adm_changePassword, adm_dashboard: adm_dashboard, adm_listSubmissions: adm_listSubmissions,
    adm_getSubmission: adm_getSubmission, adm_getPhoto: adm_getPhoto, adm_action: adm_action, adm_saveNotes: adm_saveNotes,
    api_sendMessage: api_sendMessage, api_uploadExtra: api_uploadExtra, api_saveUpi: api_saveUpi,
    adm_listConversations: adm_listConversations, adm_getThread: adm_getThread, adm_sendMessage: adm_sendMessage,
    adm_listCashback: adm_listCashback, adm_rewardAction: adm_rewardAction, adm_exportCsv: adm_exportCsv,
    adm_listPhotos: adm_listPhotos, adm_deleteImage: adm_deleteImage, adm_deleteRecord: adm_deleteRecord,
    adm_storage: adm_storage, adm_saveRetention: adm_saveRetention, adm_runRetention: adm_runRetention,
    adm_listActivity: adm_listActivity, adm_getSettings: adm_getSettings, adm_saveSettings: adm_saveSettings
  };
}

/** Accepts only a GitHub Pages or Cloudflare Pages address as the link base (custom domains go in the PUBLIC_URL setting). */
function safeBase_(b) {
  b = String(b || '');
  if (/^https:\/\/[a-z0-9-]{1,39}\.github\.io\/([A-Za-z0-9._-]{1,100}\/)?$/.test(b)) return b;
  if (/^https:\/\/([a-z0-9-]{1,63}\.)?[a-z0-9-]{1,63}\.pages\.dev\/$/.test(b)) return b; // Cloudflare Pages
  return '';
}

function doPost(e) {
  var out;
  try {
    var raw = e && e.postData && e.postData.contents;
    if (!raw || raw.length > 4 * 1024 * 1024) throw new Error('bad size');
    var body = JSON.parse(raw);
    var fns = apiFunctions_();
    var fn = String(body.fn || '');
    if (!fns.hasOwnProperty(fn)) {
      out = { ok: false, code: 'NOT_FOUND', message: 'Unknown request.' };
    } else {
      REQUEST_BASE = safeBase_(body.base);
      out = fns[fn](body.arg);
    }
  } catch (err) {
    out = { ok: false, code: 'BAD_REQUEST', message: MSG.SERVER };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* =====================================================================
 * 14. MESSAGES  (Phase 3)
 *  Conversations sheet: Sender = Admin | Customer.
 *  Read Status = Unread until the other side opens the conversation.
 * ===================================================================== */

function threadFor_(trackingId, markCustomerRead) {
  var rows = findRowsBy_(APP.SHEETS.CONVERSATIONS, 'Tracking ID', trackingId)
    .sort(function (a, b) { return (toTime_(a['Timestamp']) - toTime_(b['Timestamp'])) || (a._row - b._row); });
  if (markCustomerRead) {
    var sh = getSheet_(APP.SHEETS.CONVERSATIONS);
    rows.forEach(function (m) {
      if (m['Sender'] === 'Customer' && m['Read Status'] === 'Unread') {
        sh.getRange(m._row, COL['Conversations']['Read Status']).setValue(txt_('Read'));
      }
    });
  }
  return rows.map(function (m) {
    return { from: m['Sender'] === 'Admin' ? 'admin' : 'customer', text: m['Message'], at: fmtDate_(m['Timestamp'], true),
      read: m['Read Status'] === 'Read' || (markCustomerRead && m['Sender'] === 'Customer') };
  });
}

/** Unread customer messages: { total, byId: { 'TRV-…': n } } */
function unreadMap_() {
  var out = { total: 0, byId: {} };
  readAll_(APP.SHEETS.CONVERSATIONS).forEach(function (m) {
    if (m['Sender'] === 'Customer' && m['Read Status'] === 'Unread') {
      out.total++;
      out.byId[m['Tracking ID']] = (out.byId[m['Tracking ID']] || 0) + 1;
    }
  });
  return out;
}

function replyTemplates_() {
  return String(getSettingsSafe_().REPLY_TEMPLATES || '').split(/\n|\\n/)
    .map(function (t) { return t.trim(); }).filter(Boolean).slice(0, 12);
}

function addMessage_(trackingId, sender, text) {
  getSheet_(APP.SHEETS.CONVERSATIONS).appendRow([
    txt_('MSG-' + uuidHex_().slice(0, 10).toUpperCase()), txt_(trackingId), txt_(sender), txt_(text), new Date(), txt_('Unread')
  ]);
}

/** Customer reply from the tracking page. req = { token, text } */
function api_sendMessage(req) {
  return safe_(function () {
    req = req || {};
    if (!isToken_(req.token)) throw userError_('NOT_FOUND', MSG.NOT_FOUND);
    var text = cleanText_(req.text, 500);
    if (!text) throw userError_('EMPTY', 'Please write a message.');
    rateLimit_('msg_' + req.token, 20, 3600, 'You have sent many messages. Please wait a while.');
    var c = findCustomerBy_('Token', req.token);
    if (!c) throw userError_('NOT_FOUND', MSG.NOT_FOUND);
    addMessage_(c['Tracking ID'], 'Customer', text);
    return { ok: true, data: publicView_(c, true) };
  });
}

/** Extra photo after "Request additional information". req = { token, mimeType, data } */
function api_uploadExtra(req) {
  return safe_(function () {
    req = req || {};
    if (!isToken_(req.token)) throw userError_('NOT_FOUND', MSG.NOT_FOUND);
    var s = getSettings_();
    var mime = String(req.mimeType || '').toLowerCase();
    if (APP.ALLOWED_MIME.indexOf(mime) < 0) throw userError_('TYPE', 'Please choose a JPG, PNG or WEBP photo.');
    var maxBytes = toInt_(s.MAX_UPLOAD_KB, 2500) * 1024;
    if (typeof req.data !== 'string' || !req.data || req.data.length > Math.ceil(maxBytes * 4 / 3) + 8) {
      throw userError_('SIZE', 'This photo is too large. Please choose a smaller one.');
    }
    var bytes;
    try { bytes = Utilities.base64Decode(req.data); } catch (e) { throw userError_('TYPE', 'This file could not be read.'); }
    if (bytes.length > maxBytes) throw userError_('SIZE', 'This photo is too large. Please choose a smaller one.');
    if (!magicMatches_(bytes, mime)) throw userError_('TYPE', 'This file is not a valid photo.');
    rateLimit_('extra_' + req.token, 15, 3600, 'Too many uploads. Please wait a while.');

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw userError_('BUSY', MSG.BUSY);
    var c, name;
    try {
      c = findCustomerBy_('Token', req.token);
      if (!c) throw userError_('NOT_FOUND', MSG.NOT_FOUND);
      if (c['Status'] !== APP.STATUS.VERIFYING || !c['Info Request']) {
        throw userError_('STATE', 'Adding photos is only possible when we ask for more information.');
      }
      var uploads = findRowsBy_(APP.SHEETS.UPLOADS, 'Tracking ID', c['Tracking ID']);
      var used = uploads.filter(function (u) { return String(u['File Name']).indexOf('Extra_Photo') === 0; }).length;
      if (used >= toInt_(s.MAX_EXTRA_PHOTOS, 5)) throw userError_('LIMIT', 'You have already added the maximum number of photos.');
      var folder = getTrvFolder_(c, uploads);
      name = 'Extra_Photo_' + (used + 1) + '.' + extFor_(mime);
      var file = folder.createFile(Utilities.newBlob(bytes, mime, name));
      var now = new Date();
      getSheet_(APP.SHEETS.UPLOADS).appendRow([
        txt_('UPL-' + uuidHex_().slice(0, 10).toUpperCase()), txt_(c['Tracking ID']), txt_(file.getId()), txt_(name),
        txt_(APP.KINDS.product), now, txt_(mime), Math.round(bytes.length / 1024), txt_('Active')
      ]);
      var sh = getSheet_(APP.SHEETS.CUSTOMERS);
      sh.getRange(c._row, COL['Customers']['Product Photos']).setValue(toInt_(c['Product Photos'], 0) + 1);
      sh.getRange(c._row, COL['Customers']['Last Updated']).setValue(now);
      addMessage_(c['Tracking ID'], 'Customer', '[Added a photo: ' + name + ']');
    } finally {
      lock.releaseLock();
    }
    return { ok: true, data: publicView_(findCustomerBy_('Token', req.token), true) };
  });
}

function getTrvFolder_(c, uploads) {
  for (var i = 0; i < uploads.length; i++) {
    if (uploads[i]['Status'] === 'Deleted') continue;
    try {
      var parents = DriveApp.getFileById(uploads[i]['Drive File ID']).getParents();
      if (parents.hasNext()) return parents.next();
    } catch (e) { /* try next */ }
  }
  var month = getMonthFolder_(c['Submission Date'] instanceof Date ? c['Submission Date'] : new Date());
  var it = month.getFoldersByName(c['Tracking ID']);
  return it.hasNext() ? it.next() : month.createFolder(c['Tracking ID']);
}

/** Admin inbox: one row per conversation, newest first. req = { session, q, page } */
function adm_listConversations(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var byId = {};
    readAll_(APP.SHEETS.CONVERSATIONS).forEach(function (m) {
      var id = m['Tracking ID'];
      var t = toTime_(m['Timestamp']);
      var g = byId[id] || (byId[id] = { trackingId: id, last: '', lastFrom: '', ts: 0, unread: 0, count: 0 });
      g.count++;
      if (m['Sender'] === 'Customer' && m['Read Status'] === 'Unread') g.unread++;
      if (t >= g.ts) { g.ts = t; g.last = m['Message']; g.lastFrom = m['Sender']; }
    });
    var names = {};
    readAll_(APP.SHEETS.CUSTOMERS).forEach(function (c) { names[c['Tracking ID']] = { name: c['Name'], status: c['Status'] }; });
    var q = String(req.q || '').trim().toLowerCase();
    var rows = Object.keys(byId).map(function (k) { return byId[k]; })
      .filter(function (g) { return names[g.trackingId]; })
      .filter(function (g) { return !q || g.trackingId.toLowerCase().indexOf(q) >= 0 || String(names[g.trackingId].name).toLowerCase().indexOf(q) >= 0; })
      .sort(function (a, b) { return (b.unread > 0) - (a.unread > 0) || b.ts - a.ts; });
    var size = 50, pages = Math.max(1, Math.ceil(rows.length / size));
    var page = Math.min(Math.max(1, toInt_(req.page, 1)), pages);
    return {
      ok: true, total: rows.length, page: page, pages: pages,
      rows: rows.slice((page - 1) * size, page * size).map(function (g) {
        return { trackingId: g.trackingId, name: names[g.trackingId].name || '', status: names[g.trackingId].status,
          last: String(g.last).slice(0, 90), lastFrom: g.lastFrom === 'Admin' ? 'admin' : 'customer',
          at: fmtDate_(new Date(g.ts), true), unread: g.unread };
      })
    };
  });
}

function adm_getThread(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var c = findCustomerBy_('Tracking ID', String(req.trackingId || '').toUpperCase());
    if (!c) throw userError_('NOT_FOUND', 'This submission no longer exists.');
    return { ok: true, trackingId: c['Tracking ID'], name: c['Name'], status: c['Status'],
      messages: threadFor_(c['Tracking ID'], true), templates: replyTemplates_() };
  });
}

function adm_sendMessage(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var text = cleanText_(req.text, 1000);
    if (!text) throw userError_('EMPTY', 'Please write a message.');
    var c = findCustomerBy_('Tracking ID', String(req.trackingId || '').toUpperCase());
    if (!c) throw userError_('NOT_FOUND', 'This submission no longer exists.');
    addMessage_(c['Tracking ID'], 'Admin', text);
    return { ok: true, messages: threadFor_(c['Tracking ID'], true) };
  });
}

/* =====================================================================
 * 15. CASHBACK  (Phase 4)  – manual rewards, no money is moved by the app.
 *  Payment Status: Pending -> Approved -> Processing -> Paid
 * ===================================================================== */

function maskUpi_(u) {
  u = String(u || '');
  var at = u.indexOf('@');
  if (at < 1) return u ? '••••' : '';
  return u.slice(0, Math.min(2, at)) + '••••' + u.slice(at);
}

function cashbackView_(cb) {
  return {
    status: cb['Payment Status'], amount: cb['Reward Amount'] === '' ? null : Number(cb['Reward Amount']),
    method: cb['Payment Method'], reference: cb['Payment Reference'],
    paymentDate: cb['Payment Date'] ? Utilities.formatDate(new Date(cb['Payment Date']), APP.TIMEZONE, 'yyyy-MM-dd') : '',
    paidOn: cb['Payment Date'] ? fmtDate_(cb['Payment Date'], false) : '',
    upi: cb['UPI ID'], upiName: cb['UPI Name'], remarks: cb['Remarks'], updated: fmtDate_(cb['Last Updated'], true)
  };
}

/** Customer gives UPI ID after approval. req = { token, upi, upiName } */
function api_saveUpi(req) {
  return safe_(function () {
    req = req || {};
    if (!isToken_(req.token)) throw userError_('NOT_FOUND', MSG.NOT_FOUND);
    var upi = String(req.upi || '').trim();
    if (!/^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9.-]{1,40}$/.test(upi)) {
      throw userError_('UPI', 'Please enter a valid UPI ID, like name@okaxis or 98765xxxxx@ybl.');
    }
    var upiName = cleanText_(req.upiName, 60);
    rateLimit_('upi_' + req.token, 10, 3600, MSG.TOO_MANY);
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw userError_('BUSY', MSG.BUSY);
    try {
      var c = findCustomerBy_('Token', req.token);
      if (!c) throw userError_('NOT_FOUND', MSG.NOT_FOUND);
      var cb = findRowsBy_(APP.SHEETS.CASHBACK, 'Tracking ID', c['Tracking ID'])[0];
      if (!cb || (c['Status'] !== APP.STATUS.APPROVED && c['Status'] !== APP.STATUS.PROCESSING)) {
        throw userError_('STATE', 'You can add payment details after your submission is approved.');
      }
      if (cb['Payment Status'] === 'Paid' || cb['Payment Status'] === 'Processing') {
        throw userError_('STATE', 'Your reward is already being sent. Message us if something is wrong.');
      }
      var sh = getSheet_(APP.SHEETS.CASHBACK);
      sh.getRange(cb._row, COL['Cashback']['UPI ID']).setValue(txt_(upi));
      sh.getRange(cb._row, COL['Cashback']['UPI Name']).setValue(txt_(upiName));
      sh.getRange(cb._row, COL['Cashback']['Last Updated']).setValue(new Date());
      logActivity_(c['Tracking ID'], 'Customer added UPI details', '', '', 'customer', '');
    } finally {
      lock.releaseLock();
    }
    return { ok: true, data: publicView_(findCustomerBy_('Token', req.token), false) };
  });
}

/** req = { session, filter: 'Pending'|'Approved'|'Processing'|'Paid'|'All', q, page } */
function adm_listCashback(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var customers = {};
    readAll_(APP.SHEETS.CUSTOMERS).forEach(function (c) { customers[c['Tracking ID']] = c; });
    var all = readAll_(APP.SHEETS.CASHBACK).filter(function (r) { return customers[r['Tracking ID']]; });
    var counts = { All: all.length, Pending: 0, Approved: 0, Processing: 0, Paid: 0 };
    var monthKey = Utilities.formatDate(new Date(), APP.TIMEZONE, 'yyyy-MM');
    var paidMonth = 0, paidTotal = 0, toPay = 0;
    all.forEach(function (r) {
      counts[r['Payment Status']] = (counts[r['Payment Status']] || 0) + 1;
      var amt = Number(r['Reward Amount']) || 0;
      if (r['Payment Status'] === 'Paid') {
        paidTotal += amt;
        if (r['Payment Date'] && Utilities.formatDate(new Date(r['Payment Date']), APP.TIMEZONE, 'yyyy-MM') === monthKey) paidMonth += amt;
      }
      if (r['Payment Status'] === 'Approved' || r['Payment Status'] === 'Processing') toPay += amt;
    });
    var filter = String(req.filter || 'All');
    var q = String(req.q || '').trim().toLowerCase();
    var rows = all.filter(function (r) {
      if (filter !== 'All' && r['Payment Status'] !== filter) return false;
      if (!q) return true;
      var c = customers[r['Tracking ID']];
      return r['Tracking ID'].toLowerCase().indexOf(q) >= 0 || String(c['Name']).toLowerCase().indexOf(q) >= 0 ||
        String(r['UPI ID']).toLowerCase().indexOf(q) >= 0 || String(c['Mobile']).indexOf(q) >= 0;
    }).sort(function (a, b) { return toTime_(b['Last Updated']) - toTime_(a['Last Updated']) || b._row - a._row; });
    var size = 50, pages = Math.max(1, Math.ceil(rows.length / size));
    var page = Math.min(Math.max(1, toInt_(req.page, 1)), pages);
    return {
      ok: true, counts: counts, total: rows.length, page: page, pages: pages,
      totals: { paidMonth: paidMonth, paidTotal: paidTotal, toPay: toPay },
      rows: rows.slice((page - 1) * size, page * size).map(function (r) {
        var c = customers[r['Tracking ID']];
        var v = cashbackView_(r);
        v.trackingId = r['Tracking ID'];
        v.name = c['Name'];
        v.mobile = c['Mobile'];
        v.submissionStatus = c['Status'];
        return v;
      })
    };
  });
}

/**
 * req = { session, trackingId, action: 'save'|'approve'|'processing'|'paid',
 *         amount, reference (UPI transaction ID), paymentDate (yyyy-MM-dd), remarks }  – always UPI
 */
function adm_rewardAction(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var action = String(req.action || '');
    if (['save', 'approve', 'processing', 'paid'].indexOf(action) < 0) throw userError_('ACTION', 'Unknown action.');
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw userError_('BUSY', MSG.BUSY);
    try {
      var c = findCustomerBy_('Tracking ID', String(req.trackingId || '').toUpperCase());
      if (!c) throw userError_('NOT_FOUND', 'This submission no longer exists.');
      var cb = findRowsBy_(APP.SHEETS.CASHBACK, 'Tracking ID', c['Tracking ID'])[0];
      if (!cb) throw userError_('STATE', 'Approve the submission first. A reward record is created on approval.');
      var cur = cb['Payment Status'];
      if (req.expectedStatus && req.expectedStatus !== cur) throw userError_('CONFLICT', 'This reward was changed elsewhere. The page has been refreshed.');
      var sh = getSheet_(APP.SHEETS.CASHBACK);
      var set = function (col, v) { sh.getRange(cb._row, COL['Cashback'][col]).setValue(v); };
      var now = new Date();

      var method = 'UPI'; // Cashback is always paid by UPI.
      var reference = req.reference === undefined ? cb['Payment Reference'] : cleanText_(req.reference, 60);
      var remarks = req.remarks === undefined ? cb['Remarks'] : cleanText_(req.remarks, 300);

      if (cur === 'Paid') {
        if (action !== 'save') throw userError_('STATE', 'This reward is already paid.');
        set('Remarks', txt_(remarks)); set('Last Updated', now);
      } else {
        var amount = req.amount === undefined || req.amount === '' ? Number(cb['Reward Amount']) : Number(req.amount);
        if (!(amount > 0) || amount > 100000 || Math.round(amount * 100) !== amount * 100) {
          throw userError_('AMOUNT', 'Enter a reward amount between ₹1 and ₹1,00,000.');
        }
        var next = cur;
        if (action === 'approve') { if (cur !== 'Pending') throw userError_('STATE', 'Reward is already approved.'); next = 'Approved'; }
        if (action === 'processing') { if (cur !== 'Approved') throw userError_('STATE', 'Approve the reward first.'); next = 'Processing'; }
        if (action === 'paid') {
          if (cur !== 'Approved' && cur !== 'Processing') throw userError_('STATE', 'Approve the reward first.');
          if (!cb['UPI ID']) throw userError_('UPI', 'The customer has not added a UPI ID yet. Send them a message, then mark it paid once they add it.');
          next = 'Paid';
        }
        var pd = null;
        if (action === 'paid') {
          pd = /^\d{4}-\d{2}-\d{2}$/.test(String(req.paymentDate || '')) ? new Date(req.paymentDate + 'T12:00:00+05:30') : now;
          if (isNaN(pd.getTime()) || pd.getTime() > now.getTime() + 86400000) throw userError_('DATE', 'Payment date cannot be in the future.');
        }
        // All checks passed: write.
        set('Reward Amount', amount); set('Payment Method', txt_(method)); set('Payment Reference', txt_(reference));
        set('Remarks', txt_(remarks)); set('Payment Status', txt_(next)); set('Last Updated', now);
        if (pd) set('Payment Date', pd);
        var subTo = action === 'processing' ? APP.STATUS.PROCESSING : action === 'paid' ? APP.STATUS.PAID : null;
        if (subTo && c['Status'] !== subTo) {
          var cs = getSheet_(APP.SHEETS.CUSTOMERS);
          cs.getRange(c._row, COL['Customers']['Status']).setValue(txt_(subTo));
          cs.getRange(c._row, COL['Customers']['Last Updated']).setValue(now);
        }
        if (next !== cur) {
          logActivity_(c['Tracking ID'], 'Reward ' + next.toLowerCase() + ' (₹' + amount + ' via UPI)',
            subTo ? c['Status'] : '', subTo || '', 'admin', remarks);
        }
      }
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
    var fresh = findRowsBy_(APP.SHEETS.CASHBACK, 'Tracking ID', c['Tracking ID'])[0];
    return { ok: true, cashback: cashbackView_(fresh) };
  });
}

/** CSV download. req = { session, kind: 'submissions'|'cashback' } */
function adm_exportCsv(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var cell = function (v) {
      if (v instanceof Date) v = Utilities.formatDate(v, APP.TIMEZONE, 'yyyy-MM-dd HH:mm');
      v = String(v == null ? '' : v);
      if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
      return '"' + v.replace(/"/g, '""') + '"';
    };
    var lines;
    if (req.kind === 'cashback') {
      var cols = ['Tracking ID', 'Reward Amount', 'Payment Method', 'Payment Reference', 'Payment Status', 'Payment Date', 'UPI ID', 'UPI Name', 'Remarks', 'Last Updated'];
      lines = [cols.map(cell).join(',')].concat(readAll_(APP.SHEETS.CASHBACK).map(function (r) {
        return cols.map(function (k) { return cell(r[k]); }).join(',');
      }));
    } else {
      var cols2 = ['Tracking ID', 'Name', 'Mobile', 'Marketplace', 'Marketplace Other', 'Order ID', 'Submission Date', 'Status',
        'Product Photos', 'Screenshots', 'Promo Consent', 'Feedback', 'Rejection Reason', 'Last Updated'];
      lines = [cols2.map(cell).join(',')].concat(readAll_(APP.SHEETS.CUSTOMERS).map(function (r) {
        return cols2.map(function (k) { return cell(r[k]); }).join(',');
      }));
    }
    return { ok: true, csv: '﻿' + lines.join('\r\n'),
      fileName: 'triva-' + (req.kind === 'cashback' ? 'cashback' : 'submissions') + '-' + Utilities.formatDate(new Date(), APP.TIMEZONE, 'yyyy-MM-dd') + '.csv' };
  });
}

/* =====================================================================
 * 16. GALLERY, DELETION, RETENTION, ACTIVITY, SETTINGS  (Phase 5)
 * ===================================================================== */

/** req = { session, q, marketplace, kind: ''|'product'|'screenshot', promoOnly, page } – 48 per page */
function adm_listPhotos(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var customers = {};
    readAll_(APP.SHEETS.CUSTOMERS).forEach(function (c) { customers[c['Tracking ID']] = c; });
    var q = String(req.q || '').trim().toLowerCase();
    var rows = readAll_(APP.SHEETS.UPLOADS).filter(function (u) {
      var c = customers[u['Tracking ID']];
      if (!c || u['Status'] === 'Deleted') return false;
      if (req.marketplace && c['Marketplace'] !== req.marketplace) return false;
      if (req.kind === 'product' && u['File Type'] !== APP.KINDS.product) return false;
      if (req.kind === 'screenshot' && u['File Type'] !== APP.KINDS.screenshot) return false;
      if (req.promoOnly && c['Promo Consent'] !== 'Yes') return false;
      if (q && u['Tracking ID'].toLowerCase().indexOf(q) < 0 && String(c['Order ID']).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { return toTime_(b['Upload Date']) - toTime_(a['Upload Date']) || b._row - a._row; });
    var size = 48, pages = Math.max(1, Math.ceil(rows.length / size));
    var page = Math.min(Math.max(1, toInt_(req.page, 1)), pages);
    return {
      ok: true, total: rows.length, page: page, pages: pages,
      rows: rows.slice((page - 1) * size, page * size).map(function (u) {
        var c = customers[u['Tracking ID']];
        return { uploadId: u['Upload ID'], trackingId: u['Tracking ID'], name: u['File Name'], type: u['File Type'],
          marketplace: c['Marketplace'], orderId: c['Order ID'], promo: c['Promo Consent'] === 'Yes',
          uploadedAt: fmtDate_(u['Upload Date'], false), sizeKb: u['Size (KB)'],
          driveUrl: 'https://drive.google.com/file/d/' + u['Drive File ID'] + '/view' };
      })
    };
  });
}

/**
 * Permanently deletes a Drive file or folder with the Drive API (not just Trash).
 * Falls back to moving it to Trash if the API call is not possible.
 * Returns 'deleted' | 'trashed' | 'missing'.
 */
function driveDeleteForever_(id, isFolder) {
  if (!id) return 'missing';
  try {
    var res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id), {
      method: 'delete', headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
    });
    var code = res.getResponseCode();
    if (code === 204 || code === 200) return 'deleted';
    if (code === 404) return 'missing';
  } catch (e) { /* fall back to trash */ }
  try {
    (isFolder ? DriveApp.getFolderById(id) : DriveApp.getFileById(id)).setTrashed(true);
    return 'trashed';
  } catch (e2) { return 'missing'; }
}

function logDeletion_(trackingId, what, files, by, note) {
  getSheet_(APP.SHEETS.DELETIONS).appendRow([
    txt_('DEL-' + uuidHex_().slice(0, 10).toUpperCase()), new Date(), txt_(trackingId), txt_(what), files, txt_(by), txt_(note || '')
  ]);
}

function deleteUpload_(u, c) {
  var result = driveDeleteForever_(u['Drive File ID'], false);
  getSheet_(APP.SHEETS.UPLOADS).getRange(u._row, COL['Uploads']['Status']).setValue(txt_('Deleted'));
  CacheService.getScriptCache().remove('thumb_' + u['Upload ID']);
  if (c) {
    var col = u['File Type'] === APP.KINDS.screenshot ? 'Screenshots' : 'Product Photos';
    var sh = getSheet_(APP.SHEETS.CUSTOMERS);
    var cur = toInt_(sh.getRange(c._row, COL['Customers'][col]).getValues()[0][0], 0);
    sh.getRange(c._row, COL['Customers'][col]).setValue(Math.max(0, cur - 1));
  }
  return result;
}

/** req = { session, uploadId } */
function adm_deleteImage(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw userError_('BUSY', MSG.BUSY);
    var result, u;
    try {
      u = findRowsBy_(APP.SHEETS.UPLOADS, 'Upload ID', String(req.uploadId || ''))[0];
      if (!u || u['Status'] === 'Deleted') throw userError_('NOT_FOUND', 'Photo not found or already deleted.');
      var c = findCustomerBy_('Tracking ID', u['Tracking ID']);
      result = deleteUpload_(u, c);
      logDeletion_(u['Tracking ID'], 'Image (' + u['File Name'] + ')', 1, 'admin', result);
      logActivity_(u['Tracking ID'], 'Image deleted: ' + u['File Name'], '', '', 'admin', result === 'deleted' ? 'Permanently deleted' : 'Moved to Drive trash');
    } finally {
      lock.releaseLock();
    }
    return { ok: true, result: result };
  });
}

function deleteRowsWhere_(sheetName, field, value) {
  var sh = getSheet_(sheetName);
  var rows = findRowsBy_(sheetName, field, value).map(function (r) { return r._row; }).sort(function (a, b) { return b - a; });
  rows.forEach(function (r) { sh.deleteRow(r); });
  return rows.length;
}

/** Deletes photos, folder and every row for one submission. req = { session, trackingId, confirm } */
function adm_deleteRecord(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var id = String(req.trackingId || '').toUpperCase();
    if (String(req.confirm || '').trim().toUpperCase() !== id) throw userError_('CONFIRM', 'Type the Tracking ID exactly to confirm.');
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(25000)) throw userError_('BUSY', MSG.BUSY);
    var files = 0, mode = 'deleted';
    try {
      var c = findCustomerBy_('Tracking ID', id);
      if (!c) throw userError_('NOT_FOUND', 'This submission no longer exists.');
      var uploads = findRowsBy_(APP.SHEETS.UPLOADS, 'Tracking ID', id);
      var folder = null;
      try { folder = getTrvFolder_(c, uploads); } catch (e) { folder = null; }
      uploads.forEach(function (u) {
        if (u['Status'] === 'Deleted') return;
        var r = driveDeleteForever_(u['Drive File ID'], false);
        if (r === 'trashed') mode = 'trashed';
        CacheService.getScriptCache().remove('thumb_' + u['Upload ID']);
        files++;
      });
      if (folder) driveDeleteForever_(folder.getId(), true);
      [APP.SHEETS.UPLOADS, APP.SHEETS.CONVERSATIONS, APP.SHEETS.CASHBACK, APP.SHEETS.ACTIVITY].forEach(function (n) {
        deleteRowsWhere_(n, 'Tracking ID', id);
      });
      deleteRowsWhere_(APP.SHEETS.CUSTOMERS, 'Tracking ID', id);
      logDeletion_(id, 'Complete record', files, 'admin', mode);
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
    return { ok: true, filesDeleted: files, mode: mode };
  });
}

function retentionDue_() {
  var s = getSettingsSafe_();
  var rej = toInt_(s.RETENTION_REJECTED_DAYS, 0), paid = toInt_(s.RETENTION_PAID_DAYS, 0);
  var now = Date.now();
  return readAll_(APP.SHEETS.CUSTOMERS).filter(function (c) {
    var photos = toInt_(c['Product Photos'], 0) + toInt_(c['Screenshots'], 0);
    if (!photos) return false;
    var age = (now - toTime_(c['Last Updated'] || c['Submission Date'])) / 86400000;
    return (c['Status'] === APP.STATUS.REJECTED && rej > 0 && age >= rej) ||
      (c['Status'] === APP.STATUS.PAID && paid > 0 && age >= paid);
  });
}

/** Deletes photos (not records) that passed the retention period. Runs nightly and on demand. */
function runRetention_(startedAt) {
  startedAt = startedAt || Date.now();
  var due = retentionDue_();
  var done = 0;
  for (var i = 0; i < due.length && Date.now() - startedAt < 4.5 * 60 * 1000 && done < 40; i++) {
    var c = due[i];
    var n = 0;
    findRowsBy_(APP.SHEETS.UPLOADS, 'Tracking ID', c['Tracking ID']).forEach(function (u) {
      if (u['Status'] === 'Deleted') return;
      deleteUpload_(u, findCustomerBy_('Tracking ID', c['Tracking ID']));
      n++;
    });
    if (n) {
      logDeletion_(c['Tracking ID'], 'Photos (retention rule)', n, 'rule', c['Status']);
      logActivity_(c['Tracking ID'], 'Photos deleted by retention rule', '', '', 'rule', n + ' file(s)');
    }
    done++;
  }
  return { processed: done, remaining: Math.max(0, due.length - done) };
}

function adm_storage(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var s = getSettings_();
    var log = readAll_(APP.SHEETS.DELETIONS)
      .sort(function (a, b) { return toTime_(b['Timestamp']) - toTime_(a['Timestamp']) || b._row - a._row; })
      .slice(0, 200).map(function (r) {
        return { at: fmtDate_(r['Timestamp'], true), trackingId: r['Tracking ID'], what: r['What'], files: r['Files Deleted'], by: r['By'], note: r['Note'] };
      });
    var storage = null;
    try { storage = { used: DriveApp.getStorageUsed(), limit: DriveApp.getStorageLimit() }; } catch (e) { storage = null; }
    var photoKb = 0, photoCount = 0;
    readAll_(APP.SHEETS.UPLOADS).forEach(function (u) { if (u['Status'] !== 'Deleted') { photoCount++; photoKb += Number(u['Size (KB)']) || 0; } });
    return {
      ok: true, storage: storage, photoCount: photoCount, photoKb: photoKb,
      retention: { rejectedDays: toInt_(s.RETENTION_REJECTED_DAYS, 0), paidDays: toInt_(s.RETENTION_PAID_DAYS, 0) },
      dueCount: retentionDue_().length, log: log
    };
  });
}

function setSetting_(key, value) {
  var sh = getSheet_(APP.SHEETS.SETTINGS);
  var last = sh.getLastRow();
  var cell = last > 1 ? sh.getRange(2, 1, last - 1, 1).createTextFinder(key).matchEntireCell(true).matchCase(true).findNext() : null;
  if (cell) sh.getRange(cell.getRow(), 2).setValue(txt_(value));
  else sh.appendRow([key, txt_(value), '']);
  CacheService.getScriptCache().remove('settings_v1');
}

function adm_saveRetention(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var r = toInt_(req.rejectedDays, -1), p = toInt_(req.paidDays, -1);
    if (r < 0 || r > 3650 || p < 0 || p > 3650) throw userError_('DAYS', 'Days must be between 0 (off) and 3650.');
    setSetting_('RETENTION_REJECTED_DAYS', String(r));
    setSetting_('RETENTION_PAID_DAYS', String(p));
    logActivity_('', 'Retention settings changed', '', '', 'admin', 'Rejected: ' + r + ' days, Paid: ' + p + ' days');
    return { ok: true, dueCount: retentionDue_().length };
  });
}

function adm_runRetention(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(25000)) throw userError_('BUSY', MSG.BUSY);
    try { return { ok: true, result: runRetention_(Date.now()) }; } finally { lock.releaseLock(); }
  });
}

/** req = { session, q, page } – newest first, 50 per page */
function adm_listActivity(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var q = String(req.q || '').trim().toLowerCase();
    var rows = readAll_(APP.SHEETS.ACTIVITY).filter(function (a) {
      return !q || String(a['Tracking ID']).toLowerCase().indexOf(q) >= 0 || String(a['Admin Action']).toLowerCase().indexOf(q) >= 0 ||
        String(a['Actor']).toLowerCase() === q;
    }).sort(function (a, b) { return toTime_(b['Timestamp']) - toTime_(a['Timestamp']) || b._row - a._row; });
    var size = 50, pages = Math.max(1, Math.ceil(rows.length / size));
    var page = Math.min(Math.max(1, toInt_(req.page, 1)), pages);
    return {
      ok: true, total: rows.length, page: page, pages: pages,
      rows: rows.slice((page - 1) * size, page * size).map(function (a) {
        return { at: fmtDate_(a['Timestamp'], true), trackingId: a['Tracking ID'], action: a['Admin Action'],
          prev: a['Previous Status'], next: a['New Status'], actor: a['Actor'], note: a['Note'] };
      })
    };
  });
}

var EDITABLE_SETTINGS = {
  ACCEPTING_SUBMISSIONS: { type: 'bool', label: 'Accept new submissions' },
  REVIEW_TIME_TEXT: { type: 'text', max: 40, label: 'Review time shown to customers' },
  CONTACT_TEXT: { type: 'text', max: 100, label: 'Contact line on customer pages' },
  REWARD_AMOUNT: { type: 'int', min: 0, max: 100000, label: 'Default reward (₹)' },
  MAX_PRODUCT_PHOTOS: { type: 'int', min: 1, max: 10, label: 'Product photos per submission' },
  MAX_SCREENSHOTS: { type: 'int', min: 0, max: 3, label: 'Review screenshots (0 hides it)' },
  MAX_EXTRA_PHOTOS: { type: 'int', min: 0, max: 10, label: 'Extra photos after info request' },
  MAX_SUBMISSIONS_PER_MOBILE_PER_DAY: { type: 'int', min: 1, max: 50, label: 'Submissions per mobile per day' },
  REPLY_TEMPLATES: { type: 'text', max: 2000, label: 'Quick replies (one per line)' },
  PUBLIC_URL: { type: 'url', label: 'Public website address (optional)' }
};

function adm_getSettings(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var s = getSettings_();
    var out = {};
    Object.keys(EDITABLE_SETTINGS).forEach(function (k) {
      out[k] = { value: String(s[k] == null ? '' : s[k]).replace(/\\n/g, '\n'), type: EDITABLE_SETTINGS[k].type, label: EDITABLE_SETTINGS[k].label };
    });
    return { ok: true, settings: out };
  });
}

/** req = { session, values: { KEY: value, … } } – only EDITABLE_SETTINGS keys, each validated. */
function adm_saveSettings(req) {
  return safe_(function () {
    req = req || {};
    requireAdmin_(req.session);
    var values = req.values || {};
    var clean = {};
    Object.keys(values).forEach(function (k) {
      var spec = EDITABLE_SETTINGS[k];
      if (!spec) throw userError_('KEY', 'Unknown setting: ' + k);
      var v = values[k];
      if (spec.type === 'bool') clean[k] = (v === true || String(v).toUpperCase() === 'TRUE') ? 'TRUE' : 'FALSE';
      if (spec.type === 'text') clean[k] = String(v == null ? '' : v).replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim().slice(0, spec.max);
      if (spec.type === 'int') {
        var n = parseInt(v, 10);
        if (isNaN(n) || n < spec.min || n > spec.max) throw userError_('VALUE', spec.label + ': enter a number from ' + spec.min + ' to ' + spec.max + '.');
        clean[k] = String(n);
      }
      if (spec.type === 'url') {
        var u = String(v || '').trim();
        if (u && !/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~\/-]*)?$/.test(u)) throw userError_('VALUE', spec.label + ': use a full https:// address or leave it empty.');
        clean[k] = u;
      }
    });
    Object.keys(clean).forEach(function (k) { setSetting_(k, clean[k]); });
    logActivity_('', 'Settings changed', '', '', 'admin', Object.keys(clean).join(', '));
    return { ok: true };
  });
}
