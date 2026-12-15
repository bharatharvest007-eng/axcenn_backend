/* =========================================================
   AXCENN CONSULTING — admin server
   Serves the React admin panel (built from admin/) and its API, on its own port
   (ADMIN_PORT, default 4001) or its own domain in production,
   e.g. admin.axcennconsulting.com. Shares the MongoDB database
   with the enquiry API (server.js).

   Security
   - Accounts are created only from the command line (npm run admin:set);
     there is no public sign-up.
   - Passwords: scrypt hashes; accounts lock after repeated failures;
     5 failed logins per IP per 15 minutes.
   - Sessions: random token in an HttpOnly, SameSite=Strict cookie
     (Secure + __Host- prefix in production); only a hash is stored.
     Absolute lifetime SESSION_HOURS (8), idle timeout
     SESSION_IDLE_MINUTES (60).
   - State-changing requests need a custom header and a same-origin
     Origin header (CSRF defence on top of SameSite).
   - Strict Content-Security-Policy, no caching, not indexable.
   ========================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
require('./lib/env').loadEnv();

const { getDb, mongoConfigured, toObjectId } = require('./lib/db');
const { INDUSTRIES, STATUSES, clean, toAdminJson } = require('./lib/enquiries');
const { rateLimiter } = require('./lib/rate-limit');
const auth = require('./lib/auth');

const PORT = Number(process.env.ADMIN_PORT || process.env.PORT) || 4001;   // hosts such as Render set PORT
const PROD = process.env.NODE_ENV === 'production';
const SESSION_HOURS = Number(process.env.SESSION_HOURS) || 8;
const IDLE_MINUTES = Number(process.env.SESSION_IDLE_MINUTES) || 60;
const COOKIE = PROD ? '__Host-axcenn_admin' : 'axcenn_admin';
const UI_DIR = path.join(__dirname, '..', 'admin', 'dist');   // created by `npm run build` in admin/
const UI_PAGE = path.join(UI_DIR, 'index.html');
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
            "img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': CSP,
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  });
  if (PROD) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { return ''; }
    }
  }
  return '';
}
const cookieAttrs = maxAge => `Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${PROD ? '; Secure' : ''}`;
const setSessionCookie = (res, token) => res.append('Set-Cookie', `${COOKIE}=${token}; ${cookieAttrs(SESSION_HOURS * 3600)}`);
const clearSessionCookie = res => res.append('Set-Cookie', `${COOKIE}=; ${cookieAttrs(0)}`);

async function currentSession(req) {
  const token = readCookie(req, COOKIE);
  if (!token) return null;
  const s = await auth.findSession(await getDb(), token, IDLE_MINUTES);
  return s && { ...s, token };
}

// CSRF defence for every state-changing request (in addition to SameSite=Strict cookies).
function sameOrigin(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const origin = req.get('origin');
  if (origin && origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ ok: false, error: 'Forbidden.' });
  if (req.get('X-Requested-With') !== 'axcenn-admin') return res.status(403).json({ ok: false, error: 'Forbidden.' });
  next();
}

/* ---------------- configuration check ---------------- */
if (!mongoConfigured()) {
  app.use((req, res) => res.status(503).json({ ok: false, error: 'The database is not connected yet. Add MONGODB_URI to backend/.env, then restart the backend.' }));
}

/* ---------------- admin panel (React, admin/dist) ---------------- */
// The page holds no data: it asks /api/session who is signed in and shows the sign-in form or the dashboard.
app.use('/static', express.static(path.join(UI_DIR, 'static'), { maxAge: '1y', immutable: true }));   // file names change with their content
app.get('/favicon.png', (req, res) => res.sendFile(path.join(UI_DIR, 'favicon.png')));
app.get('/robots.txt', (req, res) => res.type('text').send('User-agent: *\nDisallow: /\n'));
app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!fs.existsSync(UI_PAGE)) return res.status(503).type('text').send('The admin panel has not been built yet. Run `npm run build` in the admin folder.');
  res.sendFile(UI_PAGE);
});
app.get(['/login', '/admin', '/dashboard'], (req, res) => res.redirect(302, '/'));

/* ---------------- authentication ---------------- */
const loginLimiter = rateLimiter('admin-login', 5, 15 * 60 * 1000);   // 5 failed attempts per IP per 15 minutes

app.post('/auth/login', sameOrigin, express.json({ limit: '2kb' }), wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const ip = req.ip || 'unknown';
  if (await loginLimiter.tooMany(ip)) return res.status(429).json({ ok: false, error: 'Too many failed attempts. Please wait 15 minutes and try again.' });
  const { username = '', password = '' } = req.body || {};
  const db = await getDb();
  const user = await auth.checkLogin(db, username, password);
  if (!user) {
    await loginLimiter.hit(ip);
    return res.status(401).json({ ok: false, error: 'Incorrect username or password.' });
  }
  await loginLimiter.clear(ip);
  const old = readCookie(req, COOKIE);
  if (old) await auth.endSession(db, old);   // never reuse a pre-login session token
  const token = await auth.createSession(db, user, { ip, userAgent: req.get('user-agent') }, SESSION_HOURS);
  setSessionCookie(res, token);
  res.json({ ok: true });
}));

app.post('/auth/logout', sameOrigin, wrap(async (req, res) => {
  await auth.endSession(await getDb(), readCookie(req, COOKIE));
  clearSessionCookie(res);
  res.json({ ok: true });
}));

