/* =========================================================
   AXCENN CONSULTING — backend
   One server on one address for both the website and the admin panel:
   - POST /api/enquiries   from the website (frontend/): validates an
     employer hiring enquiry, stores it in MongoDB and emails it to
     the AXCENN inbox. Open to the public, rate limited.
   - everything else       admin sign-in and enquiry management
     (admin-server.js). Needs a signed-in session.
   ========================================================= */
'use strict';

const express = require('express');
require('./lib/env').loadEnv();

const { getDb, mongoConfigured, nextEnquiryRef } = require('./lib/db');
const { validateLead } = require('./lib/enquiries');
const { rateLimiter, clientIp } = require('./lib/rate-limit');
const { listAdmins } = require('./lib/auth');
const { sendEnquiryEmail, mailConfigured, NOTIFY_EMAIL } = require('./lib/mailer');
const admin = require('./admin-server');

const PORT = Number(process.env.PORT) || 3001;   // hosts such as Render set PORT
const PROD = process.env.NODE_ENV === 'production';
// Websites allowed to send enquiries from the browser. Localhost is always allowed in development.
const SITE_ORIGINS = (process.env.SITE_ORIGINS || 'https://www.axcennconsulting.com,https://axcennconsulting.com')
  .split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
const isAllowedOrigin = origin => SITE_ORIGINS.includes(origin) || (!PROD && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---- CORS: the website runs on its own address, so the browser asks permission first.
   Only this one route is open to it; the admin routes allow no other website. ---- */
function fromWebsite(req, res, next) {
  const origin = req.get('origin');
  res.vary('Origin');
  if (origin && isAllowedOrigin(origin)) res.set('Access-Control-Allow-Origin', origin);
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' });
  if (PROD) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
}
app.options('/api/enquiries', fromWebsite, (req, res) => {
  res.set({ 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' });
  res.status(204).end();
});

/* ---- enquiry submission ---- */
const submitLimiter = rateLimiter('submit', 10, 60 * 60 * 1000);   // 10 enquiries per IP per hour

app.post('/api/enquiries', fromWebsite, express.json({ limit: '20kb' }), wrap(async (req, res) => {
  if (!mongoConfigured()) {
    console.error('[config] Enquiry rejected: MONGODB_URI is not set.');
    return res.status(503).json({ ok: false, error: 'Enquiries are temporarily unavailable. Please email admin@axcennconsulting.com.' });
  }
  const ip = clientIp(req);
  if (await submitLimiter.tooMany(ip)) return res.status(429).json({ ok: false, error: 'Too many enquiries from this connection. Please try again later.' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.company_website) return res.status(201).json({ ok: true });   // honeypot: accept silently, store nothing
  const { lead, errors } = validateLead(body);
  if (Object.keys(errors).length) return res.status(400).json({ ok: false, error: 'Please review the highlighted fields.', fields: errors });
  await submitLimiter.hit(ip);

  const db = await getDb();
  const now = new Date();
  const ref = await nextEnquiryRef(db);
  const doc = { ref, ...lead, source: 'Website', status: 'New', notes: '', consentAt: now, createdAt: now, updatedAt: now };
  await db.collection('enquiries').insertOne(doc);

  // Email the enquiry to the business inbox. It is already stored, so a mail failure is logged, not shown to the visitor.
  try {
    const r = await sendEnquiryEmail(lead, ref);
    if (!r.sent) console.warn(`[mail] enquiry #${ref} stored but not emailed: SMTP is not configured (set SMTP_HOST, see backend/README.md).`);
  } catch (err) {
    console.error(`[mail] enquiry #${ref} stored but the email to ${NOTIFY_EMAIL} failed:`, err.message);
  }
  res.status(201).json({ ok: true, ref });
}));

/* ---- admin panel and its API ---- */
app.use(admin);

app.use((err, req, res, next) => {   // eslint-disable-line no-unused-vars
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  const error = status < 500 ? 'Invalid request.' : 'We could not submit your enquiry just now. Please try again, or email admin@axcennconsulting.com.';
  res.status(status).json({ ok: false, error });
});

module.exports = app;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`AXCENN backend running at http://localhost:${PORT}`);
    console.log(mailConfigured()
      ? `Enquiry emails: sent to ${NOTIFY_EMAIL}`
      : `Enquiry emails: OFF (set SMTP_HOST etc. to email enquiries to ${NOTIFY_EMAIL})`);
    if (!mongoConfigured()) return console.log('Database:       NOT CONFIGURED. Set MONGODB_URI in backend/.env. Enquiries and admin sign-in are refused until then.');
    getDb()
      .then(async db => {
        console.log(`Database:       connected (${db.databaseName})`);
        if (!(await listAdmins(db)).length) console.log('No admin account yet. Create one with:  npm run admin:set');
      })
      .catch(err => console.error('[db] Could not connect to MongoDB:', err.message));
  });
}
