/* =========================================================
   Admin accounts and sessions (MongoDB).
   - Passwords are hashed with scrypt and a random salt; only the hash is stored.
   - Usernames are case-insensitive (stored in lower case).
   - After MAX_FAILED wrong passwords an account is locked for LOCK_MINUTES.
   - Session tokens are random 256-bit values; only their SHA-256 hash is stored.
   ========================================================= */
'use strict';

const crypto = require('crypto');

const N = 16384, R = 8, P = 1, KEYLEN = 64;
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 256;
const USERNAME_RE = /^[a-z0-9._@-]{3,64}$/;
const MAX_FAILED = 8;
const LOCK_MINUTES = 15;

const normUser = u => String(u || '').trim().toLowerCase();

const scrypt = (secret, salt, n = N, r = R, p = P) => new Promise((resolve, reject) =>
  crypto.scrypt(String(secret), salt, KEYLEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))));

async function hashPassword(secret) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(secret, salt);
  return ['scrypt', N, R, P, salt.toString('base64'), hash.toString('base64')].join('$');
}

async function verifyPassword(secret, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(secret, Buffer.from(salt, 'base64'), Number(n), Number(r), Number(p));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Spend the same time as a real check, so response times do not reveal which usernames exist.
let dummyHash = null;
async function burnTime(secret) {
  if (!dummyHash) dummyHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
  await verifyPassword(secret || 'x', dummyHash);
}

function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD_LENGTH) return `The password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (pw.length > MAX_PASSWORD_LENGTH) return `The password must be at most ${MAX_PASSWORD_LENGTH} characters.`;
  return '';
}

/** Checks a username + password. Returns the username, or null for any failure (including a locked account). */
async function checkLogin(db, username, password) {
  const users = db.collection('admin_users');
  username = normUser(username);
  password = String(password || '');
  if (!USERNAME_RE.test(username) || !password || password.length > MAX_PASSWORD_LENGTH) { await burnTime(password); return null; }
  const user = await users.findOne({ username });
  if (!user) { await burnTime(password); return null; }
  if (user.lockedUntil && user.lockedUntil > new Date()) { await burnTime(password); return null; }
  if (!(await verifyPassword(password, user.passwordHash))) {
    const failed = (user.failedLogins || 0) + 1;
    const set = failed >= MAX_FAILED
      ? { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60000) }
      : { failedLogins: failed };
    await users.updateOne({ _id: user._id }, { $set: set });
    return null;
  }
  await users.updateOne({ _id: user._id }, { $set: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
  return user.username;
}

/** Creates the admin, or replaces its password and signs out all its sessions. */
async function setAdmin(db, username, password) {
  username = normUser(username);
  if (!USERNAME_RE.test(username)) throw new Error('Username must be 3–64 characters: letters, numbers, . _ @ or -');
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const now = new Date();
  const res = await db.collection('admin_users').updateOne(
    { username },
    { $set: { passwordHash: await hashPassword(password), updatedAt: now, failedLogins: 0, lockedUntil: null },
      $setOnInsert: { username, createdAt: now } },
    { upsert: true });
  await db.collection('admin_sessions').deleteMany({ username });
  return res.upsertedCount ? 'created' : 'updated';
}

/** Changes a signed-in admin's password after checking the current one; signs out its other sessions. */
async function changePassword(db, username, current, next, keepTokenHash) {
  const user = await db.collection('admin_users').findOne({ username: normUser(username) });
  if (!user || !(await verifyPassword(String(current || ''), user.passwordHash))) return { ok: false, error: 'Your current password is incorrect.' };
  const problem = passwordProblem(next);
  if (problem) return { ok: false, error: problem };
  if (next === current) return { ok: false, error: 'Choose a password different from your current one.' };
  await db.collection('admin_users').updateOne({ _id: user._id }, { $set: { passwordHash: await hashPassword(next), updatedAt: new Date() } });
  await db.collection('admin_sessions').deleteMany({ username: user.username, tokenHash: { $ne: keepTokenHash } });
  return { ok: true };
}

async function removeAdmin(db, username) {
  username = normUser(username);
  await db.collection('admin_sessions').deleteMany({ username });
  const res = await db.collection('admin_users').deleteOne({ username });
  return res.deletedCount > 0;
}

async function listAdmins(db) {
  return db.collection('admin_users')
    .find({}, { projection: { _id: 0, username: 1, createdAt: 1, updatedAt: 1, lastLoginAt: 1, lockedUntil: 1 } })
    .sort({ username: 1 }).toArray();
}

/* ---------------- sessions ---------------- */
const tokenHash = t => crypto.createHash('sha256').update(t).digest('hex');

async function createSession(db, username, meta, hours) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  await db.collection('admin_sessions').insertOne({
    tokenHash: tokenHash(token), username, createdAt: now, lastSeenAt: now,
    expiresAt: new Date(now.getTime() + hours * 3600 * 1000),
    ip: String(meta.ip || '').slice(0, 64), userAgent: String(meta.userAgent || '').slice(0, 300)
  });
  return token;
}

/** Returns { username, tokenHash } for a valid token, enforcing absolute expiry and idle timeout. */
async function findSession(db, token, idleMinutes) {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const sessions = db.collection('admin_sessions');
  const h = tokenHash(token);
  const s = await sessions.findOne({ tokenHash: h });
  if (!s) return null;
  const now = Date.now();
  if (s.expiresAt.getTime() <= now || now - s.lastSeenAt.getTime() > idleMinutes * 60000) {
    await sessions.deleteOne({ _id: s._id });
    return null;
  }
  if (now - s.lastSeenAt.getTime() > 60000) await sessions.updateOne({ _id: s._id }, { $set: { lastSeenAt: new Date(now) } });
  return { username: s.username, tokenHash: h };
}

async function endSession(db, token) {
  if (token && /^[a-f0-9]{64}$/.test(token)) await db.collection('admin_sessions').deleteOne({ tokenHash: tokenHash(token) });
}

module.exports = {
  checkLogin, setAdmin, changePassword, removeAdmin, listAdmins,
  createSession, findSession, endSession,
  USERNAME_RE, MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH
};