/* ---------------- protected API ---------------- */
const requireAdmin = wrap(async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const s = await currentSession(req);
  if (!s) { clearSessionCookie(res); return res.status(401).json({ ok: false, error: 'Your session has ended. Please sign in again.' }); }
  req.admin = s;
  next();
});
app.use(['/api', '/auth/password'], requireAdmin, sameOrigin);

app.post('/auth/password', express.json({ limit: '2kb' }), wrap(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const r = await auth.changePassword(await getDb(), req.admin.username, currentPassword, newPassword, req.admin.tokenHash);
  if (!r.ok) return res.status(400).json(r);
  res.json({ ok: true });
}));

app.get('/api/session', (req, res) => res.json({ ok: true, user: req.admin.username, idleMinutes: IDLE_MINUTES }));

function buildFilter(q) {
  const filter = {};
  if (STATUSES.includes(q.status)) filter.status = q.status;
  if (INDUSTRIES.includes(q.industry)) filter.industry = q.industry;
  const search = clean(q.q, 100);
  if (search) {
    const ref = /^#?\d{1,9}$/.test(search) ? Number(search.replace('#', '')) : null;
    const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = ['fullName', 'company', 'email', 'jobTitle', 'location'].map(f => ({ [f]: rx }));
    if (ref) filter.$or.push({ ref });
  }
  return filter;
}

app.get('/api/enquiries', wrap(async (req, res) => {
  const col = (await getDb()).collection('enquiries');
  const filter = buildFilter(req.query);
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 25, 1), 100);
  const [total, grouped] = await Promise.all([
    col.countDocuments(filter),
    col.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]).toArray()
  ]);
  const pages = Math.max(Math.ceil(total / pageSize), 1);
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), pages);
  const docs = await col.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray();
  const counts = { total: 0 };
  STATUSES.forEach(s => { counts[s] = 0; });
  grouped.forEach(g => { counts[g._id] = g.n; counts.total += g.n; });
  res.json({ ok: true, items: docs.map(toAdminJson), total, page, pages, pageSize, counts, statuses: STATUSES, industries: INDUSTRIES });
}));

app.get('/api/enquiries/:id', wrap(async (req, res) => {
  const _id = toObjectId(req.params.id);
  const doc = _id && await (await getDb()).collection('enquiries').findOne({ _id });
  if (!doc) return res.status(404).json({ ok: false, error: 'Enquiry not found.' });
  res.json({ ok: true, item: toAdminJson(doc) });
}));

app.patch('/api/enquiries/:id', express.json({ limit: '10kb' }), wrap(async (req, res) => {
  const _id = toObjectId(req.params.id);
  if (!_id) return res.status(404).json({ ok: false, error: 'Enquiry not found.' });
  const b = req.body || {};
  const set = {};
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) return res.status(400).json({ ok: false, error: 'Invalid status.' });
    set.status = b.status;
  }
  if (b.notes !== undefined) set.notes = String(b.notes).slice(0, 5000);
  if (!Object.keys(set).length) return res.status(400).json({ ok: false, error: 'Nothing to update.' });
  set.updatedAt = new Date();
  set.updatedBy = req.admin.username;
  const doc = await (await getDb()).collection('enquiries').findOneAndUpdate({ _id }, { $set: set }, { returnDocument: 'after' });
  if (!doc) return res.status(404).json({ ok: false, error: 'Enquiry not found.' });
  res.json({ ok: true, item: toAdminJson(doc) });
}));

app.delete('/api/enquiries/:id', wrap(async (req, res) => {
  const _id = toObjectId(req.params.id);
  const r = _id ? await (await getDb()).collection('enquiries').deleteOne({ _id }) : { deletedCount: 0 };
  if (!r.deletedCount) return res.status(404).json({ ok: false, error: 'Enquiry not found.' });
  console.log(`[admin] ${req.admin.username} deleted enquiry ${req.params.id}`);
  res.json({ ok: true });
}));

app.get('/api/export.csv', wrap(async (req, res) => {
  const docs = await (await getDb()).collection('enquiries').find(buildFilter(req.query)).sort({ createdAt: -1 }).toArray();
  const headers = ['ref', 'createdAt', 'status', 'fullName', 'company', 'email', 'phone', 'jobTitle', 'industry', 'location', 'vacancies', 'timeline', 'requirements', 'notes', 'page'];
  const cell = v => {
    let s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;                 // block spreadsheet formula injection
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const rows = docs.map(toAdminJson);
  const csv = '﻿' + [headers.join(','), ...rows.map(r => headers.map(h => cell(r[h])).join(','))].join('\r\n');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="axcenn-enquiries-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
}));

app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'Not found.' }));
app.use((req, res) => res.status(404).type('text').send('Not found.'));

app.use((err, req, res, next) => {   // eslint-disable-line no-unused-vars
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ ok: false, error: status === 400 ? 'Invalid request.' : 'Something went wrong. Please try again.' });
});

module.exports = app;

if (require.main === module) {
  // Without a database the server still starts, so the panel can say what is missing.
  Promise.resolve(mongoConfigured() ? getDb().then(auth.listAdmins) : null)
    .then(admins => {
      app.listen(PORT, () => {
        console.log(`AXCENN admin server running at http://localhost:${PORT}`);
        if (!admins) console.log('Database: NOT CONFIGURED: set MONGODB_URI in backend/.env. Nobody can sign in until then.');
        else if (!admins.length) console.log('No admin account yet. Create one with:  npm run admin:set');
      });
    })
    .catch(err => { console.error('Could not connect to MongoDB:', err.message); process.exit(1); });
}
