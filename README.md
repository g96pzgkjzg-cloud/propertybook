# Property Book

A private, installable iPhone web app for self-managing rental properties:
appliances and model numbers, room and window measurements, utilities, service
providers, trash days, shut-off locations, the plat and other documents, and
links to public records — with photos, for as many properties as you like.

No App Store, no account, no server. Everything is stored on the phone.

## Put it on your iPhone

The app is plain static files. It needs to be served from an **https** address
once so the phone can install it; after that it works with no signal.

1. Publish this folder to any static host (GitHub Pages, Netlify, Cloudflare
   Pages). Only the app's code is hosted — your data never leaves the phone.
2. On the iPhone, open the address in **Safari**.
3. Tap **Share → Add to Home Screen**.
4. From then on, always open it from the Home Screen icon. (The Home Screen
   app keeps its own data, separate from the Safari tab.)

## Finances and taxes

Each property has a Finances screen (value, equity, mortgage, lease, income and
expense ledger) and a year-end **Tax report** laid out like IRS Schedule E, with
building depreciation, a Virginia checklist and a one-zip "tax packet" (report,
spreadsheets, receipt photos). It is a record-keeping aid, not tax advice.

## Back up

**Backup & settings → Create backup** writes one zip (all data + photos) that
you save to Files / iCloud Drive. Restore from the same screen. Deleting the
Home Screen icon deletes the data, so back up first. The app reminds you when
the last backup is more than a month old.

The zip is ordinary: `propertybook.json` plus `files/` and `thumbs/`.

## Try it on the Mac

```bash
python3 -m http.server 5310 --bind 127.0.0.1
```

Then open http://127.0.0.1:5310. Add `?sw` to the address to also test offline
mode locally.

## How it is built

| File | Purpose |
|---|---|
| `index.html`, `app.css` | Page shell and the whole stylesheet (light + dark) |
| `js/schema.js` | Every section and field, as data — add a field here and it appears in forms, detail pages, search and backups |
| `js/app.js` | Screens, photos, calendar export, backup / restore |
| `js/db.js` | On-device storage (IndexedDB) |
| `js/zip.js` | Dependency-free zip writer / reader for backups |
| `sw.js`, `manifest.webmanifest`, `icons/` | Install + offline support |

No build step and no dependencies. After changing any file, bump `VERSION` in
`sw.js` so installed phones pick up the new copy.

Typical appliance lifespans in `js/schema.js` are rough rules of thumb; each
item's expected lifespan is editable.
