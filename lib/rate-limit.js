/* Rate limits stored in MongoDB, so they hold across server instances and restarts.
   Old records expire automatically through the TTL index on rate_hits.createdAt. */
'use strict';

const { getDb } = require('./db');

/** The visitor's IP address. Render puts Cloudflare in front of every service, and Cloudflare
    sets this header itself, so visitors cannot fake it. Other hosts use TRUST_PROXY. */
const clientIp = req => (process.env.RENDER && req.get('cf-connecting-ip')) || req.ip || 'unknown';

function rateLimiter(bucket, max, windowMs) {
  const col = async () => (await getDb()).collection('rate_hits');
  return {
    async tooMany(client) {
      const n = await (await col()).countDocuments({ bucket, client, createdAt: { $gt: new Date(Date.now() - windowMs) } });
      return n >= max;
    },
    async hit(client) {
      await (await col()).insertOne({ bucket, client, createdAt: new Date() });
    },
    async clear(client) {
      await (await col()).deleteMany({ bucket, client });
    }
  };
}

module.exports = { rateLimiter, clientIp };
