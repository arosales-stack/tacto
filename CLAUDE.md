# Tacto — agency site, team tools and client CMS

Tacto is Audra Rosales's web studio for small businesses (sister brand of Metodas). This repo is ONE Cloudflare
Worker (`tacto`) that serves three things:

| Part | URLs | Who |
|---|---|---|
| Agency website | `/`, `/assets/*`, any page in `site/pages/` | public |
| Contact form | `POST /api/contact` → inbox at `/outils/messages` | public form, private inbox |
| Team tools | `/login`, `/outils` (photo tool), `/outils/messages`, `POST /api/images/edit` | Tacto team (`TOOLS_PASSWORD`) |
| Client CMS | `/<client>` e.g. `/gutea` | each client, own password |

Live: https://tacto.a-rosales.workers.dev/ (domain: https://tactoagency.com once attached to the Worker in Cloudflare) — deployed by Cloudflare Workers Builds on every push to `main`
(the build runs `node build.mjs`, see `wrangler.jsonc`). Check a deploy with
`gh api repos/arosales-stack/tacto/commits/<sha>/check-runs`.

## Branches

- `main` = the live site: every push to `main` deploys to production. Never push to `main` without Audra's go.
- `dev` = work in progress: commit and push changes to `dev`, show them, then merge `dev` → `main` when she approves.
  Every push to `dev` builds a Preview at https://dev-tacto.a-rosales.workers.dev (give Audra this link after each dev push).
  Previews use the `previews` block in wrangler.jsonc, NOT production settings: no KV there, so contact form/CMS only work in production.

## Folder map

```
build.mjs            builds dist/ (the ONLY folder Cloudflare publishes): site pages + site/assets + public/
site/                agency website source
  content.json       shared data: menu, prices, projects, reviews, comparison marks
  lang/              fr.json, en.json — every word of the site, one file per language
  layout.html        page shell: <head>, header, footer. Written once, used by every page
  partials/          header.html, footer.html (+ any reusable block: {{> name}})
  pages/             one template per page (no text). index → / and /en/, tarifs → /tarifs and /en/pricing, 404
  assets/            site.css (all styles, tokens at the top), site.js (tabs + contact form)
public/              files for the tools and CMS, copied as-is: app.css, logo.png, cms/, clients/<id>/, outils/
src/                 Worker code (never published as files)
  worker.js          routing (read the header comment first)
  security.js        security headers (CSP…), same-origin POST check, KV rate limits
  auth.js            password sessions (HMAC cookies, HttpOnly, Secure, SameSite=Strict)
  contact.js         contact form endpoint + /outils/messages inbox
  cms.js             client CMS: login, text fields → commit to the client's repo, requests & credits
  estimate.js        credit estimate table for client requests
  clients/           one JSON per client (brand, repo, editable fields with limits) + index.js
```

## Agency website

- Two languages: French by default at `/` (`/tarifs`), English at `/en/` (`/en/pricing`).
  The header has a FR/EN switch that goes to the same page in the other language; `hreflang` links are in the head.
- Page templates (`site/pages/*.html`) contain NO text: every word lives in `site/lang/fr.json` and `site/lang/en.json`
  (same keys in both). Shared data (menu structure, prices, projects, reviews, comparison marks) lives in `site/content.json`.
  Change a sentence → edit the lang files only. New page → template in `site/pages/`, its slug + title/description in
  `slugs` and `pages` of each lang file, and an entry in `nav` (content.json) + `nav` labels (lang files) if it's in the menu.
- Same header and footer on every page: `site/partials/`. Desktop shows the links; ≤860px they go in the burger panel.
- Offer: 450 € first year then 150 €/yr, 40 credits/yr (renewals too), max 5 pages + one revision round, free preview = homepage only.
- Pricing (`/tarifs`): amounts in `pricing` (content.json), formatted per language (`price_format`). The credit grid is read
  at build time from `src/estimate.js` (same table as the client CMS); English labels in `credit_labels` (en.json).
- "Comment ça marche" (4 steps + timeline): `site/partials/steps.html`, words in `steps` (lang files). Plain on the homepage,
  coloured only on /tarifs (`[data-page="tarifs"]` rules in site.css). Used on the homepage
  (after the 3 tiles) and on /tarifs (after the prices) — edit it once.
