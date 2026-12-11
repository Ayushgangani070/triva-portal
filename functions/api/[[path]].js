/**
 * TRIVA SOLUTION – Cloudflare backend (Pages Functions + D1 + R2)
 * ----------------------------------------------------------------
 * POST /api            JSON  {"fn": "...", "arg": ...}
 * POST /api            multipart (photo uploads): fields meta (JSON), file, thumb
 * GET  /api/img/<id>   a photo for the admin, with a short-lived signed link
 *
 * Bindings (Cloudflare Pages → Settings → Bindings):
 *   DB      D1 database
 *   PHOTOS  R2 bucket
 * Variable (Settings → Variables and secrets, type Secret):
 *   ADMIN_SETUP_CODE   one-time code used to create the first admin password
 *
 * Tables are created automatically on the first request.
 */

/* ===================================================================== *
 * 1. CONSTANTS
 * ===================================================================== */

const STATUS = {
  RECEIVED: 'Submission Received',
  VERIFYING: 'Under Verification',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PROCESSING: 'Reward Processing',
  PAID: 'Reward Paid'
};
const STATUS_LIST = Object.values(STATUS);
const MARKETPLACES = ['Meesho', 'Flipkart', 'Other'];
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp'];
const KINDS = { product: 'Product Photo', screenshot: 'Review Screenshot' };
const TZ = 'Asia/Kolkata';
const DAY = 86400000;

const MSG = {
  BUSY: "We're a bit busy right now. Please try again in a minute.",
  TOO_MANY: 'Too many tries. Please wait 15 minutes and try again.',
  NOT_FOUND: "We couldn't find a submission with these details.",
  SERVER: 'Something went wrong on our side. Please try again.',
  EXPIRED: 'Your session expired. Please start again from the first step.'
};

