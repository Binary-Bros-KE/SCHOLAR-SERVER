# Web 01 — Online application essentials

Scholar's active direction is a responsive React + TypeScript web application, a Node.js API and PostgreSQL. This supersedes the Electron/offline-first delivery direction. The user explicitly selected API-confirmed online actions without caching or offline operation.

## Delivered

- React/Vite workspace in `apps/web`, with shared components, typed API access, responsive styling and manifest metadata for supported browser installation.
- Full-page sign-in outside the sidebar. Existing accounts authenticate against PostgreSQL; no demonstration login or fabricated institution data is used.
- Authorized institution/workspace selection. Admin, Tutor and Student labels come from actual membership/assignments. Existing legacy owners have an Admin entry; legacy staff/viewer accounts are not silently reclassified as tutors or students.
- Responsive navigation, overview, permitted student/class read projections and account information. Counts and rows come from fresh API requests. Student profiles expose only their own permitted records; tutor rosters retain existing class-assignment scopes.
- Loading, empty, failed-request, expired-session and connection-loss states. Lost connections clear displayed workspace records. Reconnection triggers another API read. In-flight requests from a previous workspace cannot populate the current screen.
- Cross-tab sign-in/sign-out coordination through an ephemeral BroadcastChannel. This stores no credentials or application records.

This is the web foundation, not migration of all fourteen previous phases. Employee/access administration, tertiary academic setup, admissions editing, student registration and teaching workflows are not yet exposed in the React client. Only implemented read screens appear in its navigation. Existing legacy classes and class scopes remain the read bridge until offering-based teaching/registration migrates.

## Online boundary

The client uses no service worker, Cache Storage, IndexedDB, localStorage, sessionStorage, SQLite, offline PIN, signed offline grant, mutation outbox or 20-second sync engine. Installation metadata does not enable offline operation. Normal React component state lasts only for the page's lifetime; it is not an offline data store.

Requests use `cache: no-store`; API responses use `Cache-Control: no-store`. Local frontend serving uses no-store headers too. Browser installation availability varies. There is no promise that a closed app can load without internet. Opening the app and authorizing actions require the server and database.

## Sessions and authorization

Browser sign-in creates an eight-hour server session. Its random token is held only in an HttpOnly, SameSite=Strict session cookie. Production adds Secure and the `__Host-` cookie prefix. JavaScript receives a CSRF token, not the authentication token. JSON POSTs require the configured Origin; authenticated mutations also require the session-bound CSRF header. Cross-site fetch metadata and mismatched origins are rejected. There are no broad CORS allowances.

Sign-in rotates the browser session; sign-out revokes it in PostgreSQL. Existing membership, institution-session revocation and workspace assignments are checked on workspace reads. Additive migration `009-browser-sessions.sql` records browser-session ownership and CSRF material against the existing sessions table. It neither rewrites school records nor migrates pending desktop work.

`GET /web/session` returns current identity and permitted choices. `POST /web/auth/login` and `/web/auth/logout` manage browser entry/exit. `GET /web/workspace` accepts an explicit institution and workspace and returns a bounded, purpose-specific projection after server authorization. Selection is not proof of access. Browser requests never create sync devices or persisted replication snapshots.

In the online startup mode, legacy `/v1` bearer/offline endpoints are unavailable. The desktop-compatible startup mode remains in source for regression and migration only. Production web mode requires PostgreSQL and an explicit HTTPS `WEB_ORIGIN`, without an offline signing key.

The session design follows [OWASP session management guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and its [CSRF prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html). HTTPS termination, static asset security headers, operational session cleanup and production acceptance remain release work; nothing was deployed.

## Run locally

Use Node.js 24 and install dependencies from the repository root with `npm.cmd install`.

Configure PostgreSQL in `apps/server/.env` using the example. Keep `WEB_ORIGIN=http://127.0.0.1:5173` for the default local frontend. Use the same hostname consistently: localhost and 127.0.0.1 are different origins. Startup applies all additive migrations. Existing provisioned accounts remain usable. For a new database, use the operator provisioning procedure in [Phase 3](PHASE-3.md); there is no public owner signup or default password.

Run in separate terminals:

```powershell
npm.cmd run dev:api
```

```powershell
npm.cmd run dev:web
```

Open `http://127.0.0.1:5173`. The Node API listens on port 3000 by default; Vite proxies `/web` to it. Stop a previously started development API yourself or choose an unused API port and matching `SCHOLAR_API_TARGET` before starting another instance. The work here did not stop existing user-owned services.

`npm.cmd run build:web` type-checks and compiles the frontend into `dist/web`. It is not an Electron installer or a deployment. `vite preview` is a local build preview, not a production host; configure `WEB_ORIGIN` to its exact origin when using that port. Final hosting should serve the frontend and `/web` API under one HTTPS origin.

## Checks and limits

Run `npm.cmd run check`, `npm.cmd test`, `npm.cmd run test:server` and `npm.cmd run test:web`. The latter uses an isolated PostgreSQL fixture and headless installed Microsoft Edge on this Windows environment. It starts and stops its own frontend/API and creates disposable test accounts, never accounts in the institution's configured database.

Tests check cookie attributes, Origin/CSRF protections, bearer/browser separation, session rotation/logout/expiry, tenant isolation, fresh scope changes, and absence of offline signer/device/snapshot dependencies. Browser checks cover real sign-in, reload, desktop/mobile layout, all three workspace types, multi-workspace switching, cross-tab sign-out, no browser credential/data storage, no service worker and offline rejection. Screenshots are saved under `dist/ui-review/web-01-*.png`.

Local verification passed: the React production build and syntax/TypeScript checks; all 46 unit tests; 78 PostgreSQL integration tests with six opt-in UI scenarios skipped; and all five dedicated web tests, including real Edge browser checks. Fixtures were shut down after verification. No production deployment or Electron packaging was performed.

The initial read endpoint returns at most 100 students and 100 classes and labels a truncated student directory. It currently reuses the existing server-side scoped projection; indexed query-level pagination/search is the next step before large datasets. Existing foundation class scopes are not yet offering assignments. Sessions have a fixed eight-hour lifetime; idle expiry and an operator-facing session cleanup policy remain later hardening work. No editing forms, email delivery or browser recovery/activation journey is implied by these read screens.

## Next

Continue with [Web 02 — Online administration](WEB-ROADMAP.md): browser account activation/recovery and API-backed employee/access administration first, then migrate academic configuration and admissions. Preserve confirmed institution rules, server-side validation, audit transactions, expected versions and idempotent command receipts; remove desktop-only device/offline requirements from each migrated browser command path.
