// Agency contact form — same safety model as Metodas and Table & Co (FORMS-SAFETY.md):
// save FIRST (D1 `tacto-contacts`, table `contacts`) → one email PER recipient → status written back →
// {ok:true} ONLY if at least one email left; otherwise 502 and the page shows the error with our address.
//
//   POST /api/contact     public form (JSON from site.js, or a plain form post without JS)
//   GET  /api/health      public, no personal data: hourly check ran < 90 min ago, nothing unsent, last alert went out
//   contactCheck()        hourly cron "17 * * * *": any message of the last 48 h not fully emailed → one alert, marked "alerted (…)"
//   GET  /outils/messages private (Tacto login): every message with its email status, newest first
//
// Emails go through the Cloudflare `send_email` binding EMAIL, from CONTACT_FROM, to every address of CONTACT_TO.
// FREE PLAN RULE: a recipient must be a VERIFIED destination address (Email Routing → Destination addresses),
// otherwise Cloudflare refuses it with E_RECIPIENT_PLAN_RESTRICTED (that error is stored in the status).

import { json } from './auth.js';
import { tooMany, LIMITS as RATE } from './security.js';

const LIMITS = { name: 80, business: 100, contact: 120, site: 200, message: 1500 };
const REQUIRED = ['name', 'business', 'contact'];
const ADDRESS = 'hello@tactoagency.com'; // shown to visitors when sending fails
// Messages in the language of the page that sent the form (hidden "lang" field); French by default
const MESSAGES = {
  fr: { long: 'Message trop long.', unreadable: 'Formulaire illisible.', rate: 'Trop d’envois depuis votre connexion. Réessayez dans une heure.',
    field: 'Un des champs est trop long.', missing: 'Il manque votre nom, votre entreprise ou un moyen de vous joindre.',
    failed: `Votre message n’a pas pu être envoyé. Réessayez, ou écrivez-nous à ${ADDRESS}.`, ok: 'Merci ! On vous répond sous 24 h.' },
  en: { long: 'Message too long.', unreadable: 'Unreadable form.', rate: 'Too many messages from your connection. Please try again in an hour.',
    field: 'One of the fields is too long.', missing: 'Please add your name, your business and a way to reach you.',
    failed: `Your message could not be sent. Please try again, or email us at ${ADDRESS}.`, ok: 'Thank you! We’ll reply within 24 hours.' },
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const recipients = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

const TABLES = [
  'CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, lang TEXT, name TEXT, business TEXT, contact TEXT, site TEXT, message TEXT, email_status TEXT)',
  'CREATE TABLE IF NOT EXISTS checks (id INTEGER PRIMARY KEY AUTOINCREMENT, ran_at TEXT NOT NULL, result TEXT)',
];
const ensure = (env) => env.DB.batch(TABLES.map((sql) => env.DB.prepare(sql)));

// Validation shared by the handler and the tests. Returns {spam} | {error, status} | {data}.
export function parseContact(body) {
  if (String(body.website ?? '').trim()) return { spam: true }; // honeypot
  const d = {};
  for (const [key, max] of Object.entries(LIMITS)) {
    const raw = String(body[key] ?? '');
    const value = (key === 'message' ? raw.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n') : raw.replace(/\s+/g, ' ')).trim();
    if (value.length > max) return { error: 'field', status: 400 };
    d[key] = value;
  }
  if (REQUIRED.some((k) => !d[k])) return { error: 'missing', status: 400 };
  if (d.site && !/^https?:\/\//i.test(d.site)) d.site = `https://${d.site}`; // never store a javascript: link
  return { data: d };
}

// One retry after 1 s for a temporary failure. A recipient/plan refusal is permanent and is not retried.
async function sendRetry(env, msg) {
  try { return await env.EMAIL.send(msg); } catch (e) {
    if (e && /RECIPIENT|NOT_ALLOWED|INVALID/i.test(String(e.code || e.message))) throw e;
    await new Promise((r) => setTimeout(r, 1000));
    return env.EMAIL.send(msg);
  }
}
const why = (e) => String((e && (e.code || e.message)) || 'unknown').slice(0, 120);

async function notify(env, d) {
  const rows = [['Nom', d.name], ['Entreprise / projet', d.business], ['Contact', d.contact], ['Site actuel', d.site || '—'], ['Message', d.message || '—'], ['Langue', d.lang]];
  const text = rows.map(([k, v]) => `${k} : ${v}`).join('\n') + (isEmail(d.contact) ? '\n\nRépondez à cet e-mail pour lui écrire.' : '');
  const html = '<table cellpadding="6" style="font-family:Arial,sans-serif;font-size:15px;border-collapse:collapse">'
    + rows.map(([k, v]) => `<tr><td style="color:#666;vertical-align:top"><b>${esc(k)}</b></td><td style="white-space:pre-wrap">${esc(v)}</td></tr>`).join('')
    + '</table>';
  const to = recipients(env.CONTACT_TO);
  // One message PER recipient: if one address is refused, the others still get it.
  const results = await Promise.allSettled(to.map((t) => sendRetry(env, {
    from: { email: env.CONTACT_FROM, name: 'Site Tacto' },
    to: [t],
    ...(isEmail(d.contact) ? { replyTo: { email: d.contact, name: d.name } } : {}),
    subject: `Nouveau contact — ${d.name} · ${d.business}`,
    text,
    html,
  })));
  const errors = [];
  results.forEach((r, i) => { if (r.status === 'rejected') { errors.push(`${to[i]}: ${why(r.reason)}`); console.error('contact email failed', to[i], why(r.reason)); } });
  return { ok: results.filter((r) => r.status === 'fulfilled').length, total: to.length, errors };
}

function answer(isJson, lang, data, status) {
  if (isJson) return json(data, status);
  // Without JavaScript: a plain page that tells the truth (never a silent redirect)
  const m = MESSAGES[lang];
  const text = data.ok ? m.ok : (data.error || m.failed);
  const back = lang === 'en' ? '/en/#contact' : '/#contact';
  return new Response(`<!DOCTYPE html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tacto</title><link rel="stylesheet" href="/assets/site.css"><main class="wrap"><p>${esc(text)}</p><p><a href="${back}">←</a></p></main></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export async function receiveContact(request, env) {
  if (Number(request.headers.get('Content-Length') ?? 0) > 16_000) return json({ ok: false, error: MESSAGES.fr.long }, 413);
  const isJson = (request.headers.get('Content-Type') ?? '').includes('application/json');
  let body;
  try { body = isJson ? await request.json() : Object.fromEntries(await request.formData()); } catch { return json({ ok: false, error: MESSAGES.fr.unreadable }, 400); }
  const lang = body.lang === 'en' ? 'en' : 'fr';
  const m = MESSAGES[lang];
  const parsed = parseContact(body);
  if (parsed.spam) return answer(isJson, lang, { ok: true }, 200); // bots get "ok", nothing is stored or sent
  if (parsed.error) return answer(isJson, lang, { ok: false, error: m[parsed.error] }, parsed.status);
  if (await tooMany(env, request, 'contact', RATE.contact.max, RATE.contact.window)) return answer(isJson, lang, { ok: false, error: m.rate }, 429);
  const d = { ...parsed.data, lang };

  // 1. Saved first, so nothing can be lost even if every email fails
  let id = null;
  try {
    await ensure(env);
    const r = await env.DB.prepare('INSERT INTO contacts (created_at, lang, name, business, contact, site, message, email_status) VALUES (?,?,?,?,?,?,?,?)')
      .bind(new Date().toISOString(), lang, d.name, d.business, d.contact, d.site, d.message, 'pending').run();
    id = r.meta?.last_row_id ?? null;
  } catch (e) { console.error('contact save failed', why(e)); }

  // 2. One email per recipient
  let n = { ok: 0, total: 0, errors: [] };
  try { n = await notify(env, d); } catch (e) { n.errors.push(`all: ${why(e)}`); console.error('contact email failed', why(e)); }

  // 3. Exact result written back (the error of each refused address included)
  if (id != null) {
    const status = (n.total > 0 && n.ok === n.total ? 'sent' : n.ok > 0 ? `PARTIAL ${n.ok}/${n.total}` : 'FAILED') + (n.errors.length ? ` · ${n.errors.join(' | ')}` : '');
    try { await env.DB.prepare('UPDATE contacts SET email_status=? WHERE id=?').bind(status.slice(0, 400), id).run(); } catch { /* the hourly check will still see "pending" */ }
  }

  // 4. Honest answer: thank-you ONLY if at least one email really left
  if (n.ok === 0) return answer(isJson, lang, { ok: false, error: m.failed }, 502);
  return answer(isJson, lang, { ok: true }, 200);
}

// Not fully emailed in the last 48 h and not yet alerted. "pending" younger than 10 min = being sent right now;
// older = the Worker died between saving and emailing → alerted too.
const UNSENT_SQL = (cols) => `SELECT ${cols} FROM contacts WHERE email_status NOT LIKE 'sent%' AND email_status NOT LIKE 'alerted%' AND created_at > ? AND NOT (email_status = 'pending' AND created_at > ?)`;
const unsentArgs = () => [new Date(Date.now() - 48 * 3600e3).toISOString(), new Date(Date.now() - 10 * 60e3).toISOString()];

export async function contactCheck(env) {
  await ensure(env);
  const { results } = await env.DB.prepare(`${UNSENT_SQL('id, created_at, name, business, contact, site, message, email_status')} ORDER BY id`).bind(...unsentArgs()).all();
  let result = 'nothing to alert';
  if (results && results.length) {
    const to = recipients(env.CONTACT_ALERT || env.CONTACT_TO);
    const list = results.map((r) => `#${r.id} ${r.created_at} [${r.email_status}]\n${r.name} · ${r.business} · ${r.contact}${r.site ? ` · ${r.site}` : ''}\n${r.message || ''}`).join('\n\n---\n\n');
    const sends = await Promise.allSettled(to.map((t) => sendRetry(env, {
      from: { email: env.CONTACT_FROM, name: 'Site Tacto' },
      to: [t],
      subject: `ATTENTION — ${results.length} message(s) du site Tacto non envoyé(s) par e-mail`,
      text: `Ces messages sont enregistrés mais au moins un destinataire ne les a pas reçus. Répondez-leur :\n\n${list}`,
    })));
    const okN = sends.filter((r) => r.status === 'fulfilled').length;
    result = `${results.length} message(s), alert sent ${okN}/${to.length}` + (okN < to.length ? ` · ${sends.map((r, i) => (r.status === 'rejected' ? `${to[i]}: ${why(r.reason)}` : '')).filter(Boolean).join(' | ')}` : '');
    if (okN) for (const r of results) await env.DB.prepare('UPDATE contacts SET email_status=? WHERE id=?').bind(`alerted (${r.email_status})`.slice(0, 400), r.id).run();
  }
  await env.DB.prepare('INSERT INTO checks (ran_at, result) VALUES (?, ?)').bind(new Date().toISOString(), result.slice(0, 500)).run();
  return results ? results.length : 0;
}

// GET /api/health — public, NO personal data (addresses masked). Read by the GitHub monitor in the metodas repo.
export async function health(env) {
  const out = { ok: false, now: new Date().toISOString(), email_binding: Boolean(env.EMAIL), recipients: recipients(env.CONTACT_TO).length };
  try {
    const last = await env.DB.prepare('SELECT ran_at, result FROM checks ORDER BY id DESC LIMIT 1').first();
    out.last_check_at = last ? last.ran_at : null;
    out.last_check_age_min = last ? Math.round((Date.now() - Date.parse(last.ran_at)) / 60000) : null;
    out.last_check_result = last ? String(last.result).replace(/[^\s@<>]+@[^\s@<>]+/g, '[email]').slice(0, 200) : null;
    const u = await env.DB.prepare(UNSENT_SQL('COUNT(*) AS n')).bind(...unsentArgs()).first();
    out.unsent_unalerted_48h = u ? u.n : null;
    const day = await env.DB.prepare('SELECT COUNT(*) AS n FROM contacts WHERE created_at > ?').bind(new Date(Date.now() - 24 * 3600e3).toISOString()).first();
    out.contacts_24h = day ? day.n : null;
    const alertFailed = last && /alert sent 0\//.test(String(last.result));
    out.ok = !!last && out.last_check_age_min < 90 && out.unsent_unalerted_48h === 0 && !alertFailed && out.email_binding && out.recipients > 0;
  } catch (e) { out.error = String(e && e.message).slice(0, 200); }
  return new Response(JSON.stringify(out), { status: out.ok ? 200 : 503, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

const link = (contact) => (/@/.test(contact) ? `mailto:${contact}` : `tel:${contact.replace(/[^\d+]/g, '')}`);
const fmt = (d) => new Date(d).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'medium', timeStyle: 'short' });

export async function messagesPage(env) {
  let rows = [];
  try { await ensure(env); rows = (await env.DB.prepare('SELECT * FROM contacts ORDER BY id DESC LIMIT 500').all()).results || []; } catch (e) { console.error('messages read failed', why(e)); }
  // Messages received before Dec 2026 were stored in KV (no email was sent for them): still listed, read-only
  let old = [];
  try {
    const { keys } = await env.CMS_KV.list({ prefix: 'contact:' });
    old = (await Promise.all(keys.map((k) => env.CMS_KV.get(k.name, 'json')))).filter(Boolean).reverse();
  } catch { /* no KV: nothing old to show */ }
  const card = (m, status) => `
    <article class="card msg">
      <div class="msg__top"><strong>${esc(m.business)}</strong><span>${fmt(m.created_at || m.date)}</span></div>
      <p>${esc(m.name)} · <a href="${esc(link(m.contact))}">${esc(m.contact)}</a>${m.site ? ` · <a href="${esc(m.site)}" target="_blank" rel="noopener">${esc(m.site)}</a>` : ''}</p>
      ${m.message ? `<p class="msg__text">${esc(m.message)}</p>` : ''}
      <p class="msg__status">E-mail : ${esc(status)}</p>
    </article>`;
  const items = rows.map((m) => card(m, m.email_status)).join('') + old.map((m) => card(m, 'avant décembre 2026, pas d’e-mail')).join('');
  return new Response(`<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tacto — Messages</title><meta name="robots" content="noindex">
<link rel="icon" type="image/png" href="/assets/brand/icon-32.png"><link rel="stylesheet" href="/app.css"></head>
<body>
  <header class="top">
    <img class="top__logo" src="/logo.png" alt="Tacto" width="640" height="200">
    <nav class="top__links"><a class="link" href="/outils">Images</a><a class="top__logout" href="/logout">Log out</a></nav>
  </header>
  <main class="wrap msgs">
    <h1>Messages du site (${rows.length + old.length})</h1>
    ${items || '<p class="msgs__empty">Aucun message pour l’instant.</p>'}
  </main>
</body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