const DEFAULT_SETTINGS = {
  ACCEPTING_SUBMISSIONS: 'TRUE',
  REVIEW_TIME_TEXT: '2-3 days',
  MAX_PRODUCT_PHOTOS: '5',
  MAX_SCREENSHOTS: '1',
  MAX_ORIGINAL_MB: '15',
  IMAGE_MAX_PX: '1600',
  MAX_UPLOAD_KB: '2500',
  MAX_SUBMISSIONS_PER_MOBILE_PER_DAY: '3',
  DRAFT_EXPIRY_HOURS: '24',
  CONTACT_TEXT: '',
  REWARD_AMOUNT: '50',
  MAX_EXTRA_PHOTOS: '5',
  RETENTION_REJECTED_DAYS: '0',
  RETENTION_PAID_DAYS: '0',
  REPLY_TEMPLATES: 'Thank you! We are checking your photos.\nPlease add a clearer photo of the product.\nYour reward has been sent. Thank you!',
  PUBLIC_URL: ''
};

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS customers (
    tracking_id TEXT PRIMARY KEY, customer_id TEXT, token TEXT UNIQUE NOT NULL, name TEXT, mobile TEXT NOT NULL,
    marketplace TEXT, marketplace_other TEXT, order_id TEXT, order_key TEXT UNIQUE NOT NULL,
    submitted_at INTEGER, status TEXT, feedback TEXT, data_consent INTEGER, promo_consent INTEGER,
    product_photos INTEGER DEFAULT 0, screenshots INTEGER DEFAULT 0, updated_at INTEGER,
    rejection_reason TEXT DEFAULT '', info_request TEXT DEFAULT '', admin_notes TEXT DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_customers_mobile ON customers(mobile)`,
  `CREATE INDEX IF NOT EXISTS idx_customers_submitted ON customers(submitted_at)`,
  `CREATE TABLE IF NOT EXISTS uploads (
    upload_id TEXT PRIMARY KEY, tracking_id TEXT, r2_key TEXT, thumb_key TEXT, file_name TEXT, file_type TEXT,
    mime TEXT, size_kb INTEGER, uploaded_at INTEGER, status TEXT DEFAULT 'Active')`,
  `CREATE INDEX IF NOT EXISTS idx_uploads_tracking ON uploads(tracking_id)`,
  `CREATE TABLE IF NOT EXISTS drafts (draft_id TEXT PRIMARY KEY, created_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS draft_files (
    file_key TEXT PRIMARY KEY, draft_id TEXT, kind TEXT, mime TEXT, size INTEGER, r2_key TEXT, thumb_key TEXT, created_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_draft_files ON draft_files(draft_id)`,
  `CREATE TABLE IF NOT EXISTS messages (
    message_id TEXT PRIMARY KEY, tracking_id TEXT, sender TEXT, body TEXT, created_at INTEGER, read INTEGER DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_tracking ON messages(tracking_id)`,
  `CREATE TABLE IF NOT EXISTS cashback (
    tracking_id TEXT PRIMARY KEY, amount REAL, method TEXT DEFAULT 'UPI', reference TEXT DEFAULT '', status TEXT,
    paid_at INTEGER, upi TEXT DEFAULT '', upi_name TEXT DEFAULT '', remarks TEXT DEFAULT '', updated_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS activity (
    activity_id TEXT PRIMARY KEY, tracking_id TEXT, action TEXT, prev TEXT, next TEXT, created_at INTEGER, actor TEXT, note TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_activity_tracking ON activity(tracking_id)`,
  `CREATE TABLE IF NOT EXISTS deletions (
    deletion_id TEXT PRIMARY KEY, created_at INTEGER, tracking_id TEXT, what TEXT, files INTEGER, by_who TEXT, note TEXT)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER, expires_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, expires_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS ledger (
    ledger_id TEXT PRIMARY KEY, tracking_id TEXT, order_id TEXT, marketplace TEXT, amount REAL, paid_at INTEGER, reference TEXT, purged_at INTEGER)`
];

/* ===================================================================== *
 * 2. SMALL HELPERS
 * ===================================================================== */

class UserError extends Error {
  constructor(code, message, extra) { super(message); this.code = code; this.extra = extra; }
}
const fail = (code, message) => { throw new UserError(code, message); };

const SEC_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer'
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: SEC_HEADERS });

function hex(bytes) { return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''); }
function randHex(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return hex(a); }
function upperId(prefix) { return prefix + '-' + randHex(5).toUpperCase(); }

async function sha256Hex(text) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}
function toInt(v, d) { const n = parseInt(v, 10); return Number.isNaN(n) ? d : n; }
function isTrue(v) { return String(v).toUpperCase() === 'TRUE'; }
function isToken(t) { return /^[a-f0-9]{64}$/.test(String(t || '')); }
function isDraftId(t) { return /^[a-f0-9]{32}$/.test(String(t || '')); }
function maskMobile(m) { m = String(m || ''); return m ? '••••••' + m.slice(-4) : ''; }
function maskUpi(u) {
  u = String(u || ''); const at = u.indexOf('@');
  if (!u) return '';
  return at < 1 ? '••••' : u.slice(0, Math.min(2, at)) + '••••' + u.slice(at);
}
function extFor(mime) { return mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg'; }

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function istParts(ts) {
  const d = new Date(Number(ts) + 5.5 * 3600000); // IST has no daylight saving
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}
function fmt(ts, withTime) {
  if (!ts) return '';
  const p = istParts(ts);
  let s = String(p.d).padStart(2, '0') + ' ' + MON[p.m] + ' ' + p.y;
  if (withTime) s += ', ' + String((p.h % 12) || 12).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0') + ' ' + (p.h < 12 ? 'AM' : 'PM');
  return s;
}
function ymd(ts) { const p = istParts(ts); return p.y + '-' + String(p.m + 1).padStart(2, '0') + '-' + String(p.d).padStart(2, '0'); }

function normaliseMobile(v) {
  let m = String(v || '').replace(/\D/g, '');
  if (m.length === 12 && m.startsWith('91')) m = m.slice(2);
  if (m.length === 11 && m[0] === '0') m = m.slice(1);
  return m;
}

function magicMatches(b, mime) {
  if (!b || b.length < 12) return false;
  if (mime === 'image/jpeg') return b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF;
  if (mime === 'image/png') return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47;
  if (mime === 'image/webp') return b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  return false;
}

function validateDetails(input) {
  input = input || {};
  const marketplace = String(input.marketplace || '');
  if (!MARKETPLACES.includes(marketplace)) fail('MARKETPLACE', 'Please choose where you bought from.');
  let other = '';
  if (marketplace === 'Other') {
    other = cleanText(input.marketplaceOther, 40);
    if (!other) fail('MARKETPLACE_OTHER', 'Please tell us where you bought from.');
  }
  const orderId = String(input.orderId || '').toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9-]{6,30}$/.test(orderId)) fail('ORDER', 'Please enter a valid order ID (6 to 30 letters or numbers).');
  const mobile = normaliseMobile(input.mobile);
  if (!/^[6-9]\d{9}$/.test(mobile)) fail('MOBILE', 'Please enter a valid 10-digit mobile number.');
  return { marketplace, other, orderId, mobile, name: cleanText(input.name, 60), orderKey: marketplace.toUpperCase() + '|' + orderId };
}

/* ===================================================================== *
 * 3. DATABASE ACCESS
 * ===================================================================== */

let schemaReady = false;
let settingsCache = null;

async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  await db.batch(Object.keys(DEFAULT_SETTINGS).map((k) =>
    db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?1, ?2)').bind(k, DEFAULT_SETTINGS[k])));
  schemaReady = true;
}

async function getSettings(c) {
  if (settingsCache && Date.now() - settingsCache.at < 30000) return settingsCache.s;
  const { results } = await c.db.prepare('SELECT key, value FROM settings').all();
  const s = Object.assign({}, DEFAULT_SETTINGS);
  results.forEach((r) => { s[r.key] = r.value; });
  settingsCache = { at: Date.now(), s };
  return s;
}

async function setSetting(c, key, value) {
  await c.db.prepare('INSERT INTO settings(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, String(value)).run();
  settingsCache = null;
}

async function kvGet(c, key) {
  const r = await c.db.prepare('SELECT value, expires_at FROM kv WHERE key = ?1').bind(key).first();
  if (!r) return null;
  if (r.expires_at && r.expires_at < Date.now()) return null;
  return r.value;
}
async function kvSet(c, key, value, ttlSec) {
  await c.db.prepare('INSERT INTO kv(key, value, expires_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at')
    .bind(key, String(value), ttlSec ? Date.now() + ttlSec * 1000 : 0).run();
}
async function kvDel(c, key) { await c.db.prepare('DELETE FROM kv WHERE key = ?1').bind(key).run(); }

/** Atomic counter with a time window. Throws RATE_LIMIT once max is passed. */
async function rateLimit(c, key, max, seconds, message) {
  const now = Date.now();
  const r = await c.db.prepare(
    `INSERT INTO kv(key, value, expires_at) VALUES (?1, '1', ?2)
     ON CONFLICT(key) DO UPDATE SET
       value = CASE WHEN kv.expires_at < ?3 THEN '1' ELSE CAST(CAST(kv.value AS INTEGER) + 1 AS TEXT) END,
       expires_at = CASE WHEN kv.expires_at < ?3 THEN ?2 ELSE kv.expires_at END
     RETURNING value`).bind('rl:' + key, now + seconds * 1000, now).first();
  if (toInt(r && r.value, 0) > max) fail('RATE_LIMIT', message);
}

async function counter(c, key) { return toInt(await kvGet(c, key), 0); }
async function bump(c, key, ttlSec) {
  const now = Date.now();
  await c.db.prepare(
    `INSERT INTO kv(key, value, expires_at) VALUES (?1, '1', ?2)
     ON CONFLICT(key) DO UPDATE SET value = CASE WHEN kv.expires_at < ?3 THEN '1' ELSE CAST(CAST(kv.value AS INTEGER) + 1 AS TEXT) END,
       expires_at = CASE WHEN kv.expires_at < ?3 THEN ?2 ELSE kv.expires_at END`).bind(key, now + ttlSec * 1000, now).run();
}

async function nextTrackingId(c) {
  const y = istParts(Date.now()).y;
  const r = await c.db.prepare(
    `INSERT INTO kv(key, value, expires_at) VALUES (?1, '1', 0)
     ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(kv.value AS INTEGER) + 1 AS TEXT) RETURNING value`).bind('seq:' + y).first();
  return 'TRV-' + y + '-' + String(r.value).padStart(5, '0');
}

const getCustomer = (c, field, value) =>
  c.db.prepare(`SELECT * FROM customers WHERE ${field} = ?1`).bind(value).first();

function activityStmt(c, trackingId, action, prev, next, actor, note) {
  return c.db.prepare('INSERT INTO activity VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(upperId('ACT'), trackingId || '', action, prev || '', next || '', Date.now(), actor || 'admin', note || '');
}
function messageStmt(c, trackingId, sender, body) {
  return c.db.prepare('INSERT INTO messages VALUES (?1, ?2, ?3, ?4, ?5, 0)').bind(upperId('MSG'), trackingId, sender, body, Date.now());
}

function publicBase(c, s) {
  const p = String(s.PUBLIC_URL || '').trim();
  if (/^https:\/\/[^\s?#"'<>]+$/.test(p)) return p.replace(/\/?$/, '/');
  return c.origin + '/';
}
const trackUrl = (c, s, token) => publicBase(c, s) + '?t=' + token;

/* ===================================================================== *
 * 4. CUSTOMER API
 * ===================================================================== */

async function api_config(c) {
  const s = await getSettings(c);
  return {
    ok: true, reviewTime: s.REVIEW_TIME_TEXT, contact: s.CONTACT_TEXT, accepting: isTrue(s.ACCEPTING_SUBMISSIONS),
    limits: {
      maxProduct: toInt(s.MAX_PRODUCT_PHOTOS, 5), maxShots: toInt(s.MAX_SCREENSHOTS, 1), maxOriginalMb: toInt(s.MAX_ORIGINAL_MB, 15),
      imageMaxPx: toInt(s.IMAGE_MAX_PX, 1600), maxUploadKb: toInt(s.MAX_UPLOAD_KB, 2500)
    }
  };
}

async function duplicateResponse(c, s, existing, mobile) {
  if (existing.mobile === mobile) {
    return { ok: false, code: 'DUPLICATE', canTrack: true, trackingId: existing.tracking_id, trackUrl: trackUrl(c, s, existing.token), message: 'This order already has a submission.' };
  }
  return { ok: false, code: 'DUPLICATE', canTrack: false, message: 'This order was already submitted with a different mobile number. If this is a mistake, please contact us.' };
}

async function api_checkDetails(c, input) {
  const s = await getSettings(c);
  if (!isTrue(s.ACCEPTING_SUBMISSIONS)) fail('PAUSED', 'We are not accepting new submissions right now. Please try again later.');
  input = input || {};
  const d = validateDetails(input);
  await rateLimit(c, 'draft_m_' + d.mobile, 10, 3600, MSG.TOO_MANY);
  await rateLimit(c, 'draft_global', 300, 600, MSG.BUSY);
  const existing = await getCustomer(c, 'order_key', d.orderKey);
  if (existing) return duplicateResponse(c, s, existing, d.mobile);
  if (await counter(c, 'sub_m:' + d.mobile) >= toInt(s.MAX_SUBMISSIONS_PER_MOBILE_PER_DAY, 3)) {
    fail('LIMIT', "This mobile number has reached today's submission limit. Please try again tomorrow.");
  }
  c.later(cleanupDrafts(c));
  if (isDraftId(input.draftId)) {
    const dr = await c.db.prepare('SELECT draft_id FROM drafts WHERE draft_id = ?1').bind(input.draftId).first();
    if (dr) return { ok: true, draftId: input.draftId };
  }
  const draftId = randHex(16);
  await c.db.prepare('INSERT INTO drafts VALUES (?1, ?2)').bind(draftId, Date.now()).run();
  return { ok: true, draftId };
}

async function requireDraft(c, draftId) {
  if (!isDraftId(draftId)) fail('DRAFT_EXPIRED', MSG.EXPIRED);
  const dr = await c.db.prepare('SELECT * FROM drafts WHERE draft_id = ?1').bind(draftId).first();
  if (!dr) fail('DRAFT_EXPIRED', MSG.EXPIRED);
  return dr;
}

/** Reads and checks an uploaded image (multipart file). */
async function readImage(c, s, file, mime, label) {
  if (!file || typeof file.arrayBuffer !== 'function') fail('EMPTY', 'This photo is empty. Please choose another.');
  mime = String(mime || file.type || '').toLowerCase();
  if (!ALLOWED_MIME.includes(mime)) fail('TYPE', 'Please choose a JPG, PNG or WEBP photo.');
  const maxBytes = toInt(s.MAX_UPLOAD_KB, 2500) * 1024;
  if (file.size > maxBytes) fail('SIZE', 'This photo is too large. Please choose a smaller one.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) fail('EMPTY', 'This photo is empty. Please choose another.');
  if (!magicMatches(bytes, mime)) fail('TYPE', label || 'This file is not a valid photo. Please choose a JPG or PNG.');
  return { bytes, mime };
}

async function readThumb(file) {
  if (!file || typeof file.arrayBuffer !== 'function' || file.size > 200 * 1024) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  return magicMatches(bytes, 'image/jpeg') ? bytes : null;
}

async function api_uploadPhoto(c, req, files) {
  req = req || {};
  const s = await getSettings(c);
  await requireDraft(c, req.draftId);
  const kind = String(req.kind || '');
  if (!KINDS[kind]) fail('KIND', 'Unknown photo type.');
  const img = await readImage(c, s, files.file, req.mimeType);
  await rateLimit(c, 'upl_' + req.draftId, 40, 21600, 'Too many uploads. Please refresh the page and start again.');
  const n = await c.db.prepare('SELECT COUNT(*) AS n FROM draft_files WHERE draft_id = ?1 AND kind = ?2').bind(req.draftId, kind).first();
  const max = kind === 'product' ? toInt(s.MAX_PRODUCT_PHOTOS, 5) : toInt(s.MAX_SCREENSHOTS, 1);
  if (n.n >= max) {
    fail('LIMIT', kind === 'product' ? 'You can add up to ' + max + ' product photos.' : 'You can add up to ' + max + ' review screenshot' + (max === 1 ? '.' : 's.'));
  }
  const key = randHex(8);
  const r2Key = 'photos/' + req.draftId + '/' + key + '.' + extFor(img.mime);
  const thumb = await readThumb(files.thumb);
  const thumbKey = thumb ? 'thumbs/' + req.draftId + '/' + key + '.jpg' : null;
  await c.r2.put(r2Key, img.bytes, { httpMetadata: { contentType: img.mime } });
  if (thumb) await c.r2.put(thumbKey, thumb, { httpMetadata: { contentType: 'image/jpeg' } });
  await c.db.prepare('INSERT INTO draft_files VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(key, req.draftId, kind, img.mime, img.bytes.length, r2Key, thumbKey, Date.now()).run();
  return { ok: true, key };
}

async function api_removePhoto(c, req) {
  req = req || {};
  if (!/^[a-f0-9]{16}$/.test(String(req.key || ''))) return { ok: true };
  await requireDraft(c, req.draftId);
  const f = await c.db.prepare('SELECT * FROM draft_files WHERE file_key = ?1 AND draft_id = ?2').bind(req.key, req.draftId).first();
  if (f) {
    await c.r2.delete([f.r2_key, f.thumb_key].filter(Boolean));
    await c.db.prepare('DELETE FROM draft_files WHERE file_key = ?1').bind(req.key).run();
  }
  return { ok: true };
}

async function api_submit(c, req) {
  req = req || {};
  const s = await getSettings(c);
  if (!isTrue(s.ACCEPTING_SUBMISSIONS)) fail('PAUSED', 'We are not accepting new submissions right now. Please try again later.');
  if (req.website) fail('SPAM', MSG.SERVER);
  const d = validateDetails(req);
  if (req.consentData !== true) fail('CONSENT', 'Please tick the box to agree before submitting.');
  const feedback = cleanText(req.feedback, 1000);
  const promo = req.consentPromo === true;

  const already = await getCustomer(c, 'order_key', d.orderKey);
  if (already) return duplicateResponse(c, s, already, d.mobile);

  const draft = await requireDraft(c, req.draftId);
  if (Date.now() - draft.created_at < 8000) fail('TOO_FAST', 'Please check your photos and tap Submit again.');
  const { results: files } = await c.db.prepare('SELECT * FROM draft_files WHERE draft_id = ?1 ORDER BY created_at, file_key').bind(req.draftId).all();
  const products = files.filter((f) => f.kind === 'product');
  const shots = files.filter((f) => f.kind === 'screenshot');
  if (!products.length) fail('NO_PHOTO', 'Please add at least one product photo.');
  if (products.length > toInt(s.MAX_PRODUCT_PHOTOS, 5) || shots.length > toInt(s.MAX_SCREENSHOTS, 1)) fail('LIMIT', 'Too many photos. Please remove some and try again.');
  if (await counter(c, 'sub_m:' + d.mobile) >= toInt(s.MAX_SUBMISSIONS_PER_MOBILE_PER_DAY, 3)) {
    fail('LIMIT', "This mobile number has reached today's submission limit. Please try again tomorrow.");
  }

  const trackingId = await nextTrackingId(c);
  const token = randHex(32);
  const now = Date.now();
  const stmts = [
    c.db.prepare(`INSERT INTO customers (tracking_id, customer_id, token, name, mobile, marketplace, marketplace_other, order_id, order_key,
      submitted_at, status, feedback, data_consent, promo_consent, product_photos, screenshots, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, ?14, ?15, ?10)`)
      .bind(trackingId, upperId('CUS'), token, d.name, d.mobile, d.marketplace, d.other, d.orderId, d.orderKey,
        now, STATUS.RECEIVED, feedback, promo ? 1 : 0, products.length, shots.length)
  ];
  const addUploads = (list, base, label) => list.forEach((f, i) => {
    const name = base + (list.length > 1 || label === KINDS.product ? '_' + (i + 1) : '') + '.' + extFor(f.mime);
    stmts.push(c.db.prepare('INSERT INTO uploads VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)')
      .bind(upperId('UPL'), trackingId, f.r2_key, f.thumb_key, name, label, f.mime, Math.round(f.size / 1024), now, 'Active'));
  });
  addUploads(products, 'Product_Photo', KINDS.product);
  addUploads(shots, 'Review_Screenshot', KINDS.screenshot);
  stmts.push(activityStmt(c, trackingId, 'Submission created by customer', '', STATUS.RECEIVED, 'customer', ''));
  stmts.push(c.db.prepare('DELETE FROM draft_files WHERE draft_id = ?1').bind(req.draftId));
  stmts.push(c.db.prepare('DELETE FROM drafts WHERE draft_id = ?1').bind(req.draftId));
  try {
    await c.db.batch(stmts); // one transaction: all or nothing
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) {
      const ex = await getCustomer(c, 'order_key', d.orderKey);
      if (ex) return duplicateResponse(c, s, ex, d.mobile);
    }
    throw e;
  }
  await bump(c, 'sub_m:' + d.mobile, 86400);
  return { ok: true, trackingId, trackUrl: trackUrl(c, s, token), reviewTime: s.REVIEW_TIME_TEXT };
}

async function publicView(c, row, markRead) {
  const s = await getSettings(c);
  const id = row.tracking_id;
  const [hist, cb, msgs, extra] = await Promise.all([
    c.db.prepare("SELECT next, created_at FROM activity WHERE tracking_id = ?1 AND next != '' ORDER BY created_at DESC, rowid DESC").bind(id).all(),
    c.db.prepare('SELECT * FROM cashback WHERE tracking_id = ?1').bind(id).first(),
    c.db.prepare('SELECT sender, body, created_at FROM messages WHERE tracking_id = ?1 ORDER BY created_at, rowid').bind(id).all(),
    c.db.prepare("SELECT COUNT(*) AS n FROM uploads WHERE tracking_id = ?1 AND file_name LIKE 'Extra_Photo%'").bind(id).first()
  ]);
  if (markRead) c.later(c.db.prepare("UPDATE messages SET read = 1 WHERE tracking_id = ?1 AND sender = 'Admin' AND read = 0").bind(id).run());
  const status = row.status;
  const extraUsed = extra ? extra.n : 0;
  return {
    trackingId: id,
    marketplace: row.marketplace === 'Other' && row.marketplace_other ? row.marketplace_other : row.marketplace,
    orderId: row.order_id,
    submittedAt: fmt(row.submitted_at),
    status,
    rejectionReason: status === STATUS.REJECTED ? row.rejection_reason || '' : '',
    infoRequest: status === STATUS.VERIFYING ? row.info_request || '' : '',
    productPhotos: row.product_photos || 0,
    screenshots: row.screenshots || 0,
    mobileMasked: maskMobile(row.mobile),
    reward: cb ? {
      status: cb.status, amount: cb.amount == null ? null : Number(cb.amount), paidOn: cb.paid_at ? fmt(cb.paid_at) : '',
      refLast4: cb.reference ? String(cb.reference).slice(-4) : '', upiMasked: maskUpi(cb.upi),
      canEditUpi: cb.status !== 'Paid' && cb.status !== 'Processing'
    } : null,
    history: hist.results.map((h) => ({ status: h.next, at: fmt(h.created_at, true) })),
    reviewTime: s.REVIEW_TIME_TEXT,
    messages: msgs.results.map((m) => ({ from: m.sender === 'Admin' ? 'admin' : 'customer', text: m.body, at: fmt(m.created_at, true) })),
    canReply: true,
    resubmitAllowed: status === STATUS.REJECTED && String(row.order_key).includes('#R'),
    canAddPhotos: status === STATUS.VERIFYING && !!row.info_request && extraUsed < toInt(s.MAX_EXTRA_PHOTOS, 5),
    extraPhotosLeft: Math.max(0, toInt(s.MAX_EXTRA_PHOTOS, 5) - extraUsed),
    rewardAmountDefault: toInt(s.REWARD_AMOUNT, 0)
  };
}

async function api_getTracking(c, token) {
  if (!isToken(token)) fail('NOT_FOUND', MSG.NOT_FOUND);
  await rateLimit(c, 'track_global', 1500, 60, MSG.BUSY);
  const row = await getCustomer(c, 'token', token);
  if (!row) fail('NOT_FOUND', MSG.NOT_FOUND);
  return { ok: true, data: await publicView(c, row, true) };
}

async function api_lookup(c, req) {
  req = req || {};
  const s = await getSettings(c);
  const mobile = normaliseMobile(req.mobile);
  if (!/^[6-9]\d{9}$/.test(mobile)) fail('MOBILE', 'Please enter a valid 10-digit mobile number.');
  let field, value;
  if (req.trackingId) {
    value = String(req.trackingId).trim().toUpperCase();
    if (!/^TRV-\d{4}-\d{5,}$/.test(value)) fail('TRACKING_ID', 'Please enter a Tracking ID like TRV-2026-00123.');
    field = 'tracking_id';
  } else {
    value = validateDetails({ marketplace: req.marketplace, marketplaceOther: 'x', orderId: req.orderId, mobile }).orderKey;
    field = 'order_key';
  }
  await rateLimit(c, 'lk_' + value, 5, 900, MSG.TOO_MANY);
  await rateLimit(c, 'lk_m_' + mobile, 10, 900, MSG.TOO_MANY);
  await rateLimit(c, 'lk_global', 300, 600, MSG.BUSY);
  const row = await getCustomer(c, field, value);
  if (!row || row.mobile !== mobile) fail('NOT_FOUND', MSG.NOT_FOUND);
  return { ok: true, data: await publicView(c, row, false), trackUrl: trackUrl(c, s, row.token) };
}

async function api_sendMessage(c, req) {
  req = req || {};
  if (!isToken(req.token)) fail('NOT_FOUND', MSG.NOT_FOUND);
  const text = cleanText(req.text, 500);
  if (!text) fail('EMPTY', 'Please write a message.');
  await rateLimit(c, 'msg_' + req.token, 20, 3600, 'You have sent many messages. Please wait a while.');
  const row = await getCustomer(c, 'token', req.token);
  if (!row) fail('NOT_FOUND', MSG.NOT_FOUND);
  await messageStmt(c, row.tracking_id, 'Customer', text).run();
  return { ok: true, data: await publicView(c, row, true) };
}

async function api_uploadExtra(c, req, files) {
  req = req || {};
  if (!isToken(req.token)) fail('NOT_FOUND', MSG.NOT_FOUND);
  const s = await getSettings(c);
  const img = await readImage(c, s, files.file, req.mimeType);
  await rateLimit(c, 'extra_' + req.token, 15, 3600, 'Too many uploads. Please wait a while.');
  const row = await getCustomer(c, 'token', req.token);
  if (!row) fail('NOT_FOUND', MSG.NOT_FOUND);
  if (row.status !== STATUS.VERIFYING || !row.info_request) fail('STATE', 'Adding photos is only possible when we ask for more information.');
  const used = (await c.db.prepare("SELECT COUNT(*) AS n FROM uploads WHERE tracking_id = ?1 AND file_name LIKE 'Extra_Photo%'").bind(row.tracking_id).first()).n;
  if (used >= toInt(s.MAX_EXTRA_PHOTOS, 5)) fail('LIMIT', 'You have already added the maximum number of photos.');
  const key = randHex(8);
  const r2Key = 'photos/' + row.tracking_id + '/extra-' + key + '.' + extFor(img.mime);
  const thumb = await readThumb(files.thumb);
  const thumbKey = thumb ? 'thumbs/' + row.tracking_id + '/extra-' + key + '.jpg' : null;
  await c.r2.put(r2Key, img.bytes, { httpMetadata: { contentType: img.mime } });
  if (thumb) await c.r2.put(thumbKey, thumb, { httpMetadata: { contentType: 'image/jpeg' } });
  const name = 'Extra_Photo_' + (used + 1) + '.' + extFor(img.mime);
  const now = Date.now();
  await c.db.batch([
    c.db.prepare('INSERT INTO uploads VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)')
      .bind(upperId('UPL'), row.tracking_id, r2Key, thumbKey, name, KINDS.product, img.mime, Math.round(img.bytes.length / 1024), now, 'Active'),
    c.db.prepare('UPDATE customers SET product_photos = product_photos + 1, updated_at = ?2 WHERE tracking_id = ?1').bind(row.tracking_id, now),
    messageStmt(c, row.tracking_id, 'Customer', '[Added a photo: ' + name + ']')
  ]);
  return { ok: true, data: await publicView(c, await getCustomer(c, 'token', req.token), true) };
}

async function api_saveUpi(c, req) {
  req = req || {};
  if (!isToken(req.token)) fail('NOT_FOUND', MSG.NOT_FOUND);
  const upi = String(req.upi || '').trim();
  if (!/^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9.-]{1,40}$/.test(upi)) fail('UPI', 'Please enter a valid UPI ID, like name@okaxis or 98765xxxxx@ybl.');
  await rateLimit(c, 'upi_' + req.token, 10, 3600, MSG.TOO_MANY);
  const row = await getCustomer(c, 'token', req.token);
  if (!row) fail('NOT_FOUND', MSG.NOT_FOUND);
  const cb = await c.db.prepare('SELECT * FROM cashback WHERE tracking_id = ?1').bind(row.tracking_id).first();
  if (!cb || (row.status !== STATUS.APPROVED && row.status !== STATUS.PROCESSING)) fail('STATE', 'You can add payment details after your submission is approved.');
  if (cb.status === 'Paid' || cb.status === 'Processing') fail('STATE', 'Your reward is already being sent. Message us if something is wrong.');
  await c.db.batch([
    c.db.prepare('UPDATE cashback SET upi = ?2, upi_name = ?3, updated_at = ?4 WHERE tracking_id = ?1').bind(row.tracking_id, upi, cleanText(req.upiName, 60), Date.now()),
    activityStmt(c, row.tracking_id, 'Customer added UPI details', '', '', 'customer', '')
  ]);
  return { ok: true, data: await publicView(c, row, false) };
}

/* ===================================================================== *
 * 5. ADMIN AUTHENTICATION
 * ===================================================================== */

const PBKDF2_ITER = 8000;
const SESSION_TTL = 6 * 3600 * 1000;

async function hashPassword(password, saltHex) {
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256);
  return hex(new Uint8Array(bits));
}
function safeEqual(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function newSession(c) {
  const token = randHex(32);
  await c.db.prepare('INSERT INTO sessions VALUES (?1, ?2, ?3)').bind(await sha256Hex(token), Date.now(), Date.now() + SESSION_TTL).run();
  return token;
}

async function requireAdmin(c, token) {
  if (!isToken(token)) fail('AUTH', 'Please sign in again.');
  const h = await sha256Hex(token);
  const sess = await c.db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?1').bind(h).first();
  if (!sess || sess.expires_at < Date.now()) fail('AUTH', 'Your session has ended. Please sign in again.');
  if (sess.expires_at - Date.now() < SESSION_TTL - 300000) {
    c.later(c.db.prepare('UPDATE sessions SET expires_at = ?2 WHERE token_hash = ?1').bind(h, Date.now() + SESSION_TTL).run());
  }
  await rateLimit(c, 'adm_calls', 3000, 60, MSG.BUSY);
}

function checkNewPassword(pw) {
  pw = String(pw || '');
  if (pw.length < 8) fail('WEAK', 'Use at least 8 characters.');
  if (pw.length > 100) fail('WEAK', 'Password is too long.');
  return pw;
}

async function adm_status(c) { return { ok: true, needsSetup: !(await kvGet(c, 'admin_hash')) }; }

async function adm_setupPassword(c, req) {
  req = req || {};
  if (await kvGet(c, 'admin_hash')) fail('EXISTS', 'An admin password is already set. Please sign in.');
  await rateLimit(c, 'adm_setup', 5, 900, MSG.TOO_MANY);
  const code = String(c.env.ADMIN_SETUP_CODE || '').trim().toUpperCase();
  if (!code) fail('CODE', 'ADMIN_SETUP_CODE is not set in Cloudflare yet (Pages → Settings → Variables and secrets).');
  if (!safeEqual(String(req.code || '').trim().toUpperCase(), code)) fail('CODE', 'Setup code is not correct.');
  const pw = checkNewPassword(req.password);
  const salt = randHex(16);
  await kvSet(c, 'admin_salt', salt);
  await kvSet(c, 'admin_hash', await hashPassword(pw, salt));
  return { ok: true, session: await newSession(c) };
}

async function adm_login(c, req) {
  req = req || {};
  const hash = await kvGet(c, 'admin_hash');
  if (!hash) fail('SETUP', 'Create your admin password first.');
  const fails = await counter(c, 'adm_fail');
  if (fails >= 5) fail('LOCKED', 'Too many wrong tries. Please wait 15 minutes.');
  if (!safeEqual(await hashPassword(String(req.password || ''), await kvGet(c, 'admin_salt')), hash)) {
    await bump(c, 'adm_fail', 900);
    fail('WRONG', 'Wrong password.' + (fails + 1 >= 3 ? ' ' + Math.max(0, 5 - fails - 1) + ' tries left.' : ''));
  }
  await kvDel(c, 'adm_fail');
  return { ok: true, session: await newSession(c) };
}

async function adm_logout(c, token) {
  if (isToken(token)) await c.db.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(await sha256Hex(token)).run();
  return { ok: true };
}

async function adm_changePassword(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  if (!safeEqual(await hashPassword(String(req.current || ''), await kvGet(c, 'admin_salt')), await kvGet(c, 'admin_hash'))) {
    fail('WRONG', 'Current password is not correct.');
  }
  const pw = checkNewPassword(req.next);
  const salt = randHex(16);
  await kvSet(c, 'admin_salt', salt);
  await kvSet(c, 'admin_hash', await hashPassword(pw, salt));
  await c.db.prepare('DELETE FROM sessions').run(); // sign out every device
  return { ok: true, session: await newSession(c) };
}

/* ===================================================================== *
 * 6. ADMIN DATA
 * ===================================================================== */

function marketplaceLabel(r) { return r.marketplace === 'Other' && r.marketplace_other ? 'Other: ' + r.marketplace_other : r.marketplace; }

async function unreadMap(c) {
  const { results } = await c.db.prepare("SELECT tracking_id, COUNT(*) AS n FROM messages WHERE sender = 'Customer' AND read = 0 GROUP BY tracking_id").all();
  const out = { total: 0, byId: {} };
  results.forEach((r) => { out.byId[r.tracking_id] = r.n; out.total += r.n; });
  return out;
}

function listRow(r, unread, repeat) {
  return {
    trackingId: r.tracking_id, name: r.name || '', mobileMasked: maskMobile(r.mobile), marketplace: marketplaceLabel(r),
    orderId: r.order_id, submittedAt: fmt(r.submitted_at), photos: (r.product_photos || 0) + (r.screenshots || 0),
    status: r.status, reward: r.reward_status || '', unread: unread[r.tracking_id] || 0,
    infoPending: r.status === STATUS.VERIFYING && !!r.info_request, repeatMobile: !!repeat[r.mobile]
  };
}

async function repeatMobiles(c, rows) {
  const mobiles = [...new Set(rows.map((r) => r.mobile))];
  if (!mobiles.length) return {};
  const ph = mobiles.map((_, i) => '?' + (i + 1)).join(',');
  const { results } = await c.db.prepare(`SELECT mobile, COUNT(*) AS n FROM customers WHERE mobile IN (${ph}) GROUP BY mobile HAVING n > 1`).bind(...mobiles).all();
  const out = {}; results.forEach((r) => { out[r.mobile] = true; }); return out;
}

async function adm_dashboard(c, session) {
  await requireAdmin(c, session);
  c.later(runRetentionIfDue(c));
  c.later(runMonthlyPurgeIfDue(c));
  const now = Date.now();
  const since = now - 30 * DAY;
  const [counts, markets, recent, paid, att1, att2, att3, days, unread, storage] = await Promise.all([
    c.db.prepare('SELECT status, COUNT(*) AS n FROM customers GROUP BY status').all(),
    c.db.prepare('SELECT marketplace, COUNT(*) AS n FROM customers GROUP BY marketplace').all(),
    c.db.prepare('SELECT c.*, cb.status AS reward_status FROM customers c LEFT JOIN cashback cb ON cb.tracking_id = c.tracking_id ORDER BY c.submitted_at DESC, c.rowid DESC LIMIT 10').all(),
    c.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amt FROM cashback WHERE status = 'Paid'").first(),
    c.db.prepare('SELECT COUNT(*) AS n FROM customers WHERE status = ?1 AND submitted_at < ?2').bind(STATUS.RECEIVED, now - 2 * DAY).first(),
    c.db.prepare("SELECT COUNT(*) AS n FROM customers WHERE status = ?1 AND info_request != ''").bind(STATUS.VERIFYING).first(),
    c.db.prepare("SELECT COUNT(*) AS n FROM cashback WHERE status IN ('Approved', 'Processing')").first(),
    c.db.prepare('SELECT submitted_at FROM customers WHERE submitted_at >= ?1').bind(since).all(),
    unreadMap(c),
    c.db.prepare("SELECT COALESCE(SUM(size_kb), 0) AS kb FROM uploads WHERE status = 'Active'").first()
  ]);
  const cnt = {}; STATUS_LIST.forEach((s) => { cnt[s] = 0; });
  let total = 0;
  counts.results.forEach((r) => { cnt[r.status] = r.n; total += r.n; });
  const byMarket = {}; markets.results.forEach((r) => { byMarket[r.marketplace || 'Other'] = r.n; });
  const dayList = []; const idx = {};
  for (let i = 29; i >= 0; i--) { const t = now - i * DAY; idx[ymd(t)] = dayList.length; const p = istParts(t); dayList.push({ label: String(p.d).padStart(2, '0') + ' ' + MON[p.m], n: 0 }); }
  days.results.forEach((r) => { const k = ymd(r.submitted_at); if (k in idx) dayList[idx[k]].n++; });
  const rep = await repeatMobiles(c, recent.results);
  return {
    ok: true, total, counts: cnt, cashbackPaidCount: paid.n, cashbackPaidAmount: paid.amt,
    attention: { oldPending: att1.n, infoWaiting: att2.n, approved: cnt[STATUS.APPROVED], unread: unread.total, rewardsToPay: att3.n },
    days: dayList, byMarket, recent: recent.results.map((r) => listRow(r, unread.byId, rep)),
    storage: { used: storage.kb * 1024, limit: 10 * 1024 * 1024 * 1024 }
  };
}

function searchWhere(q, params) {
  q = String(q || '').trim().toLowerCase();
  if (!q) return '';
  const digits = q.replace(/\D/g, '');
  const parts = [];
  params.push('%' + q.replace(/[%_]/g, '') + '%'); const p1 = params.length;
  params.push('%' + q.replace(/\s+/g, '').replace(/[%_]/g, '') + '%'); const p2 = params.length;
  parts.push(`LOWER(c.tracking_id) LIKE ?${p1}`, `LOWER(c.order_id) LIKE ?${p2}`, `LOWER(c.name) LIKE ?${p1}`);
  if (digits.length >= 4 && /^[\d\s+()-]+$/.test(q)) { params.push('%' + digits.slice(-10) + '%'); parts.push(`c.mobile LIKE ?${params.length}`); }
  return '(' + parts.join(' OR ') + ')';
}

async function adm_listSubmissions(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const params = []; const where = [];
  const status = String(req.status || 'All');
  if (status !== 'All') { params.push(status); where.push('c.status = ?' + params.length); }
  if (req.marketplace) { params.push(String(req.marketplace)); where.push('c.marketplace = ?' + params.length); }
  const sw = searchWhere(req.q, params); if (sw) where.push(sw);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const dir = req.sort === 'asc' ? 'ASC' : 'DESC';
  const size = 50;
  const totalRow = await c.db.prepare(`SELECT COUNT(*) AS n FROM customers c ${W}`).bind(...params).first();
  const pages = Math.max(1, Math.ceil(totalRow.n / size));
  const page = Math.min(Math.max(1, toInt(req.page, 1)), pages);
  const [rows, counts, unread] = await Promise.all([
    c.db.prepare(`SELECT c.*, cb.status AS reward_status FROM customers c LEFT JOIN cashback cb ON cb.tracking_id = c.tracking_id ${W}
      ORDER BY c.submitted_at ${dir}, c.rowid ${dir} LIMIT ${size} OFFSET ${(page - 1) * size}`).bind(...params).all(),
    c.db.prepare('SELECT status, COUNT(*) AS n FROM customers GROUP BY status').all(),
    unreadMap(c)
  ]);
  const cnt = { All: 0 }; STATUS_LIST.forEach((s) => { cnt[s] = 0; });
  counts.results.forEach((r) => { cnt[r.status] = r.n; cnt.All += r.n; });
  const rep = await repeatMobiles(c, rows.results);
  return { ok: true, rows: rows.results.map((r) => listRow(r, unread.byId, rep)), total: totalRow.n, page, pages, counts: cnt };
}

function cashbackView(cb) {
  if (!cb) return null;
  return {
    status: cb.status, amount: cb.amount == null ? null : Number(cb.amount), method: 'UPI', reference: cb.reference || '',
    paymentDate: cb.paid_at ? ymd(cb.paid_at) : '', paidOn: cb.paid_at ? fmt(cb.paid_at) : '',
    upi: cb.upi || '', upiName: cb.upi_name || '', remarks: cb.remarks || '', updated: fmt(cb.updated_at, true)
  };
}

async function replyTemplates(c) {
  const s = await getSettings(c);
  return String(s.REPLY_TEMPLATES || '').split(/\n|\\n/).map((t) => t.trim()).filter(Boolean).slice(0, 12);
}

async function thread(c, id, markCustomerRead) {
  const { results } = await c.db.prepare('SELECT * FROM messages WHERE tracking_id = ?1 ORDER BY created_at, rowid').bind(id).all();
  if (markCustomerRead && results.some((m) => m.sender === 'Customer' && !m.read)) {
    await c.db.prepare("UPDATE messages SET read = 1 WHERE tracking_id = ?1 AND sender = 'Customer'").bind(id).run();
  }
  return results.map((m) => ({ from: m.sender === 'Admin' ? 'admin' : 'customer', text: m.body, at: fmt(m.created_at, true) }));
}

async function adm_getSubmission(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const id = String(req.trackingId || '').toUpperCase();
  const r = await getCustomer(c, 'tracking_id', id);
  if (!r) fail('NOT_FOUND', 'This submission no longer exists.');
  const s = await getSettings(c);
  const [uploads, acts, others, cb, msgs, tpl] = await Promise.all([
    c.db.prepare("SELECT * FROM uploads WHERE tracking_id = ?1 AND status != 'Deleted' ORDER BY uploaded_at, rowid").bind(id).all(),
    c.db.prepare('SELECT * FROM activity WHERE tracking_id = ?1 ORDER BY created_at DESC, rowid DESC').bind(id).all(),
    c.db.prepare('SELECT tracking_id, status, order_id, submitted_at FROM customers WHERE mobile = ?1 AND tracking_id != ?2').bind(r.mobile, id).all(),
    c.db.prepare('SELECT * FROM cashback WHERE tracking_id = ?1').bind(id).first(),
    thread(c, id, true),
    replyTemplates(c)
  ]);
  return {
    ok: true,
    record: {
      trackingId: id, name: r.name, mobile: r.mobile, marketplace: marketplaceLabel(r), orderId: r.order_id,
      submittedAt: fmt(r.submitted_at, true), lastUpdated: fmt(r.updated_at, true), status: r.status, feedback: r.feedback,
      dataConsent: r.data_consent ? 'Yes' : 'No', promoConsent: r.promo_consent ? 'Yes' : 'No',
      rejectionReason: r.rejection_reason, infoRequest: r.info_request, notes: r.admin_notes,
      resubmitAllowed: String(r.order_key).includes('#R'), trackUrl: trackUrl(c, s, r.token),
      uploads: uploads.results.map((u) => ({ uploadId: u.upload_id, name: u.file_name, type: u.file_type, sizeKb: u.size_kb, uploadedAt: fmt(u.uploaded_at, true), driveUrl: '' })),
      activity: acts.results.map((a) => ({ action: a.action, prev: a.prev, next: a.next, at: fmt(a.created_at, true), actor: a.actor, note: a.note })),
      otherSubmissions: others.results.map((o) => ({ trackingId: o.tracking_id, status: o.status, orderId: o.order_id, submittedAt: fmt(o.submitted_at) })),
      cashback: cashbackView(cb), messages: msgs, templates: tpl
    }
  };
}

/* Signed, short-lived photo links (no Drive IDs or storage keys are ever sent). */
async function signingKey(c) {
  let secret = await kvGet(c, 'img_secret');
  if (!secret) { secret = randHex(32); await kvSet(c, 'img_secret', secret); }
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function signImg(c, uploadId, size, exp) {
  const key = await signingKey(c);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(uploadId + '|' + size + '|' + exp))));
}

async function adm_getPhoto(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const uploadId = String(req.uploadId || '');
  if (!/^UPL-[A-F0-9]{10}$/.test(uploadId)) fail('NOT_FOUND', 'Photo not found.');
  const u = await c.db.prepare('SELECT upload_id, status, file_name FROM uploads WHERE upload_id = ?1').bind(uploadId).first();
  if (!u || u.status === 'Deleted') fail('NOT_FOUND', 'Photo not found.');
  const size = req.size === 'thumb' ? 'thumb' : 'full';
  const exp = Date.now() + 15 * 60 * 1000;
  const sig = await signImg(c, uploadId, size, exp);
  return { ok: true, dataUrl: c.origin + '/api/img/' + uploadId + '?s=' + size + '&e=' + exp + '&g=' + sig, name: u.file_name };
}

async function serveImage(c, uploadId, url) {
  const size = url.searchParams.get('s') === 'thumb' ? 'thumb' : 'full';
  const exp = toInt(url.searchParams.get('e'), 0);
  const sig = String(url.searchParams.get('g') || '');
  if (!/^UPL-[A-F0-9]{10}$/.test(uploadId) || exp < Date.now() || !safeEqual(sig, await signImg(c, uploadId, size, exp))) {
    return new Response('Not found', { status: 404 });
  }
  const u = await c.db.prepare('SELECT * FROM uploads WHERE upload_id = ?1').bind(uploadId).first();
  if (!u || u.status === 'Deleted') return new Response('Not found', { status: 404 });
  const obj = await c.r2.get(size === 'thumb' && u.thumb_key ? u.thumb_key : u.r2_key);
  if (!obj) return new Response('Not found', { status: 404 });
  return new Response(obj.body, {
    headers: {
      'content-type': (obj.httpMetadata && obj.httpMetadata.contentType) || u.mime || 'image/jpeg',
      'cache-control': 'private, max-age=600',
      'content-disposition': 'inline; filename="' + u.tracking_id + '_' + u.file_name + '"',
      'x-content-type-options': 'nosniff'
    }
  });
}

const ADMIN_ACTIONS = {
  start_verification: { from: [STATUS.RECEIVED], to: STATUS.VERIFYING, label: 'Verification started' },
  approve: { from: [STATUS.VERIFYING], to: STATUS.APPROVED, label: 'Submission approved' },
  reject: { from: [STATUS.RECEIVED, STATUS.VERIFYING], to: STATUS.REJECTED, label: 'Submission rejected' },
  request_info: { from: [STATUS.RECEIVED, STATUS.VERIFYING], to: STATUS.VERIFYING, label: 'Additional information requested' },
  reopen: { from: [STATUS.REJECTED], to: STATUS.VERIFYING, label: 'Reopened for verification' },
  allow_resubmit: { from: [STATUS.REJECTED], to: STATUS.REJECTED, label: 'Customer allowed to submit this order again' }
};

async function adm_action(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const spec = ADMIN_ACTIONS[req.action];
  if (!spec) fail('ACTION', 'Unknown action.');
  const reason = cleanText(req.reason, 300);
  const message = cleanText(req.message, 500);
  if (req.action === 'reject' && !reason) fail('REASON', 'Please give a reason. The customer will see it.');
  if (req.action === 'request_info' && !message) fail('MESSAGE', 'Please write what the customer should send.');
  const id = String(req.trackingId || '').toUpperCase();
  const r = await getCustomer(c, 'tracking_id', id);
  if (!r) fail('NOT_FOUND', 'This submission no longer exists.');
  const prev = r.status;
  if (req.expectedStatus && req.expectedStatus !== prev) fail('CONFLICT', 'This submission was changed elsewhere (now "' + prev + '"). The page has been refreshed.');
  if (!spec.from.includes(prev)) fail('STATE', 'This action is not available while the status is "' + prev + '".');
  const now = Date.now();
  const s = await getSettings(c);
  const sets = ['status = ?2', 'updated_at = ?3'];
  const vals = [id, spec.to, now];
  const add = (col, v) => { vals.push(v); sets.push(col + ' = ?' + vals.length); };
  if (req.action === 'reject') { add('rejection_reason', reason); add('info_request', ''); }
  if (req.action === 'approve') { add('info_request', ''); add('rejection_reason', ''); }
  if (req.action === 'reopen') add('rejection_reason', '');
  if (req.action === 'request_info') add('info_request', message);
  if (req.action === 'allow_resubmit' && !String(r.order_key).includes('#R')) add('order_key', r.order_key + '#R' + now);
  // Guard against a race: only update if the status is still what we read.
  vals.push(prev); const guard = '?' + vals.length;
  const stmts = [c.db.prepare(`UPDATE customers SET ${sets.join(', ')} WHERE tracking_id = ?1 AND status = ${guard}`).bind(...vals)];
  if (req.action === 'approve') {
    stmts.push(c.db.prepare("INSERT OR IGNORE INTO cashback (tracking_id, amount, method, status, updated_at) VALUES (?1, ?2, 'UPI', 'Pending', ?3)")
      .bind(id, toInt(s.REWARD_AMOUNT, 0), now));
  }
  if (req.action === 'request_info') stmts.push(messageStmt(c, id, 'Admin', message));
  if (req.action === 'allow_resubmit' && !String(r.order_key).includes('#R')) {
    stmts.push(messageStmt(c, id, 'Admin', 'Good news: you can submit this order again. Tap "Submit again" on this page and upload clear photos of the product.'));
  }
  stmts.push(activityStmt(c, id, spec.label, prev, spec.to !== prev ? spec.to : '', 'admin', reason || message));
  await c.db.batch(stmts); // one transaction
  return adm_getSubmission(c, { session: req.session, trackingId: id });
}

async function adm_saveNotes(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const r = await c.db.prepare('UPDATE customers SET admin_notes = ?2 WHERE tracking_id = ?1').bind(String(req.trackingId || '').toUpperCase(), cleanText(req.notes, 2000)).run();
  if (!r.meta.changes) fail('NOT_FOUND', 'This submission no longer exists.');
  return { ok: true };
}

/* ----- Messages ----- */

async function adm_listConversations(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const params = []; let W = '';
  const q = String(req.q || '').trim().toLowerCase().replace(/[%_]/g, '');
  if (q) { params.push('%' + q + '%'); W = 'WHERE LOWER(c.tracking_id) LIKE ?1 OR LOWER(c.name) LIKE ?1'; }
  const { results } = await c.db.prepare(`
    SELECT c.tracking_id, c.name, c.status,
      (SELECT COUNT(*) FROM messages m WHERE m.tracking_id = c.tracking_id AND m.sender = 'Customer' AND m.read = 0) AS unread,
      l.body AS last, l.sender AS last_from, l.created_at AS ts
    FROM customers c
    JOIN messages l ON l.rowid = (SELECT rowid FROM messages WHERE tracking_id = c.tracking_id ORDER BY created_at DESC, rowid DESC LIMIT 1)
    ${W}
    ORDER BY (unread > 0) DESC, ts DESC LIMIT 200`).bind(...params).all();
  return {
    ok: true, total: results.length, page: 1, pages: 1,
    rows: results.map((g) => ({ trackingId: g.tracking_id, name: g.name || '', status: g.status, last: String(g.last).slice(0, 90),
      lastFrom: g.last_from === 'Admin' ? 'admin' : 'customer', at: fmt(g.ts, true), unread: g.unread }))
  };
}

async function adm_getThread(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const r = await getCustomer(c, 'tracking_id', String(req.trackingId || '').toUpperCase());
  if (!r) fail('NOT_FOUND', 'This submission no longer exists.');
  return { ok: true, trackingId: r.tracking_id, name: r.name, status: r.status, messages: await thread(c, r.tracking_id, true), templates: await replyTemplates(c) };
}

async function adm_sendMessage(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const text = cleanText(req.text, 1000);
  if (!text) fail('EMPTY', 'Please write a message.');
  const r = await getCustomer(c, 'tracking_id', String(req.trackingId || '').toUpperCase());
  if (!r) fail('NOT_FOUND', 'This submission no longer exists.');
  await messageStmt(c, r.tracking_id, 'Admin', text).run();
  return { ok: true, messages: await thread(c, r.tracking_id, true) };
}

/* ----- Cashback (UPI only; the app never moves money) ----- */

async function adm_listCashback(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const now = Date.now();
  const p = istParts(now);
  const monthStart = Date.UTC(p.y, p.m, 1) - 5.5 * 3600000;
  const [counts, totals] = await Promise.all([
    c.db.prepare('SELECT cb.status, COUNT(*) AS n FROM cashback cb JOIN customers c ON c.tracking_id = cb.tracking_id GROUP BY cb.status').all(),
    c.db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN status = 'Paid' THEN amount END), 0) AS paidTotal,
        COALESCE(SUM(CASE WHEN status = 'Paid' AND paid_at >= ?1 THEN amount END), 0) AS paidMonth,
        COALESCE(SUM(CASE WHEN status IN ('Approved', 'Processing') THEN amount END), 0) AS toPay
      FROM cashback`).bind(monthStart).first()
  ]);
  const cnt = { All: 0, Pending: 0, Approved: 0, Processing: 0, Paid: 0 };
  counts.results.forEach((r) => { cnt[r.status] = r.n; cnt.All += r.n; });
  const params = []; const where = [];
  const filter = String(req.filter || 'All');
  if (filter !== 'All') { params.push(filter); where.push('cb.status = ?' + params.length); }
  const q = String(req.q || '').trim().toLowerCase().replace(/[%_]/g, '');
  if (q) { params.push('%' + q + '%'); const n = params.length; where.push(`(LOWER(c.tracking_id) LIKE ?${n} OR LOWER(c.name) LIKE ?${n} OR LOWER(cb.upi) LIKE ?${n} OR c.mobile LIKE ?${n})`); }
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const totalRow = await c.db.prepare(`SELECT COUNT(*) AS n FROM cashback cb JOIN customers c ON c.tracking_id = cb.tracking_id ${W}`).bind(...params).first();
  const size = 50; const pages = Math.max(1, Math.ceil(totalRow.n / size));
  const page = Math.min(Math.max(1, toInt(req.page, 1)), pages);
  const { results } = await c.db.prepare(`SELECT cb.*, c.name, c.mobile, c.status AS sub_status FROM cashback cb JOIN customers c ON c.tracking_id = cb.tracking_id ${W}
    ORDER BY cb.updated_at DESC LIMIT ${size} OFFSET ${(page - 1) * size}`).bind(...params).all();
  return {
    ok: true, counts: cnt, total: totalRow.n, page, pages, totals,
    rows: results.map((r) => Object.assign(cashbackView(r), { trackingId: r.tracking_id, name: r.name, mobile: r.mobile, submissionStatus: r.sub_status }))
  };
}

async function adm_rewardAction(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const action = String(req.action || '');
  if (!['save', 'approve', 'processing', 'paid'].includes(action)) fail('ACTION', 'Unknown action.');
  const id = String(req.trackingId || '').toUpperCase();
  const r = await getCustomer(c, 'tracking_id', id);
  if (!r) fail('NOT_FOUND', 'This submission no longer exists.');
  const cb = await c.db.prepare('SELECT * FROM cashback WHERE tracking_id = ?1').bind(id).first();
  if (!cb) fail('STATE', 'Approve the submission first. A reward record is created on approval.');
  const cur = cb.status;
  if (req.expectedStatus && req.expectedStatus !== cur) fail('CONFLICT', 'This reward was changed elsewhere. The page has been refreshed.');
  const now = Date.now();
  const reference = req.reference === undefined ? cb.reference : cleanText(req.reference, 60);
  const remarks = req.remarks === undefined ? cb.remarks : cleanText(req.remarks, 300);
  const stmts = [];
  if (cur === 'Paid') {
    if (action !== 'save') fail('STATE', 'This reward is already paid.');
    stmts.push(c.db.prepare('UPDATE cashback SET remarks = ?2, updated_at = ?3 WHERE tracking_id = ?1').bind(id, remarks, now));
  } else {
    const amount = req.amount === undefined || req.amount === '' ? Number(cb.amount) : Number(req.amount);
    if (!(amount > 0) || amount > 100000 || Math.round(amount * 100) !== amount * 100) fail('AMOUNT', 'Enter a reward amount between ₹1 and ₹1,00,000.');
    let next = cur;
    if (action === 'approve') { if (cur !== 'Pending') fail('STATE', 'Reward is already approved.'); next = 'Approved'; }
    if (action === 'processing') { if (cur !== 'Approved') fail('STATE', 'Approve the reward first.'); next = 'Processing'; }
    let paidAt = cb.paid_at;
    if (action === 'paid') {
      if (cur !== 'Approved' && cur !== 'Processing') fail('STATE', 'Approve the reward first.');
      if (!cb.upi) fail('UPI', 'The customer has not added a UPI ID yet. Send them a message, then mark it paid once they add it.');
      paidAt = /^\d{4}-\d{2}-\d{2}$/.test(String(req.paymentDate || '')) ? Date.parse(req.paymentDate + 'T12:00:00+05:30') : now;
      if (!paidAt || paidAt > now + DAY) fail('DATE', 'Payment date cannot be in the future.');
      next = 'Paid';
    }
    stmts.push(c.db.prepare('UPDATE cashback SET amount = ?2, method = ?3, reference = ?4, remarks = ?5, status = ?6, paid_at = ?7, updated_at = ?8 WHERE tracking_id = ?1 AND status = ?9')
      .bind(id, amount, 'UPI', reference, remarks, next, paidAt || null, now, cur));
    const subTo = action === 'processing' ? STATUS.PROCESSING : action === 'paid' ? STATUS.PAID : null;
    if (subTo && r.status !== subTo) stmts.push(c.db.prepare('UPDATE customers SET status = ?2, updated_at = ?3 WHERE tracking_id = ?1').bind(id, subTo, now));
    if (next !== cur) stmts.push(activityStmt(c, id, 'Reward ' + next.toLowerCase() + ' (₹' + amount + ' via UPI)', subTo ? r.status : '', subTo || '', 'admin', remarks));
  }
  await c.db.batch(stmts); // one transaction
  return { ok: true, cashback: cashbackView(await c.db.prepare('SELECT * FROM cashback WHERE tracking_id = ?1').bind(id).first()) };
}

async function adm_exportCsv(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const cell = (v) => {
    v = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
    return '"' + v.replace(/"/g, '""') + '"';
  };
  let lines;
  if (req.kind === 'cashback') {
    const { results } = await c.db.prepare('SELECT * FROM cashback ORDER BY updated_at DESC').all();
    lines = [['Tracking ID', 'Reward Amount', 'Payment Method', 'UPI Transaction ID', 'Payment Status', 'Payment Date', 'UPI ID', 'UPI Name', 'Remarks', 'Last Updated']]
      .concat(results.map((r) => [r.tracking_id, r.amount, 'UPI', r.reference, r.status, r.paid_at ? ymd(r.paid_at) : '', r.upi, r.upi_name, r.remarks, fmt(r.updated_at, true)]));
  } else {
    const { results } = await c.db.prepare('SELECT * FROM customers ORDER BY submitted_at DESC').all();
    lines = [['Tracking ID', 'Name', 'Mobile', 'Marketplace', 'Marketplace Other', 'Order ID', 'Submission Date', 'Status', 'Product Photos', 'Screenshots', 'Promo Consent', 'Feedback', 'Rejection Reason', 'Last Updated']]
      .concat(results.map((r) => [r.tracking_id, r.name, r.mobile, r.marketplace, r.marketplace_other, r.order_id, fmt(r.submitted_at, true), r.status,
        r.product_photos, r.screenshots, r.promo_consent ? 'Yes' : 'No', r.feedback, r.rejection_reason, fmt(r.updated_at, true)]));
  }
  return { ok: true, csv: '﻿' + lines.map((l) => l.map(cell).join(',')).join('\r\n'),
    fileName: 'triva-' + (req.kind === 'cashback' ? 'cashback' : 'submissions') + '-' + ymd(Date.now()) + '.csv' };
}

/* ----- Gallery, deletion, retention ----- */

async function adm_listPhotos(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const params = []; const where = ["u.status != 'Deleted'"];
  if (req.marketplace) { params.push(String(req.marketplace)); where.push('c.marketplace = ?' + params.length); }
  if (req.kind === 'product') where.push("u.file_type = 'Product Photo'");
  if (req.kind === 'screenshot') where.push("u.file_type = 'Review Screenshot'");
  if (req.promoOnly) where.push('c.promo_consent = 1');
  const q = String(req.q || '').trim().toLowerCase().replace(/[%_]/g, '');
  if (q) { params.push('%' + q + '%'); where.push(`(LOWER(u.tracking_id) LIKE ?${params.length} OR LOWER(c.order_id) LIKE ?${params.length})`); }
  const W = 'WHERE ' + where.join(' AND ');
  const totalRow = await c.db.prepare(`SELECT COUNT(*) AS n FROM uploads u JOIN customers c ON c.tracking_id = u.tracking_id ${W}`).bind(...params).first();
  const size = 48; const pages = Math.max(1, Math.ceil(totalRow.n / size));
  const page = Math.min(Math.max(1, toInt(req.page, 1)), pages);
  const { results } = await c.db.prepare(`SELECT u.*, c.marketplace, c.order_id, c.promo_consent FROM uploads u JOIN customers c ON c.tracking_id = u.tracking_id ${W}
    ORDER BY u.uploaded_at DESC, u.rowid DESC LIMIT ${size} OFFSET ${(page - 1) * size}`).bind(...params).all();
  return {
    ok: true, total: totalRow.n, page, pages,
    rows: results.map((u) => ({ uploadId: u.upload_id, trackingId: u.tracking_id, name: u.file_name, type: u.file_type, marketplace: u.marketplace,
      orderId: u.order_id, promo: !!u.promo_consent, uploadedAt: fmt(u.uploaded_at), sizeKb: u.size_kb, driveUrl: '' }))
  };
}

function deletionStmt(c, trackingId, what, files, by, note) {
  return c.db.prepare('INSERT INTO deletions VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(upperId('DEL'), Date.now(), trackingId, what, files, by, note || '');
}

async function adm_deleteImage(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const u = await c.db.prepare('SELECT * FROM uploads WHERE upload_id = ?1').bind(String(req.uploadId || '')).first();
  if (!u || u.status === 'Deleted') fail('NOT_FOUND', 'Photo not found or already deleted.');
  await c.r2.delete([u.r2_key, u.thumb_key].filter(Boolean)); // R2 delete is permanent
  const col = u.file_type === KINDS.screenshot ? 'screenshots' : 'product_photos';
  await c.db.batch([
    c.db.prepare("UPDATE uploads SET status = 'Deleted' WHERE upload_id = ?1").bind(u.upload_id),
    c.db.prepare(`UPDATE customers SET ${col} = MAX(0, ${col} - 1) WHERE tracking_id = ?1`).bind(u.tracking_id),
    deletionStmt(c, u.tracking_id, 'Image (' + u.file_name + ')', 1, 'admin', 'deleted'),
    activityStmt(c, u.tracking_id, 'Image deleted: ' + u.file_name, '', '', 'admin', 'Permanently deleted')
  ]);
  return { ok: true, result: 'deleted' };
}

async function adm_deleteRecord(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const id = String(req.trackingId || '').toUpperCase();
  if (String(req.confirm || '').trim().toUpperCase() !== id) fail('CONFIRM', 'Type the Tracking ID exactly to confirm.');
  const r = await getCustomer(c, 'tracking_id', id);
  if (!r) fail('NOT_FOUND', 'This submission no longer exists.');
  const { results: ups } = await c.db.prepare('SELECT * FROM uploads WHERE tracking_id = ?1').bind(id).all();
  const keys = []; let files = 0;
  ups.forEach((u) => { if (u.status !== 'Deleted') files++; if (u.r2_key) keys.push(u.r2_key); if (u.thumb_key) keys.push(u.thumb_key); });
  for (let i = 0; i < keys.length; i += 900) await c.r2.delete(keys.slice(i, i + 900));
  await c.db.batch(['uploads', 'messages', 'cashback', 'activity', 'customers'].map((t) =>
    c.db.prepare(`DELETE FROM ${t} WHERE tracking_id = ?1`).bind(id)).concat([deletionStmt(c, id, 'Complete record', files, 'admin', 'deleted')]));
  return { ok: true, filesDeleted: files, mode: 'deleted' };
}

async function retentionDue(c) {
  const s = await getSettings(c);
  const rej = toInt(s.RETENTION_REJECTED_DAYS, 0), paid = toInt(s.RETENTION_PAID_DAYS, 0);
  if (!rej && !paid) return [];
  const now = Date.now();
  const { results } = await c.db.prepare(`SELECT tracking_id, status FROM customers WHERE (product_photos + screenshots) > 0 AND (
      (status = ?1 AND ?2 > 0 AND updated_at <= ?3) OR (status = ?4 AND ?5 > 0 AND updated_at <= ?6)) LIMIT 500`)
    .bind(STATUS.REJECTED, rej, now - rej * DAY, STATUS.PAID, paid, now - paid * DAY).all();
  return results;
}

async function runRetention(c) {
  const due = await retentionDue(c);
  let done = 0;
  for (const d of due.slice(0, 40)) {
    const { results: ups } = await c.db.prepare("SELECT * FROM uploads WHERE tracking_id = ?1 AND status != 'Deleted'").bind(d.tracking_id).all();
    const keys = []; ups.forEach((u) => { keys.push(u.r2_key); if (u.thumb_key) keys.push(u.thumb_key); });
    if (keys.length) await c.r2.delete(keys);
    await c.db.batch([
      c.db.prepare("UPDATE uploads SET status = 'Deleted' WHERE tracking_id = ?1").bind(d.tracking_id),
      c.db.prepare('UPDATE customers SET product_photos = 0, screenshots = 0 WHERE tracking_id = ?1').bind(d.tracking_id),
      deletionStmt(c, d.tracking_id, 'Photos (retention rule)', ups.length, 'rule', d.status),
      activityStmt(c, d.tracking_id, 'Photos deleted by retention rule', '', '', 'rule', ups.length + ' file(s)')
    ]);
    done++;
  }
  await kvSet(c, 'last_retention', Date.now());
  return { processed: done, remaining: Math.max(0, due.length - done) };
}

async function runRetentionIfDue(c) {
  const last = toInt(await kvGet(c, 'last_retention'), 0);
  if (Date.now() - last > 12 * 3600 * 1000) await runRetention(c);
}

/* Monthly purge (Free-plan storage): on the 1st of each month (IST) every photo and record from
   earlier months is deleted. Rewards not yet Paid are kept until they are paid, so no money is lost.
   Small batches only: D1 allows 50 queries per request, so 3 records per run, checked every 5 minutes. */
function istMonthStart(ts) {
  const d = new Date(ts + 5.5 * 3600000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - 5.5 * 3600000;
}
function istMonthKey(ts) {
  const d = new Date(ts + 5.5 * 3600000);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}

async function runMonthlyPurgeIfDue(c) {
  const now = Date.now();
  const monthKey = istMonthKey(now);
  if ((await kvGet(c, 'monthly_purge_done')) === monthKey) return;
  const last = toInt(await kvGet(c, 'monthly_purge_check'), 0);
  if (now - last < 5 * 60000) return;
  await kvSet(c, 'monthly_purge_check', now);
  const cutoff = istMonthStart(now);
  const { results: due } = await c.db.prepare(`SELECT c.tracking_id FROM customers c LEFT JOIN cashback cb ON cb.tracking_id = c.tracking_id
      WHERE c.submitted_at < ?1 AND (cb.status IS NULL OR cb.status NOT IN ('Pending', 'Approved', 'Processing')) LIMIT 3`).bind(cutoff).all();
  if (!due.length) { await kvSet(c, 'monthly_purge_done', monthKey); return; }
  for (const d of due) {
    const { results: ups } = await c.db.prepare('SELECT r2_key, thumb_key, status FROM uploads WHERE tracking_id = ?1').bind(d.tracking_id).all();
    const keys = []; let files = 0;
    ups.forEach((u) => { if (u.status !== 'Deleted') files++; if (u.r2_key) keys.push(u.r2_key); if (u.thumb_key) keys.push(u.thumb_key); });
    if (keys.length) await c.r2.delete(keys);
    // Paid rewards go to the ledger first (order, amount, date, payment reference; no name, mobile or UPI).
    await c.db.batch([
      c.db.prepare(`INSERT OR IGNORE INTO ledger (ledger_id, tracking_id, order_id, marketplace, amount, paid_at, reference, purged_at)
        SELECT ?2, c.tracking_id, c.order_id, c.marketplace, cb.amount, cb.paid_at, cb.reference, ?3
        FROM cashback cb JOIN customers c ON c.tracking_id = cb.tracking_id WHERE cb.tracking_id = ?1 AND cb.status = 'Paid'`)
        .bind(d.tracking_id, upperId('LED'), now)
    ].concat(['uploads', 'messages', 'cashback', 'activity', 'customers'].map((t) =>
      c.db.prepare(`DELETE FROM ${t} WHERE tracking_id = ?1`).bind(d.tracking_id)), [
      deletionStmt(c, d.tracking_id, 'Complete record (monthly purge)', files, 'rule', 'monthly purge')]));
  }
}

/** Removes uploads of forms never submitted (runs at most once an hour, after the response). */
async function cleanupDrafts(c) {
  const last = toInt(await kvGet(c, 'last_draft_cleanup'), 0);
  if (Date.now() - last < 3600000) return;
  await kvSet(c, 'last_draft_cleanup', Date.now());
  const s = await getSettings(c);
  const cutoff = Date.now() - toInt(s.DRAFT_EXPIRY_HOURS, 24) * 3600000;
  const { results: old } = await c.db.prepare('SELECT draft_id FROM drafts WHERE created_at < ?1 LIMIT 200').bind(cutoff).all();
  for (const d of old) {
    const { results: fs } = await c.db.prepare('SELECT r2_key, thumb_key FROM draft_files WHERE draft_id = ?1').bind(d.draft_id).all();
    const keys = []; fs.forEach((f) => { keys.push(f.r2_key); if (f.thumb_key) keys.push(f.thumb_key); });
    if (keys.length) await c.r2.delete(keys);
    await c.db.batch([
      c.db.prepare('DELETE FROM draft_files WHERE draft_id = ?1').bind(d.draft_id),
      c.db.prepare('DELETE FROM drafts WHERE draft_id = ?1').bind(d.draft_id)
    ]);
  }
  await c.db.prepare('DELETE FROM kv WHERE expires_at > 0 AND expires_at < ?1').bind(Date.now()).run();
  await c.db.prepare('DELETE FROM sessions WHERE expires_at < ?1').bind(Date.now()).run();
}

async function adm_storage(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const s = await getSettings(c);
  const [log, usage, due] = await Promise.all([
    c.db.prepare('SELECT * FROM deletions ORDER BY created_at DESC, rowid DESC LIMIT 200').all(),
    c.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size_kb), 0) AS kb FROM uploads WHERE status != 'Deleted'").first(),
    retentionDue(c)
  ]);
  return {
    ok: true, storage: { used: usage.kb * 1024, limit: 10 * 1024 * 1024 * 1024 }, photoCount: usage.n, photoKb: usage.kb,
    retention: { rejectedDays: toInt(s.RETENTION_REJECTED_DAYS, 0), paidDays: toInt(s.RETENTION_PAID_DAYS, 0) },
    dueCount: due.length,
    log: log.results.map((r) => ({ at: fmt(r.created_at, true), trackingId: r.tracking_id, what: r.what, files: r.files, by: r.by_who, note: r.note }))
  };
}

async function adm_saveRetention(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const r = toInt(req.rejectedDays, -1), p = toInt(req.paidDays, -1);
  if (r < 0 || r > 3650 || p < 0 || p > 3650) fail('DAYS', 'Days must be between 0 (off) and 3650.');
  await setSetting(c, 'RETENTION_REJECTED_DAYS', r);
  await setSetting(c, 'RETENTION_PAID_DAYS', p);
  await activityStmt(c, '', 'Retention settings changed', '', '', 'admin', 'Rejected: ' + r + ' days, Paid: ' + p + ' days').run();
  return { ok: true, dueCount: (await retentionDue(c)).length };
}

async function adm_runRetention(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  return { ok: true, result: await runRetention(c) };
}

async function adm_listActivity(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const params = []; let W = '';
  const q = String(req.q || '').trim().toLowerCase().replace(/[%_]/g, '');
  if (q) { params.push('%' + q + '%', q); W = 'WHERE LOWER(tracking_id) LIKE ?1 OR LOWER(action) LIKE ?1 OR LOWER(actor) = ?2'; }
  const totalRow = await c.db.prepare(`SELECT COUNT(*) AS n FROM activity ${W}`).bind(...params).first();
  const size = 50; const pages = Math.max(1, Math.ceil(totalRow.n / size));
  const page = Math.min(Math.max(1, toInt(req.page, 1)), pages);
  const { results } = await c.db.prepare(`SELECT * FROM activity ${W} ORDER BY created_at DESC, rowid DESC LIMIT ${size} OFFSET ${(page - 1) * size}`).bind(...params).all();
  return {
    ok: true, total: totalRow.n, page, pages,
    rows: results.map((a) => ({ at: fmt(a.created_at, true), trackingId: a.tracking_id, action: a.action, prev: a.prev, next: a.next, actor: a.actor, note: a.note }))
  };
}

const EDITABLE_SETTINGS = {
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

async function adm_getSettings(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const s = await getSettings(c);
  const out = {};
  Object.keys(EDITABLE_SETTINGS).forEach((k) => { out[k] = { value: String(s[k] == null ? '' : s[k]).replace(/\\n/g, '\n'), type: EDITABLE_SETTINGS[k].type, label: EDITABLE_SETTINGS[k].label }; });
  return { ok: true, settings: out };
}

async function adm_saveSettings(c, req) {
  req = req || {};
  await requireAdmin(c, req.session);
  const values = req.values || {};
  const clean = {};
  for (const k of Object.keys(values)) {
    const spec = EDITABLE_SETTINGS[k];
    if (!spec) fail('KEY', 'Unknown setting: ' + k);
    const v = values[k];
    if (spec.type === 'bool') clean[k] = (v === true || String(v).toUpperCase() === 'TRUE') ? 'TRUE' : 'FALSE';
    if (spec.type === 'text') clean[k] = String(v == null ? '' : v).replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim().slice(0, spec.max);
    if (spec.type === 'int') {
      const n = parseInt(v, 10);
      if (Number.isNaN(n) || n < spec.min || n > spec.max) fail('VALUE', spec.label + ': enter a number from ' + spec.min + ' to ' + spec.max + '.');
      clean[k] = String(n);
    }
    if (spec.type === 'url') {
      const u = String(v || '').trim();
      if (u && !/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~/-]*)?$/.test(u)) fail('VALUE', spec.label + ': use a full https:// address or leave it empty.');
      clean[k] = u;
    }
  }
  for (const k of Object.keys(clean)) await setSetting(c, k, clean[k]);
  await activityStmt(c, '', 'Settings changed', '', '', 'admin', Object.keys(clean).join(', ')).run();
  return { ok: true };
}

/* ===================================================================== *
 * 7. ROUTER
 * ===================================================================== */

const API = {
  api_config, api_checkDetails, api_uploadPhoto, api_removePhoto, api_submit, api_getTracking, api_lookup,
  api_sendMessage, api_uploadExtra, api_saveUpi,
  adm_status, adm_setupPassword, adm_login, adm_logout, adm_changePassword,
  adm_dashboard, adm_listSubmissions, adm_getSubmission, adm_getPhoto, adm_action, adm_saveNotes,
  adm_listConversations, adm_getThread, adm_sendMessage,
  adm_listCashback, adm_rewardAction, adm_exportCsv,
  adm_listPhotos, adm_deleteImage, adm_deleteRecord, adm_storage, adm_saveRetention, adm_runRetention,
  adm_listActivity, adm_getSettings, adm_saveSettings
};
const MULTIPART_FNS = { api_uploadPhoto: true, api_uploadExtra: true };

function makeContext(context) {
  const { request, env } = context;
  if (!env.DB || !env.PHOTOS) throw new Error('Missing DB or PHOTOS binding');
  return {
    env, db: env.DB, r2: env.PHOTOS, origin: new URL(request.url).origin,
    later: (p) => { try { context.waitUntil(Promise.resolve(p).catch((e) => console.error('later', e && e.stack || e))); } catch (e) { /* ignore */ } }
  };
}

export async function onRequestPost(context) {
  const { request } = context;
  let c;
  try {
    c = makeContext(context);
    await ensureSchema(c.db);
    c.later(runMonthlyPurgeIfDue(c));
  } catch (e) {
    console.error('setup', e && e.stack || e);
    return json({ ok: false, code: 'SERVER', message: MSG.SERVER });
  }
  try {
    const len = toInt(request.headers.get('content-length'), 0);
    if (len > 6 * 1024 * 1024) return json({ ok: false, code: 'SIZE', message: 'This photo is too large. Please choose a smaller one.' });
    const type = request.headers.get('content-type') || '';
    let fn, arg, files = {};
    if (type.startsWith('multipart/form-data')) {
      const form = await request.formData();
      const meta = JSON.parse(String(form.get('meta') || '{}'));
      fn = String(meta.fn || ''); arg = meta.arg;
      files = { file: form.get('file'), thumb: form.get('thumb') };
      if (!MULTIPART_FNS[fn]) return json({ ok: false, code: 'NOT_FOUND', message: 'Unknown request.' });
    } else {
      const text = await request.text();
      if (text.length > 200000) return json({ ok: false, code: 'BAD_REQUEST', message: MSG.SERVER });
      const body = JSON.parse(text);
      fn = String(body.fn || ''); arg = body.arg;
      if (MULTIPART_FNS[fn]) return json({ ok: false, code: 'BAD_REQUEST', message: 'Please refresh the page and try again.' });
    }
    if (!Object.prototype.hasOwnProperty.call(API, fn)) return json({ ok: false, code: 'NOT_FOUND', message: 'Unknown request.' });
    return json(await API[fn](c, arg, files));
  } catch (e) {
    if (e instanceof UserError) return json({ ok: false, code: e.code, message: e.message });
    console.error(e && e.stack || e);
    return json({ ok: false, code: 'SERVER', message: MSG.SERVER });
  }
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const m = url.pathname.match(/^\/api\/img\/(UPL-[A-F0-9]{10})$/);
  if (!m) return json({ ok: true, service: 'Triva Solution API' });
  try {
    const c = makeContext(context);
    await ensureSchema(c.db);
    return await serveImage(c, m[1], url);
  } catch (e) {
    console.error(e && e.stack || e);
    return new Response('Not found', { status: 404 });
  }
}
