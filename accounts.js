#!/usr/bin/env node
/* =========================================================
   Manage admin accounts (stored in MongoDB, passwords hashed).
     npm run admin:set              create an admin, or reset its password
     npm run admin:list             list admin accounts
     npm run admin:remove -- NAME   remove an admin and sign out its sessions
   Uses MONGODB_URI from the environment or backend/.env, the same
   database as the website and admin servers. The password is
   typed hidden and is never stored as text.
   ========================================================= */
'use strict';

const readline = require('readline');
require('./lib/env').loadEnv();

const { getDb, closeDb } = require('./lib/db');
const { setAdmin, removeAdmin, listAdmins, USERNAME_RE, MIN_PASSWORD_LENGTH } = require('./lib/auth');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
const lines = rl[Symbol.asyncIterator]();
let muted = false;
rl._writeToOutput = s => { if (!muted) process.stdout.write(s); };

async function ask(question, hidden = false) {
  process.stdout.write(question);
  muted = hidden;
  const { value, done } = await lines.next();
  muted = false;
  if (hidden) process.stdout.write('\n');
  if (done) throw new Error('Input ended.');
  return String(value);
}

async function main() {
  const [cmd = 'set', arg] = process.argv.slice(2);
  const db = await getDb();
  console.log(`Database: MongoDB (${db.databaseName})`);

  if (cmd === 'list') {
    const admins = await listAdmins(db);
    if (!admins.length) console.log('No admin accounts. Create one with: npm run admin:set');
    admins.forEach(a => {
      const last = a.lastLoginAt ? `last sign-in ${a.lastLoginAt.toISOString()}` : 'never signed in';
      const locked = a.lockedUntil && a.lockedUntil > new Date() ? `, LOCKED until ${a.lockedUntil.toISOString()}` : '';
      console.log(`- ${a.username}  (${last}${locked})`);
    });
    return;
  }

  if (cmd === 'remove') {
    const name = arg || (await ask('Username to remove: ')).trim();
    console.log((await removeAdmin(db, name)) ? `Removed "${name}" and signed out its sessions.` : `No admin named "${name}".`);
    return;
  }

  if (cmd !== 'set') throw new Error(`Unknown command "${cmd}". Use set, list or remove.`);

  const username = (arg || await ask('Admin username: ')).trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw new Error('Username must be 3–64 characters: letters, numbers, . _ @ or -');
  const password = await ask(`Password (min ${MIN_PASSWORD_LENGTH} characters, hidden): `, true);
  const again = await ask('Type the password again (hidden): ', true);
  if (again !== password) throw new Error('The two passwords do not match. Nothing was changed.');
  const result = await setAdmin(db, username, password);
  console.log(result === 'created'
    ? `Admin "${username}" created. Sign in to the admin panel (http://localhost:4000 on this computer).`
    : `Password for "${username}" changed. Its existing sessions were signed out and the account was unlocked.`);
}

main()
  .then(async () => { rl.close(); await closeDb(); process.exit(0); })
  .catch(async err => { rl.close(); await closeDb().catch(() => {}); console.error('Error: ' + err.message); process.exit(1); });
