/* =========================================================
   MongoDB connection shared by the website server, the admin
   server and the admin CLI.
   - MONGODB_URI: connection string (MongoDB Atlas or any server)
   - MONGODB_DB:  database name (default "axcenn")
   The connection is created once per process and reused, which
   also suits serverless hosts. Indexes are created on first use.

   Collections
     enquiries       employer hiring enquiries
     counters        sequence for human-readable enquiry numbers
     admin_users     admin accounts (password stored as scrypt hash)
     admin_sessions  signed-in admin sessions (token stored as SHA-256 hash, TTL)
     rate_hits       login / enquiry rate-limit records (TTL 24 h)
   ========================================================= */
'use strict';

const { MongoClient, ObjectId } = require('mongodb');

let client = null;
let dbPromise = null;

const mongoConfigured = () => !!process.env.MONGODB_URI;

async function ensureIndexes(db) {
  await Promise.all([
    db.collection('enquiries').createIndexes([
      { key: { createdAt: -1 } },
      { key: { status: 1, createdAt: -1 } },
      { key: { industry: 1, createdAt: -1 } },
      { key: { ref: 1 }, unique: true }
    ]),
    db.collection('admin_users').createIndex({ username: 1 }, { unique: true }),
    db.collection('admin_sessions').createIndexes([
      { key: { tokenHash: 1 }, unique: true },
      { key: { username: 1 } },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 }        // MongoDB removes expired sessions
    ]),
    db.collection('rate_hits').createIndexes([
      { key: { bucket: 1, client: 1, createdAt: -1 } },
      { key: { createdAt: 1 }, expireAfterSeconds: 24 * 3600 }
    ])
  ]);
}

/** Returns the connected database (connects and creates indexes on first call). */
async function getDb() {
  if (!mongoConfigured()) {
    const err = new Error('MONGODB_URI is not set. Add your MongoDB connection string to backend/.env (see backend/README.md).');
    err.code = 'NO_DB';
    throw err;
  }
  if (!dbPromise) {
    dbPromise = (async () => {
      client = new MongoClient(process.env.MONGODB_URI, {
        maxPoolSize: Number(process.env.MONGODB_POOL_MAX) || 5,
        serverSelectionTimeoutMS: 10000,
        appName: 'axcenn-website'
      });
      await client.connect();
      const db = client.db(process.env.MONGODB_DB || 'axcenn');
      await ensureIndexes(db);
      return db;
    })().catch(err => { dbPromise = null; client = null; throw err; });
  }
  return dbPromise;
}

async function closeDb() {
  if (client) await client.close();
  client = null;
  dbPromise = null;
}

/** Next human-readable enquiry number: 1001, 1002, ... */
async function nextEnquiryRef(db) {
  const doc = await db.collection('counters').findOneAndUpdate(
    { _id: 'enquiry' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return 1000 + doc.seq;
}

/** Parses a 24-character hex id; returns null for anything else. */
const toObjectId = id => (typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id) ? new ObjectId(id) : null);

module.exports = { getDb, closeDb, mongoConfigured, nextEnquiryRef, toObjectId };