- Reviews (homepage, after "Travaux"): `reviews` in content.json (id + tone matching the project), words in `reviews` (lang files).
  Quotes come from Audra's own companies (approved by her). Names: first name + last initial.
- Projects ("Travaux"): `work` in content.json (`shot_mobile` phone capture, optional `shot_desktop` used ≥760px) + `work` texts in the lang files.
  Captures live in `site/assets/work/` as webp, 720px wide. `tone` = yellow | lilac | mint | pink.
- Brand (`site/assets/brand/`): official logo `tacto-logo.webp` (long, header/footer/comparison), `tacto-logo-light.webp` (on dark),
  favicons `icon-32.png`, `icon-192.png`, `apple-touch-icon.png`, link-preview image `og-image.png` (short logo on black, 1200×630).
  Never type the wordmark as text. `public/logo.png` (tools/login) is the same long logo.
- Styles: only `site/assets/site.css`, tokens in `:root`. No inline styles or inline scripts — the CSP blocks them.
  `site/assets/site.js` has no text either: messages come from `data-*` attributes rendered from the lang files.
- The hero must fit the first screen on desktop and phones (`.hero` min-height + title size use svh). Check at
  1440×900, 1280×720, 1024×768, 820×1180, 390×844, 360×640 after any hero change, in both languages.
- Template tags: `{{t.home.lead}}` (escaped), `{{html t.home.title}}` (lang text with <mark>/<br>), `{{#each work}} {{.name}} {{/each}}`,
  `{{#if .highlight}}…{{else}}…{{/if}}`, `{{> header}}`. Unknown keys fail the build on purpose.

## Contact form — safety model (FORMS-SAFETY.md, Dec 2026)

Same model as Metodas and Table & Co (full rules: `FORMS-SAFETY.md` in the metodas repo — read it before touching
the form, site.js, contact.js, the Worker or wrangler.jsonc). Never send the form to a third party (FormSubmit, Formspree…).
- `POST /api/contact` (`src/contact.js`): Origin check (403) → honeypot `website` (fake ok) → validation (400, `{ok:false}`)
  → rate limit 5/IP/hour (KV) → **saved first** in D1 `tacto-contacts` (binding `DB`, table `contacts`, `email_status=pending`)
  → Cloudflare `send_email` binding `EMAIL`, **one email per address** of `CONTACT_TO` (vars), from `CONTACT_FROM`
  (`forms@tactoagency.com`), reply-to = visitor if the contact is an email; one retry after 1 s, not for recipient/plan refusals
  → status written back (`sent` / `PARTIAL x/y` / `FAILED` + exact error per address)
  → `{ok:true}` 200 ONLY if ≥ 1 email left, else 502 + message with hello@tactoagency.com. Without JS: a plain page that tells the truth.
- `site.js` shows the thank-you ONLY on `res.ok && data.ok === true`.
- Hourly cron `17 * * * *` → `contactCheck()`: messages of the last 48 h not `sent`/`alerted…` (incl. `pending` > 10 min)
  → one alert email, marked `alerted (…)`; every run logged in table `checks`.
- `GET /api/health` (public, no personal data): 200 if the check ran < 90 min ago, nothing unsent, last alert sent, binding + recipients present.
- Inbox `/outils/messages`: D1 messages with their email status + the old KV messages (before Dec 2026, never emailed).
- **Free plan rule:** every `CONTACT_TO` address must be a VERIFIED destination (Email Routing → Destination addresses),
  else `E_RECIPIENT_PLAN_RESTRICTED`. Current recipient: a.rosales@metodas.co. Never change recipients without Audra's OK + a real test.
- Tests: `node scripts/test_contact.mjs` → `ALL CONTACT TESTS PASS`. Live checks: the GitHub watchdog in the metodas repo
  (`lead-monitor.yml`: health + invalid POST + both homepages every 3 h, no email). Real FR + EN sends only by hand
  (`-f real=true -f only=tacto`, `tools/tacto_live_test.mjs`): Audra wants NO recurring test emails; Claude reports a weekly check in her chat.
- After the first deploy to main, read the cron back: `GET /accounts/{id}/workers/scripts/tacto/schedules` (PUT it if empty).

## Photo tool (`/outils`)

