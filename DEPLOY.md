# Deploying the School Desk API (VPS)

This repository is the whole API. It needs nothing from the frontend repositories:
REACT and ADMIN are deployed separately to Cloudflare and call this API over HTTPS.

## Domains

| Address | Served by |
| --- | --- |
| `https://api.scholarmanagement.app` | this API (VPS, nginx → PM2). DNS-only record (grey cloud). |
| `https://app.scholarmanagement.app` and `https://<school>.scholarmanagement.app` | REACT on Cloudflare |
| `https://admin.scholarmanagement.app` | ADMIN on Cloudflare |

All addresses must be under one domain. The browser then treats the API and the apps as one
site, so the sign-in cookie (`SameSite=Strict`) is sent with API calls.
Replace `scholarmanagement.app` everywhere if you use another domain.

## First install

```bash
# 1. Database (on the VPS PostgreSQL)
sudo -u postgres psql -c "CREATE ROLE scholar LOGIN PASSWORD 'choose-a-strong-password';"
sudo -u postgres psql -c "CREATE DATABASE scholar OWNER scholar;"

# 2. Code
git clone https://github.com/tanztechhub/SCHOOL-DESK-SERVER.git ~/apps/school-desk-server
cd ~/apps/school-desk-server
npm ci --omit=dev

# 3. Account security key (32 random bytes, kept outside the repo, never regenerated)
mkdir -p ~/secrets && head -c 32 /dev/urandom > ~/secrets/scholar-account-security.key
chmod 600 ~/secrets/scholar-account-security.key
```

Create `.env` in the repository folder:

```ini
NODE_ENV=production
HOST=127.0.0.1
PORT=3100
DATABASE_URL=postgresql://scholar:choose-a-strong-password@127.0.0.1:5432/scholar
ACCOUNT_SECURITY_KEY_FILE=/home/evans/secrets/scholar-account-security.key
WEB_ORIGIN=https://app.scholarmanagement.app
ADMIN_ORIGIN=https://admin.scholarmanagement.app
TENANT_BASE_DOMAIN=scholarmanagement.app
TRUST_PROXY=true
```

Pick a `PORT` that no other app on the VPS uses, and use the same port in the nginx file.

```bash
# 4. Start (migrations run automatically on start)
pm2 start ecosystem.config.cjs && pm2 save
curl -s http://127.0.0.1:3100/ready        # {"status":"ready"}

# 5. nginx + TLS
sudo cp deploy/nginx-scholar-api.conf /etc/nginx/sites-available/scholar-api
sudo ln -s /etc/nginx/sites-available/scholar-api /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d api.scholarmanagement.app

# 6. First platform operator and institution
npm run setup:platform
```

## Updating

```bash
cd ~/apps/school-desk-server && git pull && npm ci --omit=dev && pm2 reload school-desk-api
```

## Notes

- `WEB_ORIGIN` and `ADMIN_ORIGIN` must be the exact HTTPS addresses of the deployed apps.
  Only those, plus `https://<school>.<TENANT_BASE_DOMAIN>`, may call the API (CORS).
- Back up the account security key with the database. Without it, encrypted account data
  can't be read.
- The browser tests in `integration/` drive a separate REACT or ADMIN checkout. Set
  `SCHOLAR_REACT_DIR` / `SCHOLAR_ADMIN_DIR` to run them; they are not needed to deploy.
