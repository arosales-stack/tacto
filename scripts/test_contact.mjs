// Unit tests of the contact form safety model. Run: node scripts/test_contact.mjs → must print ALL CONTACT TESTS PASS
import worker from '../src/worker.js';
import { contactCheck } from '../src/contact.js';
import assert from 'node:assert/strict';

function mkEnv({ dbFail = false, mailFail = false, failTo = null, to = 'a@x.co,b@x.co' } = {}) {
  const rows = [], sent = [], checks = [], kv = new Map();
  const DB = {
    batch: async () => { if (dbFail) throw new Error('db down'); },
    prepare: (sql) => {
      const st = { args: [], bind(...a) { st.args = a; return st; },
        run: async () => {
          if (dbFail) throw new Error('db down');
          if (sql.startsWith('INSERT INTO contacts')) { rows.push({ id: rows.length + 1, args: st.args, email_status: 'pending' }); return { meta: { last_row_id: rows.length } }; }
          if (sql.startsWith('UPDATE')) { rows.find((r) => r.id === st.args[1]).email_status = st.args[0]; return {}; }
          if (sql.startsWith('INSERT INTO checks')) { checks.push(st.args); return {}; }
          return {};
        },
        all: async () => ({ results: [] }), first: async () => null };
      return st;
    },
  };
  const env = {
    CONTACT_TO: to, CONTACT_FROM: 'forms@tactoagency.com', DB,
    CMS_KV: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, list: async () => ({ keys: [] }) },
    ASSETS: { fetch: async () => new Response('asset') },
    EMAIL: { send: async (m) => { if (mailFail || (failTo && m.to.includes(failTo))) { const e = new Error('x'); e.code = 'E_DELIVERY_FAILED'; throw e; } sent.push(m); return { messageId: 'm1' }; } },
  };
  return { env, rows, sent, checks };
}
const post = (env, body, ct = 'application/json', origin = 'https://tactoagency.com') => worker.fetch(new Request('https://tactoagency.com/api/contact', { method: 'POST', headers: { 'content-type': ct, Origin: origin, 'CF-Connecting-IP': String(Math.random()) }, body: typeof body === 'string' ? body : JSON.stringify(body) }), env);
const good = { name: 'Ana <b>Test</b>', business: 'Café & Co', contact: 'ana@example.com', site: 'cafe.fr', message: 'Hello', website: '', lang: 'fr' };
let t, r, j;

// all sent: 200 ok, saved as "sent", one email per recipient, reply-to = visitor, HTML escaped
t = mkEnv(); r = await post(t.env, good); j = await r.json(); assert.equal(r.status, 200); assert.equal(j.ok, true);
assert.equal(t.rows.length, 1); assert.equal(t.rows[0].email_status, 'sent'); assert.deepEqual(t.sent.map((m) => m.to[0]).sort(), ['a@x.co', 'b@x.co']);
assert.equal(t.sent[0].replyTo.email, 'ana@example.com'); assert(t.sent[0].html.includes('&lt;b&gt;Test')); assert(!t.sent[0].html.includes('<b>Test'));
assert.equal(t.rows[0].args[5], 'https://cafe.fr');
// phone number as contact: no reply-to
t = mkEnv(); await post(t.env, { ...good, contact: '06 12 34 56 78' }); assert.equal(t.sent[0].replyTo, undefined);
// one recipient refused: still 200, status PARTIAL with the exact error
t = mkEnv({ failTo: 'a@x.co' }); r = await post(t.env, good); assert.equal(r.status, 200); assert.equal(t.sent.length, 1); assert.match(t.rows[0].email_status, /^PARTIAL 1\/2 · a@x\.co: E_DELIVERY_FAILED/);
// every email fails: 502, honest error with our address, saved as FAILED
t = mkEnv({ mailFail: true }); r = await post(t.env, good); j = await r.json(); assert.equal(r.status, 502); assert.equal(j.ok, false); assert.match(j.error, /hello@tactoagency\.com/); assert.match(t.rows[0].email_status, /^FAILED · /);
// English page gets the English error
t = mkEnv({ mailFail: true }); j = await (await post(t.env, { ...good, lang: 'en' })).json(); assert.match(j.error, /email us at hello@tactoagency\.com/);
// database down: still emailed → 200
t = mkEnv({ dbFail: true }); r = await post(t.env, good); assert.equal(r.status, 200); assert.equal(t.sent.length, 2);
// database AND email down: 502
t = mkEnv({ dbFail: true, mailFail: true }); r = await post(t.env, good); assert.equal(r.status, 502); assert.equal((await r.json()).ok, false);
// no recipient configured: 502 (never a fake ok)
t = mkEnv({ to: '' }); r = await post(t.env, good); assert.equal(r.status, 502); assert.match(t.rows[0].email_status, /^FAILED/);
// invalid: 400, nothing stored or sent
t = mkEnv(); r = await post(t.env, { ...good, business: '' }); j = await r.json(); assert.equal(r.status, 400); assert.equal(j.ok, false); assert.equal(t.rows.length, 0); assert.equal(t.sent.length, 0);
t = mkEnv(); r = await post(t.env, { ...good, name: 'x'.repeat(200) }); assert.equal(r.status, 400);
// honeypot: fake ok, nothing stored or sent
t = mkEnv(); r = await post(t.env, { ...good, website: 'spam' }); assert.equal(r.status, 200); assert.equal(t.rows.length, 0); assert.equal(t.sent.length, 0);
// other origin: 403
t = mkEnv(); r = await post(t.env, good, 'application/json', 'https://evil.example'); assert.equal(r.status, 403); assert.equal(t.rows.length, 0);
// unreadable body: 400
t = mkEnv(); r = await post(t.env, 'not json'); assert.equal(r.status, 400);
// plain form post without JS: a page that tells the truth
t = mkEnv(); r = await post(t.env, new URLSearchParams(good).toString(), 'application/x-www-form-urlencoded'); assert.equal(r.status, 200); assert.match(await r.text(), /Merci/);
t = mkEnv({ mailFail: true }); r = await post(t.env, new URLSearchParams(good).toString(), 'application/x-www-form-urlencoded'); assert.equal(r.status, 502); assert.match(await r.text(), /hello@tactoagency\.com/);
// temporary failure retried once; recipient/plan refusal not retried
{ let n = 0; const t3 = mkEnv({ to: 'a@x.co' }); t3.env.EMAIL.send = async (m) => { n++; if (n === 1) { const e = new Error('t'); e.code = 'E_INTERNAL'; throw e; } t3.sent.push(m); };
  r = await post(t3.env, good); assert.equal(r.status, 200); assert.equal(n, 2); assert.equal(t3.rows[0].email_status, 'sent');
  let k = 0; const t4 = mkEnv({ to: 'a@x.co' }); t4.env.EMAIL.send = async () => { k++; const e = new Error('r'); e.code = 'E_RECIPIENT_PLAN_RESTRICTED'; throw e; };
  r = await post(t4.env, good); assert.equal(r.status, 502); assert.equal(k, 1); assert.match(t4.rows[0].email_status, /E_RECIPIENT_PLAN_RESTRICTED/); }

