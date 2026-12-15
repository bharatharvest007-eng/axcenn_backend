#!/usr/bin/env node
/* Runs both backend servers together on this computer. Ctrl+C stops them.
     npm start      enquiry API (server.js) and admin server (admin-server.js)
     npm run dev    the same, restarting a server when its code changes
   On live hosts, run them as two services: npm run start:api and npm run start:admin. */
'use strict';

const { spawn } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
require('../lib/env').loadEnv();

const nodeArgs = process.argv.includes('--watch') ? ['--watch', '--watch-preserve-output'] : [];
const servers = [
  { name: 'api', file: 'server.js', env: { API_PORT: process.env.API_PORT || '3001' } },
  { name: 'admin', file: 'admin-server.js', env: { ADMIN_PORT: process.env.ADMIN_PORT || '4001' } }
];

const procs = servers.map(({ name, file, env }) => {
  const p = spawn(process.execPath, [...nodeArgs, file], { cwd: root, env: { ...process.env, ...env } });
  const print = out => chunk => chunk.toString().split('\n').filter(l => l.trim()).forEach(l => out.write(`[${name.padEnd(5)}] ${l}\n`));
  p.stdout.on('data', print(process.stdout));
  p.stderr.on('data', print(process.stderr));
  // One server failing does not stop the other.
  p.on('exit', code => { if (code) { console.error(`[${name.padEnd(5)}] stopped with code ${code}`); process.exitCode = code; } });
  return p;
});
const stop = () => procs.forEach(p => { if (p.exitCode === null) p.kill(); });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
