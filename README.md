# AXCENN backend

One Node.js server (Express, MongoDB) for both the website and the admin panel.

- **Live:** https://axcenn-backend.onrender.com
- **On this computer:** http://localhost:3001

| Address | Used by | Job |
| --- | --- | --- |
| `POST /api/enquiries` | website | Checks an enquiry, stores it and emails it. Public, rate limited |
| `/auth/...` and all other `/api/...` | admin panel | Sign-in and enquiry management. Needs a signed-in session |

```
server.js         starts the server; website enquiries
admin-server.js   admin sign-in and enquiry management
accounts.js       command-line tool for admin accounts
lib/              db, auth, enquiries (validation), rate-limit, mailer, env
.env              settings and secrets (never commit it)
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
   npm start            # start the server
   ```

Without `MONGODB_URI` the server starts, but enquiries and admin sign-in are refused.

| Command | What it does |
| --- | --- |
| `npm start` | Starts the server |
| `npm run dev` | The same, and restarts it when its code changes |
| `npm run admin:set` | Creates an admin, or resets its password (also unlocks it and signs out its sessions) |
| `npm run admin:list` | Lists admins and when they last signed in |
| `npm run admin:remove -- <username>` | Removes an admin |

Admin accounts are created only with these commands, never from a web page. Passwords need at least 12 characters and are stored in MongoDB as salted scrypt hashes.

## Settings (`.env`)

| Variable | Notes |
| --- | --- |
| `MONGODB_URI` | **Required.** Atlas connection string. It contains the database password |
| `MONGODB_DB` | Database name. The default is `axcenn` |
| `PORT` | The default is 3001. Leave it out on hosts that set it themselves |
| `NODE_ENV` | `development` on your computer, `production` on live hosts. Production makes cookies HTTPS-only and turns on HSTS |
| `TRUST_PROXY` | `1` behind a proxy or load balancer (Render, Railway, nginx), otherwise `0` |
| `SITE_ORIGINS` | Websites allowed to send enquiries, separated by commas. The default is the live domain, with and without `www`. Outside production, any localhost address is also allowed |
| `ADMIN_ORIGINS` | Addresses where the admin panel is hosted, separated by commas. The default is https://admin.axcennconsulting.com. Not needed for the panel on your own computer |
| `SESSION_HOURS`, `SESSION_IDLE_MINUTES` | Longest admin session (default 8 hours) and sign-out after inactivity (default 60 minutes) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Account used to email each new enquiry. `SMTP_SECURE=true` forces TLS (it is automatic on port 465) |
| `NOTIFY_EMAIL` | Where enquiries are emailed. The default is admin@axcennconsulting.com |

Every enquiry is stored first, then emailed with the enquirer as Reply-To. If email is off or fails, the enquiry is still kept and shown in the admin panel.

## Deploy on Render

| Setting | Value |
| --- | --- |
| Root Directory | `backend` |
| Build Command | `npm install` |
| Start Command | `npm start` |

Environment variables: `MONGODB_URI`, `TRUST_PROXY=1`, and the `SMTP_*` variables for enquiry emails. Do not set `PORT`: Render sets it. In Atlas → **Network Access**, allow the service's outbound IP addresses.

Before launch:

- Set `NODE_ENV=production`. Localhost websites can then no longer send enquiries, unless you add `http://localhost:3000` to `SITE_ORIGINS`.
- Add the address of the hosted website to `SITE_ORIGINS`, and the address of the hosted admin panel to `ADMIN_ORIGINS`.
- Render's free services sleep after 15 minutes without traffic and take about a minute to wake. A paid instance avoids that wait for visitors.
- Submit a test enquiry and confirm that it arrives in the inbox and in the admin panel.

**Create an admin for the live database:** put the same `MONGODB_URI` (and `MONGODB_DB`, if you set it) that Render uses into `.env` on your computer, then run `npm run admin:set`.

## Security notes

- **Sessions:** a random token in an HttpOnly, SameSite=Strict cookie. The database stores only its hash. To sign every admin out, delete the documents in `admin_sessions`.
- **Brute force:** 5 failed sign-ins per IP address per 15 minutes. After 8 wrong passwords an account locks for 15 minutes.
- **Cross-site requests:** admin changes must come from this server's address or one in `ADMIN_ORIGINS`, and carry the panel's custom header. Only websites in `SITE_ORIGINS` can send enquiries from a browser.
- **Spam:** the enquiry form has a hidden honeypot field and a limit of 10 enquiries per IP address per hour.
- **Visitor addresses:** on Render, limits use the address reported by Cloudflare, which visitors cannot fake.
