# Independently managed Scholar apps

The former root npm workspace has been archived. Active deployments no longer depend on a root package.json, root node_modules, root packages directory, workspace links, file: dependencies or another app's source code.

## Boundaries

| App | Owns | Runtime/build dependency on a sibling app |
| --- | --- | --- |
| SERVER | API, PostgreSQL schema, business rules, authorization, operator tooling | None; requires configured PostgreSQL |
| REACT | Institution UI, local advisory helpers and API type snapshots | None; communicates with SERVER over HTTP |
| ADMIN | Platform UI and local HTTP/session helpers | None; communicates with SERVER over HTTP |
| WEBSITE | Public website scaffold | None |
| PRINT-BRIDGE | Future local printing component scaffold | None |

Every app has its own package.json, package-lock.json, Node version declaration, scripts, dependencies and README. Frontends output dist inside their own folder. SERVER runs JavaScript directly and does not build either frontend. Root docs and editor settings are organizational files, not build dependencies.

SERVER/src/domain contains authoritative rules formerly stored in the root domain package. REACT keeps only its needed advisory finance/teaching helpers and local declaration snapshots under src/domain and src/contracts. These are regular app files, not workspace packages. Frontend previews cannot authorize or commit changes; SERVER validates every request. Future API changes must keep these local type snapshots compatible, with integration checks and explicit API-version policy as the system grows.

The shared visual components/styles were copied into ADMIN so it can evolve and build independently. Platform management code has been removed from REACT. SERVER keeps legacy protocol test fixtures inside its own test-support folder to preserve business-rule regression coverage; those fixtures are not root dependencies or part of either frontend.

## Session separation

- Institution routes use /web, scholar_web (or __Host-scholar_web in production), and the tenant browser-session audience.
- Platform routes use /admin, scholar_platform (or __Host-scholar_platform), and the platform audience.
- ADMIN has an independent sign-in page. Only an active explicit platform operator can create its browser session. Institution owners do not gain platform access.
- The server rejects cookies relabelled for the other audience and rejects requests from the wrong configured frontend origin. ADMIN GET requests also require the allowed Origin or a matching Referer for same-origin proxy requests.
- Tenant logout leaves the distinct platform session alive, and the apps use separate authentication notification channels. Identity password recovery can still revoke all identity sessions, as previously documented.
- The /web/platform route has been removed. Platform endpoints exist only on /admin/platform and /admin/platform/commands.

Migration 016-app-sessions.sql adds the audience field. Existing browser sessions default to tenant; platform operators must sign in through ADMIN after the split. Tenant authorization, institution suspension and platform-role checks remain authoritative on the central server.

## Local addresses and production routing

SERVER listens on 3000, REACT on 5173, ADMIN on 5174, and the website scaffold on 5175. REACT's development proxy forwards /web; ADMIN's forwards /admin. Both point to the same Node API, with SCHOLAR_API_TARGET available for isolated fixtures. WEB_ORIGIN and ADMIN_ORIGIN are independent server settings. Production web configuration requires distinct HTTPS values.

The user has deferred actual hosting/subdomain/DNS integration and will reuse an existing application's Cloudflare approach. No wildcard workaround, cloud deployment, domain registration or VPS modification is part of this work. Production hosts will need the corresponding API proxy/routing configuration; do not upload a frontend and assume relative API paths work without it.

## Preservation and operations

Before moving database files, a custom-format pg_dump archive and SHA-256 manifest were created in the now-relocated SERVER/data/backups/pre-independent-apps-20261114. PostgreSQL was stopped gracefully, data and local configuration were preserved, and PostgreSQL restarted from SERVER/data using SERVER's own installed binaries. SERVER applies the additive session migration on startup. No accounts or institutions were seeded.

The old apps, packages, scripts, manifests, lockfile and dependency tree are in LEGACY. The old dependencies contain historical workspace links and are not used by active apps. Do not run its server against the current local database. Historical phase docs may contain old paths; current app READMEs supersede those commands.

Backups contain all tenant data and authentication state. Protect the archive and keep it out of source control. Current backup, restore, setup and development database commands run from SERVER. The operational production release gates remain open.

## Verification

Builds were run from each app after the root dependency installation was archived. REACT and ADMIN check their local import/dependency boundaries and type-check with their own TypeScript installation. WEBSITE builds its explicit scaffold. PRINT-BRIDGE validates and builds its explicit scaffold. No functional printing or marketing feature is claimed.

SERVER's default database regression runs without either frontend build. Optional cross-app browser checks run from SERVER, launch independently installed frontend processes and verify only through HTTP/browser interactions. They require the sibling frontend folders as test fixtures, not as server deployment dependencies. Original Electron UI tests remain historical; their opt-in flags are not part of the active online acceptance gate.

The cross-app browser workflow covers platform sign-in, interrupted-response receipt replay, owner activation through REACT, tenant configuration, institution suspension and operator revocation. Additional API assertions cover swapped cookie audiences, wrong frontend origins, tenant-role denial and tenant logout preserving the platform session.

Completed validation: all five app build/check workflows passed using their own installations after the old root dependencies were archived. SERVER passed 15 unit checks and 122 PostgreSQL regression checks, with 11 optional checks skipped. Five obsolete Electron-only opt-in cases and their packaging scripts now live exclusively in LEGACY; the active API regression cases were retained. The separate-app platform browser workflow passed 10 checks with its separate recovery check skipped; the institution browser workflow passed all 5 checks. Recovery passed 23 checks across three fixtures with 3 browser checks skipped, comparing all 54 public tables and sequence values. Local API readiness and all three frontend development URLs returned HTTP 200. The preserved local database is at migration version 16.

## Next work

Web 09 implements versioned plans and time-based subscription access; Web 10 adds [licence keys and manual platform billing](WEB-10-BILLING-LICENCES.md), separate from institution school-fee accounting. Web 11 adds [monitoring and tenant detail views](WEB-11-MONITORING.md); Web 12 adds [mandatory operator MFA, recovery and encrypted local account delivery](WEB-12-SECURITY.md). Current schema is 019; the earlier validation paragraph describes the original app split. Web 13 adds [institution setup and readiness](WEB-13-SETUP.md). Web 14 adds the [student journey](WEB-14-STUDENT-JOURNEY.md) through admission, registration and initial billing. Web 15 adds [institution work queues](WEB-15-WORK-QUEUES.md). Web 16 adds [teaching operations and daily attendance](WEB-16-TEACHING-DAY.md). Next is the student portal and financial self-service. Module entitlements, usage caps and automated payment collection remain future scope. Actual external email delivery and production hardening remain required before release. WEBSITE and PRINT-BRIDGE need their own functional phases.

Web 17 implements the Student workspace portal with personal invoices, receipts and fee statements, linking to published learning. See [phase details](WEB-17-STUDENT-PORTAL.md). Web 18 reporting and reconciliation is implemented; Web 19 is now implemented; Web 20 is now implemented; next is Web 21: institution grading and completion policies.

Web 18 adds role-scoped enrollment, unpaid invoice and unallocated receipt reports, ledger reconciliation checks and page CSV exports. See [phase details](WEB-18-REPORTS.md).

Web 19 adds published semester evidence, immutable Registrar Progress/Hold decisions and Super Admin semester closure. See [phase details](WEB-19-PROGRESSION.md).

Web 20 adds student academic history, immutable numbered published-results transcripts, revocation and print/PDF layouts. See [phase details](WEB-20-ACADEMIC-RECORDS.md).