Batch photo cleanup for client sites. The browser sends images + one prompt to `POST /api/images/edit`; the Worker
only adds `OPENAI_API_KEY` and streams to OpenAI `/v1/images/edits`. Files: `public/outils/index.html`, `public/outils/app.js`, `public/app.css`.

## Client sites (one repo + one Worker per client) — read before building or retiring a client site

This repo is the agency ONLY. Every client site (or proposal / tender (AO) preview) lives in ITS OWN repo and Cloudflare Worker,
named after the client, so the preview link reads `https://<client>.a-rosales.workers.dev` (free plan: 100 Workers per account).
Never reuse another client's Worker for a new prospect (wrong name in the link, and it overwrites that site).

| Client site | Repo / Worker | Preview link | Status |
|---|---|---|---|
| GuTea (bubble tea café) | `arosales-stack/gutea` / `gutea` | https://gutea.a-rosales.workers.dev | **Expired** (Nov–Dec 2026, no reply): shows the expired-link page. CMS off too (see below). |
| Tender (AO) prospect, Dec 2026 | to create: `arosales-stack/<prospect>` / `<prospect>` | `https://<prospect>.a-rosales.workers.dev` | Not built yet |

- **Template = the GuTea repo.** New client: copy its structure (`build.mjs`, `src/` layout + partials + pages, `content/site.json`,
  `public/`, `status.json`, `expired.html`, `wrangler.jsonc`), rename the Worker in `wrangler.jsonc`, replace content and design.
  Connect the new repo to a new Worker in Cloudflare (Workers Builds, build command `node build.mjs`, deploy on `main`).
- **Expire a preview (client didn't answer) without losing anything:** in that client repo set `status.json` → `"expired": true`
  and push. The build then publishes ONLY `expired.html` (Tacto-branded « Lien expiré » page, button + logo → https://tactoagency.com)
  for every URL (`not_found_handling: "404-page"`); the real site stays untouched in `src/`, `content/`, `public/`.
  Bring it back: `"expired": false`, push. Keep `workers_dev: true` (otherwise the link just fails instead of showing the page).
- **Switch off its CMS:** remove the client from `src/clients/index.js` here (keep `src/clients/<id>.json`); `/<client>` then shows
  the agency 404. GuTea's CMS is off since 2026-11-25.
- Copying `expired.html` into a new client repo: same file, no change needed (agency URL comes from `status.json`).

## Client CMS (`/<client>`)

- Client config: `src/clients/<id>.json` (brand, `repo`, `content_path`, `password_secret`, credits, editable fields with
  min/max/type). Register it in `src/clients/index.js`. Add the client's logo/favicon in `public/clients/<id>/`.
- Text edits: validated server-side against the field rules, then committed to the client's `content/site.json` via the
  GitHub Contents API (`GITHUB_TOKEN`, fine-grained, Contents read/write on client repos). The client's Worker rebuilds.
- Requests & credits: KV `<id>:requests`. Estimates in `src/estimate.js`: fixed table; unknown requests = "À estimer"
  (credits null, nothing reserved); shop/payment/app etc. = "Hors forfait – devis séparé". Small changes within 24 business hours; bigger ones get a specific deadline.

## Security rules (keep them)

- Secrets ONLY in Cloudflare (Worker → Settings → Variables and Secrets): `TOOLS_PASSWORD`, `OPENAI_API_KEY`,
  `GITHUB_TOKEN`, one `<CLIENT>_CMS_PASSWORD` per client. Never in code, never in git. `.dev.vars` (local, gitignored) holds test values only.
- Only `dist/` is published, and build.mjs only copies `site/assets/` and `public/` into it. Never put private files in those folders.
- `run_worker_first: true`: every request passes through the Worker → security headers on everything,
  `/outils*` and `/api/images/*` need the team session, private pages get `X-Robots-Tag: noindex` + `Cache-Control: no-store`.
- CSP: site pages allow only own files + Google Fonts (no inline code). Tools/CMS also allow inline styles and data:/blob: images.
- POSTs from another origin are refused. Logins: 10 attempts / IP / 15 min (team and each CMS).
- Sessions: HMAC cookies, 30 days, HttpOnly + Secure + SameSite=Strict; changing a password logs everyone out.

## Local dev

`npm install`, then `npx wrangler dev` (runs the build, uses `.dev.vars`, local KV). Screenshot pages with Playwright
before shipping visual changes.
