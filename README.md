# AXCENN backend

Two Node.js servers (Express) that share one MongoDB database:

| Server | File | Local address | Job |
| --- | --- | --- | --- |
| Enquiry API | `server.js` | http://localhost:3001 | Receives enquiries from the website (`POST /api/enquiries`), stores and emails them |
| Admin server | `admin-server.js` | http://localhost:4001 | Admin sign-in and enquiry management. On a live host it also serves the finished admin panel from `admin/dist` |

```
server.js, admin-server.js   the two servers
accounts.js                  command-line tool for admin accounts
scripts/run.js               starts both servers (used by npm start)
lib/                         db, auth, enquiries (validation), rate-limit, mailer, env
.env                         settings and secrets (never commit it)
```

## Run locally

You need Node.js 20.19 or later.

1. **Create a MongoDB Atlas database** (the free M0 tier is enough):
   - Atlas → **Database Access**: create a database user with a strong password.
   - Atlas → **Network Access**: add your computer's IP address.
   - Atlas → **Database → Connect → Drivers**: copy the `mongodb+srv://...` connection string and put the user's password into it.
2. Paste the connection string after `MONGODB_URI=` in `.env` in this folder. If there is no `.env`, copy `.env.example` to `.env` first.
3. Run:

   ```bash
   npm install
   npm run admin:set    # create your admin username and password
   npm start            # start both servers
   ```

Without `MONGODB_URI` both servers start, but enquiries and admin sign-in are refused.

| Command | What it does |
| --- | --- |
| `npm start` | Starts both servers |
| `npm run dev` | The same, and restarts a server when its code changes |
| `npm run start:api`, `npm run start:admin` | One server only, for hosting |
| `npm run admin:set` | Creates an admin, or resets its password (also unlocks it and signs out its sessions) |
| `npm run admin:list` | Lists admins and when they last signed in |
| `npm run admin:remove -- <username>` | Removes an admin |

Admin accounts are created only with these commands, never from a web page. Passwords need at least 12 characters and are stored in MongoDB as salted scrypt hashes.

## Settings (`.env`)

| Variable | Notes |
| --- | --- |
| `MONGODB_URI` | **Required.** Atlas connection string. It contains the database password |
| `MONGODB_DB` | Database name. The default is `axcenn` |
| `API_PORT`, `ADMIN_PORT` | The defaults are the host's `PORT`, or 3001 and 4001 |
| `NODE_ENV` | `development` on your computer, `production` on live hosts. Production makes cookies HTTPS-only and turns on HSTS |
| `TRUST_PROXY` | `1` behind a proxy or load balancer (Render, Railway, nginx), otherwise `0` |
| `SITE_ORIGINS` | Websites allowed to send enquiries, separated by commas. The default is the live domain, with and without `www`. Outside production, any localhost address is also allowed |
| `SESSION_HOURS`, `SESSION_IDLE_MINUTES` | Longest admin session (default 8 hours) and sign-out after inactivity (default 60 minutes) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Account used to email each new enquiry. `SMTP_SECURE=true` forces TLS (it is automatic on port 465) |
| `NOTIFY_EMAIL` | Where enquiries are emailed. The default is admin@axcennconsulting.com |

Every enquiry is stored first, then emailed with the enquirer as Reply-To. If email is off or fails, the enquiry is still kept and shown in the admin panel.

## Deploy

Use a long-running Node.js host such as Render, Railway, Fly.io or a VPS. Create one service for each server, with the folder that contains `backend/` and `admin/` as the root directory:

| Service | Build command | Start command | Example address |
| --- | --- | --- | --- |
| Enquiry API | `cd backend && npm install` | `cd backend && npm run start:api` | `api.axcennconsulting.com` |
| Admin panel | `cd admin && npm install --include=dev && npm run build && cd ../backend && npm install` | `cd backend && npm run start:admin` | `admin.axcennconsulting.com` |

- Set `MONGODB_URI`, `NODE_ENV=production` and `TRUST_PROXY=1` on both, and the `SMTP_*` variables on the enquiry API. Leave `API_PORT` and `ADMIN_PORT` unset if the host sets `PORT`.
- Serve both over HTTPS.
- In Atlas → **Network Access**, allow the host's outbound IP addresses.
- If the website runs on another address, such as a Vercel preview, add it to `SITE_ORIGINS`.

Before launch, submit a test enquiry and confirm that it arrives in the inbox and in the admin panel.

## Security notes

- **Sessions:** a random token in an HttpOnly, SameSite=Strict cookie. The database stores only its hash. To sign every admin out, delete the documents in `admin_sessions`.
- **Brute force:** 5 failed sign-ins per IP address per 15 minutes. After 8 wrong passwords an account locks for 15 minutes.
- **Cross-site requests:** admin changes must come from the panel's own address and carry its custom header.
- **Spam:** the enquiry form has a hidden honeypot field and a limit of 10 enquiries per IP address per hour.
- **Admin page:** strict Content-Security-Policy, no framing, not indexed by search engines.
