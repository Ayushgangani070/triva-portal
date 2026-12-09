# Triva Solution – Customer Feedback & Cashback Portal

Website (GitHub Pages): customer portal, tracking page and admin panel.
Backend (Google Apps Script): saves data in your Google Sheet and photos in your Google Drive.

| Page | Address |
| --- | --- |
| Customer portal (QR code) | `https://<username>.github.io/triva-portal/` |
| Track a submission | `https://<username>.github.io/triva-portal/track/` |
| Admin panel | `https://<username>.github.io/triva-portal/admin/` |

Until the Google part is connected, the site runs in **DEMO MODE**: sample data, saved only in your own browser. Demo admin password: `demo1234`.

## Features

| Area | What it does |
| --- | --- |
| Customer portal | 3-step wizard, photos shrunk in the phone before upload, consent, Tracking ID + private link |
| Tracking page | Status timeline, admin messages and replies, add photos when asked, UPI ID for reward, reward status |
| Admin – Dashboard | Summary cards, needs-attention list, 30-day chart, storage |
| Admin – Submissions | Search, filters, 50 per page, CSV export, record page with verification actions |
| Admin – Messages | Two-way inbox with unread counts and quick replies |
| Admin – Cashback | Approve reward, mark processing, mark paid (manual – the app never moves money), CSV export |
| Admin – Photo Gallery | All photos, filters (marketplace, type, promo consent), view, download, delete |
| Admin – Storage & Deletion | Permanent Drive deletion (Drive API), deletion log, automatic retention |
| Admin – Activity Log | Every admin, customer and rule action |
| Admin – Settings | Reward amount, limits, review time, quick replies, pause submissions, password |

---

## Connect the Google part (one time, about 10 minutes)

1. Open **https://sheets.new** (the Google account that should own the data). Name it **Triva Solution Database**.
2. Menu **Extensions → Apps Script**.
3. Delete everything in `Code.gs`, then paste the whole file [`apps-script/Code.gs`](apps-script/Code.gs). Click **Save**.
4. In the top bar choose **setup** → **Run** → allow access (Advanced → Go to project → Allow).
   The log shows an **ADMIN SETUP CODE**. Write it down.
5. **Deploy → New deployment →** gear → **Web app**. Execute as **Me**, Who has access **Anyone** → **Deploy**.
   Copy the **Web app URL** (ends with `/exec`).
6. Put that URL in [`site-config.json`](site-config.json) (or send it to Claude):
   ```json
   { "apiUrl": "https://script.google.com/macros/s/XXXX/exec" }
   ```
   GitHub rebuilds the site by itself in about 1 minute. The demo banner disappears.
7. Open the admin panel, enter the setup code and create your password.

**Later code changes to the backend:** paste the new `Code.gs`, then **Deploy → Manage deployments → pencil → Version: New version → Deploy**. The URL stays the same.

## Security

- Admin password stored only as a salted hash; first password needs a one-time setup code; 5 wrong tries lock sign-in for 15 minutes; sessions end after 6 hours idle.
- Tracking links use a 64-character random token. Tracking ID alone opens nothing (needs the mobile number too).
- Every request is checked again on the server (validation, real image bytes, limits, rate limits, duplicate orders).
- Photos stay private in your Drive. Drive file IDs are never sent to customers.
- The website has a strict Content Security Policy, sends no referrer, and refuses to open inside other sites' frames.
- This repository holds **no passwords, keys or customer data**.

## How it is built

- `apps-script/` – backend `Code.gs` and the page sources (also usable directly inside Apps Script).
- `build/build.mjs` – turns the page sources into `dist/` for GitHub Pages.
- `.github/workflows/pages.yml` – builds and publishes the website on every push to `main`.
- `.github/workflows/apps-script.yml` – optional automatic backend deploy (needs secrets, see the file).

## Hosting on Cloudflare (fast version)

Cloudflare Pages serves the website and runs the backend in `functions/api/` with a D1 database and an R2 bucket for photos.

1. Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git → this repository.
   Build command `node build/build.mjs` · Output directory `dist` · Production branch `main`.
2. Storage & Databases → D1 → create database `triva-db`. R2 → create bucket `triva-photos`.
3. Pages project → Settings → Bindings: D1 database `DB` → `triva-db`; R2 bucket `PHOTOS` → `triva-photos`.
4. Settings → Variables and secrets: add Secret `ADMIN_SETUP_CODE` (any 8+ characters you choose).
5. Deployments → Retry deployment. Open `/admin/`, enter the setup code, create your password.

Tables are created automatically on the first request.
