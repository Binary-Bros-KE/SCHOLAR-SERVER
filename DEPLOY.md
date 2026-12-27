# Deploying the School Desk API (VPS)

This repository is the whole API. It needs nothing from the frontend repositories:
REACT and ADMIN are deployed separately to Cloudflare and call this API over HTTPS.

## Domains

| Address | Served by |
| --- | --- |
| `https://api.tanzhotelms.com` | this API (VPS, nginx → PM2). DNS-only record (grey cloud). |
| `https://app.tanzhotelms.com` and each school address (`arobisca.`, `zoezi.`, `goldchild.`) | REACT on Cloudflare |
| `https://admin.tanzhotelms.com` | ADMIN on Cloudflare |

All addresses must be under one domain. The browser then treats the API and the apps as one
site, so the sign-in cookie (`SameSite=Strict`) is sent with API calls.

The domain is shared with the hotel system, whose own sites are proxied subdomains (`cafe`, `club7`,
`dashboard`), so there is no catch-all route: each school address is listed in
`REACT/wrangler.jsonc`, and a new school needs its slug added there before its address works.
`TENANT_RESERVED_SLUGS` stops a school from taking names other services use (`server`, `hcc`,
`barista-staging`).

To move to another domain: change `tanzhotelms.com` in `.env` and the nginx file here, in
`wrangler.jsonc` and the `VITE_API_URL` build variable of REACT and ADMIN, then create the DNS
records on the new domain (see REACT/DEPLOY.md). No data moves.

## How it runs on the VPS

| Part | Where |
| --- | --- |
| Code | `~/apps/school-desk-server` (clone of this repository) |
| Node | `~/opt/node-24` (the VPS default node is older; only this app uses Node 24) |
| Process | PM2 `school-desk-api`, port 3150, started with `SCHOLAR_NODE=~/opt/node-24/bin/node` |
| Database | its own PostgreSQL 16 cluster `scholar` on port 5433, database and owner `scholar` |
| Secrets | `~/secrets/scholar-database-url`, `scholar-db-password`, `scholar-account-security.key` (all mode 600) |
| Web | nginx site `/etc/nginx/sites-available/scholar-api`, TLS by certbot |
| Backups | nightly at 02:00 in `~/company-backups/bin/backup.sh` (`school-desk.dump`), uploaded to Cloudinary |

The separate cluster means a problem in the shared `main` cluster (5432), such as running out of
connections, does not take School Desk down with it.

## First install

```bash
# 1. Node 24 for this app only
V=v24.21.0; F=node-$V-linux-x64.tar.xz
mkdir -p ~/opt/dl && cd ~/opt/dl
curl -fsSLO https://nodejs.org/dist/$V/$F && curl -fsSLO https://nodejs.org/dist/$V/SHASUMS256.txt
grep " $F\$" SHASUMS256.txt | sha256sum -c - && tar -xJf $F -C ~/opt && ln -sfn ~/opt/node-$V-linux-x64 ~/opt/node-24

# 2. Its own database cluster (listens on localhost only)
sudo pg_createcluster 16 scholar --port 5433
sudo systemctl enable --now postgresql@16-scholar
mkdir -p ~/secrets && chmod 700 ~/secrets && umask 077
head -c 24 /dev/urandom | base64 | tr -d "/+=" > ~/secrets/scholar-db-password
sudo -u postgres psql -p 5433 -c "CREATE ROLE scholar LOGIN PASSWORD '$(cat ~/secrets/scholar-db-password)';"
# The app switches to scholar_tenant for row-level security; create it here so the app login
# needs no CREATEROLE right.
sudo -u postgres psql -p 5433 -c "CREATE ROLE scholar_tenant NOLOGIN;"
sudo -u postgres psql -p 5433 -c "GRANT scholar_tenant TO scholar WITH ADMIN OPTION;"
sudo -u postgres psql -p 5433 -c "CREATE DATABASE scholar OWNER scholar;"
printf "postgresql://scholar:%s@127.0.0.1:5433/scholar" "$(cat ~/secrets/scholar-db-password)" > ~/secrets/scholar-database-url

# 3. Account security key (32 random bytes, never regenerated; keep a copy somewhere safe)
head -c 32 /dev/urandom > ~/secrets/scholar-account-security.key
umask 022

# 4. Code
git clone https://github.com/tanztechhub/SCHOOL-DESK-SERVER.git ~/apps/school-desk-server
cd ~/apps/school-desk-server
PATH=~/opt/node-24/bin:$PATH npm ci --omit=dev
```

