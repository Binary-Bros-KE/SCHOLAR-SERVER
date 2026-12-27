# SERVER

Independent Node.js API and PostgreSQL application. Requires Node.js 24. All authoritative rules live in src/domain; runtime dependencies are declared in this folder's package.json. No parent installation or sibling source imports are required.

Run commands from this directory:

```powershell
npm.cmd ci
npm.cmd run dev:db
# In another terminal, from SERVER:
npm.cmd run dev
```

Configure .env using .env.example if using another database. Existing local data lives in data/local-postgres. WEB_ORIGIN identifies the institution frontend; ADMIN_ORIGIN identifies the separate control panel. The defaults are http://localhost:5173 and http://localhost:5174. Production web mode requires distinct HTTPS origins.

Institution API: /web/*. Control-panel API: /admin/*. Health: /health; database readiness: /ready. Different cookies and database session audiences separate the two apps. The frontends are hosted separately and call this API directly; CORS approves only WEB_ORIGIN, ADMIN_ORIGIN and school subdomains (no wildcard). VPS deployment: see [DEPLOY.md](DEPLOY.md). System overview: [docs/README.md](docs/README.md).

Privileged local commands:

- npm.cmd run setup:platform: enable/create a platform identity using interactive private password entry.
- npm.cmd run platform:revoke: revoke an operator; the final active operator is protected.
- npm.cmd run setup:owner: trusted legacy provisioning helper, not public signup.
- npm.cmd run db:backup -- data/backups/NEW-DIRECTORY: create a new custom archive and manifest.
- npm.cmd run db:restore-drill -- data/backups/DIRECTORY: validate on a separately configured local restore instance.

Verification: npm.cmd run check; npm.cmd test; npm.cmd run test:integration. Tests use disposable PostgreSQL. Compatibility tests keep their needed legacy fixtures inside test-support; this is not a dependency on the archived root workspace. Historical Electron smoke flags are not part of the active online verification; the original suite is preserved in LEGACY.

Optional cross-app browser tests: npm.cmd run test:ui:platform and npm.cmd run test:ui:institution. They require separately installed ADMIN/REACT sources in sibling folders and installed Edge; they are end-to-end test orchestration, not build/deployment dependencies. Browser fixtures are isolated from the configured database.

Only pg is needed at runtime. Embedded PostgreSQL and Playwright are development/test dependencies. A production install may use npm.cmd ci --omit=dev and npm.cmd start against its configured PostgreSQL instance. No client build is performed by SERVER.

Platform billing retains invoices and manual payment history. Migration 027 creates one immutable internal licence identifier per tenant, including existing tenants. Client redemption is removed (HTTP 410). Tenant data requests enforce licensing, active membership, suspension and subscription coverage; GET /web/access supports periodic browser checks. See [Internal tenant licensing](docs/INTERNAL-TENANT-LICENSING.md).

Platform monitoring: operator-only GET `/admin/monitoring/summary`, `/admin/monitoring/tenants` and `/admin/monitoring/tenant` provide exact billing totals, filtered institution metadata and bounded tenant-specific commercial/activity histories. No institution operational records or authentication secrets are returned. Run `npm.cmd run test:monitoring`; see [Web 11](docs/WEB-11-MONITORING.md). This read-only phase needs no migration beyond 018.

Account security: platform dashboard reads and commands require an active operator and password-authenticated platform session; MFA is not a prerequisite. `test:security` and `test:ui:security` verify enrollment, one-use recovery codes and password recovery. Local activation/recovery messages are captured encrypted, never emailed externally: `mail:inbox` lists metadata; `mail:read -- MESSAGE_UUID` reveals one message privately; `mail:purge` removes expired captures. Trusted lost-device recovery uses interactive `platform:reset-mfa`. Preserve `ACCOUNT_SECURITY_KEY_FILE` separately from database backups; local default is ignored `data/account-security.key`. Production requires the existing original key. See [Web 12](docs/WEB-12-SECURITY.md).

Institution setup: GET /web/setup/readiness returns tenant-scoped, Super-Admin-authorized readiness from saved academic, employee and policy records. See [Web 13](docs/WEB-13-SETUP.md) for limits, workflow and acceptance checks. No migration beyond 019 is required.

Student journey: GET /web/journey provides paginated, tenant-scoped application/student progress with separate admission/registration and finance capabilities. npm.cmd run test:ui:journey exercises the three related Edge workflows. See [Web 14](docs/WEB-14-STUDENT-JOURNEY.md) for parameters, limits and exact billing totals.

Work queues: GET /web/work-queues applies current tenant/role authorization and server-side eligibility, search, status filters and cursor pagination. Counts and balances remain exact strings; overdue uses Africa/Nairobi. npm.cmd run test:ui:queues uses the journey acceptance harness with queue checks. See [Web 15](docs/WEB-15-WORK-QUEUES.md).

Teaching day: GET /web/teaching/operations returns scoped, paginated daily attendance and assessment summaries; teaching detail accepts a day parameter for enrollment-aware marking. npm.cmd run test:ui:teaching runs the teaching Edge acceptance fixture. See [Web 16](docs/WEB-16-TEACHING-DAY.md).

Web 17 adds GET /web/student-portal for the verified Student workspace. It derives student scope from the current assignment and projects read-only invoice, receipt and statement fields. See docs/WEB-17-STUDENT-PORTAL.md.

Web 18: GET /web/reports supports role-scoped enrollment, debt and credit reports. Run npm run test:reports or npm run test:ui:reports. See docs/WEB-18-REPORTS.md.

Web 19 adds migration 020, /web/progression review/decision routes and guarded semester closure. Use npm run test:progression or npm run test:ui:teaching. See docs/WEB-19-PROGRESSION.md.

Web 20 adds migration 021 and /web/academic-records directory, self-service, transcript snapshot and command routes. Run npm run test:academic-records or npm run test:ui:academic-records. See docs/WEB-20-ACADEMIC-RECORDS.md.

Web 21 adds Grading policies under Academic review: drafts, immutable publication, optional grade points, completion configuration and a saved-policy calculator. Migration 022; no student records or transcripts are regraded. See docs/WEB-21-GRADING-POLICIES.md.

Web 22 adds Completion review under Academic review, curriculum policy assignment and versioned Registrar Approve/Hold decisions. SERVER migration 023 applies on startup; npm run test:completion and npm run test:ui:completion verify the workflow. No program statuses or transcript snapshots are changed. See docs/WEB-22-COMPLETION-REVIEW.md.

Tenant management now uses Tenants ? New tenant, with immediate owner access, an editable suggested slug, a free-trial option and tenant-scoped local subdomains. Owner activation is no longer part of the UI. See docs/TENANT-MANAGEMENT.md.

Local test client: npm run dev:tenant creates/reuses a development tenant, Super Admin login, permanent internal licence and direct development coverage. Credentials and stable IDs live in ignored .env.development-tenant.local. Existing records and passwords are preserved. See [Local tenant](docs/LOCAL-DEVELOPMENT-TENANT.md).

Institution appearance: migration 025, school-scoped API and atomic audit receipts. See [Appearance](docs/INSTITUTION-APPEARANCE.md); verify with npm run test:appearance or npm run test:ui:appearance.
