# Folio

Turn WhatsApp `.zip`/`.txt`, Gmail Takeout `.mbox`, and ChatGPT/Claude `conversations.json` exports into searchable views and clean PDF, CSV, Markdown, or HTML records directly inside your browser.

Zero servers. Zero uploads. Enforces `connect-src 'none'` via Content Security Policy and caches itself with a Service Worker so you can turn off Wi-Fi before dropping your files.

## Run locally

```bash
node server.mjs
# Opens at http://127.0.0.1:4173
```

## Deploy

This repository is pure static HTML, CSS, and vanilla ES modules with zero build step.

- **GitHub Pages**: Enabled directly from `main` (`/`, `.nojekyll` included).
- **Cloudflare Pages**: Connect this repo with no build command and output directory `/`. Cloudflare automatically serves the HTTP security headers in `_headers` (including `Content-Security-Policy: connect-src 'none'`).

## Connecting `foliokit.top`

### Option A: GitHub Pages
1. In your registrar's DNS settings for `foliokit.top`, add four `A` records for `@`:
   - `185.199.108.153`
   - `185.199.109.153`
   - `185.199.110.153`
   - `185.199.111.153`
2. Add a `CNAME` record for `www` pointing to `kandekar007.github.io`.
3. In GitHub repo **Settings > Pages > Custom domain**, enter `foliokit.top`, click **Save**, and enable **Enforce HTTPS**.

### Option B: Cloudflare Pages (recommended for HTTP CSP headers)
1. In Cloudflare Dashboard > **Workers & Pages > Create > Pages > Connect to Git**, select `kandekar007/folio-export` (Build command: blank, Build output directory: `/`).
2. Under **Custom domains**, add `foliokit.top` and follow the nameserver/DNS prompt.