Create `.env` in the repository folder (mode 600):

```ini
NODE_ENV=production
HOST=127.0.0.1
PORT=3150
DATABASE_URL_FILE=/home/evans/secrets/scholar-database-url
ACCOUNT_SECURITY_KEY_FILE=/home/evans/secrets/scholar-account-security.key
WEB_ORIGIN=https://app.tanzhotelms.com
ADMIN_ORIGIN=https://admin.tanzhotelms.com
TENANT_BASE_DOMAIN=tanzhotelms.com
TENANT_RESERVED_SLUGS=server,hcc,barista-staging,www,mail
TRUST_PROXY=true
```

Push notifications (phones and computers, even when the app is closed) need a key pair. Generate it
once with `npm run push:keys` and add the three printed lines to `.env`:

```ini
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:support@schooldesk.app
```

Keep these keys for good: new keys make every device sign up for notifications again. Without
them, notifications still appear under the bell; only phone and desktop pushes are off.

Student documents stay in the database until a file bucket is configured. To use Cloudflare R2
or Backblaze B2, add the `SCHOLAR_FILES_*` settings (see `src/file-store.js`) and run
`npm run files:move` once to move existing files.

```bash
# 5. Start (migrations run automatically on start)
SCHOLAR_NODE=~/opt/node-24/bin/node pm2 start ecosystem.config.cjs && pm2 save
curl -s http://127.0.0.1:3150/ready        # {"status":"ready"}

# 6. nginx + TLS (the api DNS record must exist first)
sudo cp deploy/nginx-scholar-api.conf /etc/nginx/sites-available/scholar-api
sudo ln -s /etc/nginx/sites-available/scholar-api /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d api.tanzhotelms.com

# 7. First platform operator (asks for the email, name and password)
PATH=~/opt/node-24/bin:$PATH npm run setup:platform

# 8. The first client schools (arobisca, zoezi, goldchild; asks for each owner and password)
PATH=~/opt/node-24/bin:$PATH npm run setup:schools
```

## Updating

Pushing to `main` deploys by itself within about a minute. Cron runs `deploy/auto-deploy.sh`
every minute; when `origin/main` has moved it:

1. tests the new commit in a separate checkout (`npm test` and `npm run check`), leaving the
   running copy alone if anything fails;
2. pulls, installs packages and reloads PM2 (migrations run as the API starts);
3. checks `/ready`, and puts the previous commit back if the API does not come up.

A commit that fails is skipped until a newer one is pushed. Follow it with
`tail -f ~/logs/school-desk-deploy.log`. The cron line:

```
* * * * * /home/evans/apps/school-desk-server/deploy/auto-deploy.sh
```

To update by hand instead:

```bash
cd ~/apps/school-desk-server && git pull --ff-only \
  && PATH=~/opt/node-24/bin:$PATH npm ci --omit=dev && pm2 reload school-desk-api
```

## Notes

- `WEB_ORIGIN` and `ADMIN_ORIGIN` must be the exact HTTPS addresses of the deployed apps.
  Only those, plus `https://<school>.<TENANT_BASE_DOMAIN>`, may call the API (CORS).
- The account security key is not in the nightly backup on purpose (a backup should not carry
  its own key). Keep a copy apart from the backups: without it, encrypted account data in a
  restored database can't be read.
- Restore a backup into a fresh cluster with
  `pg_restore --clean --if-exists --no-owner -d "$(cat ~/secrets/scholar-database-url)" school-desk.dump`.
- The browser tests in `integration/` drive a separate REACT or ADMIN checkout. Set
  `SCHOLAR_REACT_DIR` / `SCHOLAR_ADMIN_DIR` to run them; they are not needed to deploy.
