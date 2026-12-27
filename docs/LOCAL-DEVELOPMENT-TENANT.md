# Local development tenant

Run from SERVER:

```powershell
npm run dev:db
# In another terminal, while the local database is running:
npm run dev:tenant
```

The first setup creates Scholar Development College at http://scholar-dev.localhost:5173, a Super Admin owner (owner@scholar.local), a zero-value development plan, direct 90-day subscription coverage and an automatically generated permanent internal licence. No invoice, redemption, platform-operator privileges, invented student/course records or real payment is needed.

Stable IDs and a generated owner password are saved in ignored SERVER/.env.development-tenant.local before database creation. Open that private local file to read the password; never commit or deploy it. Passwords are hashed in the DB. The permanent licence key stays in PostgreSQL and ADMIN, never in REACT or browser storage.

The environment file includes SCHOLAR_DEV_TENANT_ID, SCHOLAR_DEV_TENANT_SLUG, SCHOLAR_DEV_OWNER_EMAIL, SCHOLAR_DEV_OWNER_PASSWORD, plan and coverage settings. Preserve it alongside the local database. Legacy licence/redemption variables in older files are ignored.

Re-running npm run dev:tenant reuses the same account, tenant, key and coverage. It preserves manually entered data, existing passwords and historical billing records. It does not restore revoked access or silently extend existing coverage. Setup is transactional; config/DB mismatches are rejected.

Coverage lasts 90 days from initial setup. Renew expired coverage through ADMIN Subscriptions. A blocked tenant stays blocked. Production mode and non-loopback databases are refused. This explicit development command is never run by server startup or deployment.

Start the API with `npm run dev` in SERVER and the institution UI with `npm run dev` in REACT, then use the tenant URL above. ADMIN can still view/manage this tenant normally. No special frontend tenant-ID configuration is required.

Verification: npm run test:dev-tenant checks repeat runs, ownership, stable records, direct coverage, real HTTP login, preserved edits and production/remote-DB rejection.