// hourly check: alerts only what was not fully emailed, marks it alerted, always logs a run
{
  const sent = [], updates = [], checks = [];
  const mk = (rows, failAlert = false) => ({ CONTACT_TO: 'a@x.co', CONTACT_FROM: 'forms@tactoagency.com',
    DB: { batch: async () => {}, prepare: (sql) => ({ bind: (...a) => ({ all: async () => ({ results: rows }), run: async () => { if (sql.startsWith('UPDATE')) updates.push(a); if (sql.startsWith('INSERT INTO checks')) checks.push(a); return {}; } }) }) },
    EMAIL: { send: async (m) => { if (failAlert) { const e = new Error('x'); e.code = 'E_X'; throw e; } sent.push(m); } } });
  assert.equal(await contactCheck(mk([])), 0); assert.equal(sent.length, 0); assert.equal(checks[0][1], 'nothing to alert');
  assert.equal(await contactCheck(mk([{ id: 7, created_at: '2026-12-10T10:00:00Z', name: 'Ann', business: 'Shop', contact: 'a@b.co', site: '', message: 'hi', email_status: 'FAILED' }])), 1);
  assert.equal(sent.length, 1); assert.deepEqual(sent[0].to, ['a@x.co']); assert.match(sent[0].text, /Ann/);
  assert.equal(updates[0][1], 7); assert.match(updates[0][0], /^alerted \(FAILED\)/); assert.match(checks[1][1], /alert sent 1\/1/);
  // alert itself fails: not marked alerted, logged "sent 0/1"
  updates.length = 0; await contactCheck(mk([{ id: 8, created_at: '2026-12-10T10:00:00Z', name: 'B', business: 'S', contact: 'x', email_status: 'pending' }], true));
  assert.equal(updates.length, 0); assert.match(checks[2][1], /alert sent 0\/1/);
}
// health: 200 only with a fresh check, nothing unsent, binding + recipients; never shows an address
{
  const mkH = (last, n, extra = {}) => ({ CONTACT_TO: 'a@x.co', EMAIL: {}, ...extra,
    DB: { prepare: (sql) => ({ first: async () => (sql.includes('FROM checks') ? last : null), bind: () => ({ first: async () => ({ n }) }) }) } });
  const get = (env) => worker.fetch(new Request('https://tactoagency.com/api/health'), env);
  const fresh = { ran_at: new Date().toISOString(), result: 'nothing to alert' };
  r = await get(mkH(fresh, 0)); assert.equal(r.status, 200); assert.equal((await r.json()).ok, true);
  r = await get(mkH(fresh, 1)); assert.equal(r.status, 503);
  r = await get(mkH({ ran_at: new Date(Date.now() - 3 * 3600e3).toISOString(), result: 'nothing to alert' }, 0)); assert.equal(r.status, 503);
  r = await get(mkH(null, 0)); assert.equal(r.status, 503);
  r = await get(mkH(fresh, 0, { EMAIL: undefined })); assert.equal(r.status, 503);
  r = await get(mkH({ ran_at: new Date().toISOString(), result: '1 message(s), alert sent 0/1 · a@x.co: X' }, 0)); j = await r.json(); assert.equal(r.status, 503); assert(!JSON.stringify(j).includes('a@x.co'));
}
console.log('ALL CONTACT TESTS PASS');
