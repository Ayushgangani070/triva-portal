// Builds the GitHub Pages website from the same page files used by Apps Script.
//   node build/build.mjs            -> dist/
// API URL comes from the API_URL environment variable (GitHub repo variable) or site-config.json.
// With no API URL the site is built in DEMO mode (sample data kept in the visitor's browser).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'apps-script');
const OUT = path.join(ROOT, 'dist');

function readConfig() {
  const file = path.join(ROOT, 'site-config.json');
  const fromFile = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  // On Cloudflare Pages (CF_PAGES=1) the API runs on the same site at /api.
  const apiUrl = String(process.env.API_URL || (process.env.CF_PAGES === '1' ? '/api' : fromFile.apiUrl) || '').trim();
  if (apiUrl && apiUrl !== '/api' && !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(apiUrl)) {
    throw new Error('API URL must be /api or look like https://script.google.com/macros/s/XXXX/exec — got: ' + apiUrl);
  }
  return { apiUrl, cloudflare: apiUrl === '/api' };
}

const DEFAULT_LIMITS = { maxProduct: 5, maxShots: 1, maxOriginalMb: 15, imageMaxPx: 1600, maxUploadKb: 2500 };

const CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://script.google.com https://script.googleusercontent.com",
  "base-uri 'self'",
  "form-action 'none'",
  "object-src 'none'"
].join('; ');

function inlineIncludes(html) {
  return html.replace(/<\?!= include\('(\w+)'\); \?>/g, (_, name) => {
    const f = path.join(SRC, name + '.html');
    if (!fs.existsSync(f)) throw new Error('Missing include ' + name);
    return inlineIncludes(fs.readFileSync(f, 'utf8'));
  });
}

function bootScript(page, cfg) {
  const demo = !cfg.apiUrl;
  const parts = [];
  parts.push(`<script>
var BOOT = (function () {
  var q = new URLSearchParams(location.search), t = q.get('t') || '';
  var base = location.href.split(/[?#]/)[0].replace(/(track|admin)\\/(index\\.html)?$/, '').replace(/index\\.html$/, '');
  if (!/\\/$/.test(base)) base += '/';
  window.TRIVA_API = { apiUrl: ${JSON.stringify(cfg.apiUrl)}, demo: ${demo}, multipart: ${!!cfg.cloudflare}, base: base, page: ${JSON.stringify(page)} };
  var token = /^[a-f0-9]{64}$/.test(t) ? t : '';
  return {
    appUrl: base, reviewTime: '2-3 days', contact: '', accepting: true,
    limits: ${JSON.stringify(DEFAULT_LIMITS)},
    mode: ${JSON.stringify(page)} === 'track' ? (t ? 'token' : 'lookup') : ${JSON.stringify(page)},
    token: token
  };
})();
</script>`);
  if (demo) parts.push('<script>\n' + fs.readFileSync(path.join(ROOT, 'build', 'demo-backend.js'), 'utf8') + '\n</script>');
  parts.push('<script>\n' + fs.readFileSync(path.join(ROOT, 'build', 'static-shim.js'), 'utf8') + '\n</script>');
  return parts.join('\n');
}

function demoBanner(page) {
  const extra = page === 'admin' ? ' &middot; Admin password: <b>demo1234</b>' : '';
  return `<div style="background:#FFF7E6;color:#7C4A03;font:600 12.5px/1.4 Inter,system-ui,sans-serif;padding:7px 12px;text-align:center;border-bottom:1px solid #F5D9A8">
DEMO MODE &middot; sample data, saved only in this browser${extra} &middot; <a href="#" onclick="TrivaDemo.reset();return false" style="color:#7C4A03">reset</a></div>`;
}

function buildPage(srcName, outRel, page, cfg) {
  let html = fs.readFileSync(path.join(SRC, srcName + '.html'), 'utf8');
  html = inlineIncludes(html);
  const bootTag = '<script>var BOOT = <?!= bootJson ?>;</script>';
  if (!html.includes(bootTag)) throw new Error(srcName + ': BOOT tag not found');
  html = html.replace(bootTag, () => bootScript(page, cfg));

  let head = `<meta http-equiv="Content-Security-Policy" content="${CSP}">\n  <meta name="referrer" content="no-referrer">`;
  if (page === 'admin') head += '\n  <meta name="robots" content="noindex, nofollow">';
  if (page === 'portal') {
    // Old-style links (?t=..., ?view=track, ?view=admin) go to the right page.
    head += `\n  <script>(function(){var q=location.search;if(/[?&](t=|view=track)/.test(q))location.replace('track/'+q);else if(/[?&]view=admin/.test(q))location.replace('admin/');})();</script>`;
  }
  html = html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n  ' + head);
  if (!cfg.apiUrl) html = html.replace(/<body([^>]*)>/, (m) => m + '\n' + demoBanner(page));
  if (/<\?/.test(html)) throw new Error(srcName + ': unresolved template tag');

  const out = path.join(OUT, outRel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  return out;
}

const cfg = readConfig();
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
buildPage('Index', 'index.html', 'portal', cfg);
buildPage('CustomerTracking', 'track/index.html', 'track', cfg);
buildPage('Admin', 'admin/index.html', 'admin', cfg);
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
// Cloudflare Pages security headers (ignored by GitHub Pages).
fs.writeFileSync(path.join(OUT, '_headers'), `/*
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: geolocation=(), microphone=(), payment=()
  Strict-Transport-Security: max-age=31536000
  Content-Security-Policy: ${CSP}; frame-ancestors 'none'
/admin/*
  X-Robots-Tag: noindex, nofollow
  Cache-Control: no-store
`);
fs.writeFileSync(path.join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /admin/\nDisallow: /track/\n');
fs.writeFileSync(path.join(OUT, '404.html'), `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:60px 20px;color:#111827"><h1 style="font-size:22px">Page not found</h1>
<p><a href="/" id="home" style="color:#1E3A6E">Go to Triva Solution</a></p>
<script>var p=location.pathname.split('/').filter(Boolean);if(location.hostname.endsWith('github.io')&&p.length)document.getElementById('home').href='/'+p[0]+'/';</script></body></html>`);
console.log(`Built dist/ in ${cfg.apiUrl ? 'LIVE mode -> ' + cfg.apiUrl : 'DEMO mode (no API URL yet)'}`);
