# Web 02 - Online administration

Scholar now provides tenant-isolated browser employee/access administration, account activation/recovery and paginated online reads. See [the tenant architecture](TENANCY.md) for the distinction between shared identity, institution membership, institution Super Admin and future platform administration.

## Delivered workflow

1. Sign in as an institution owner or scoped Admin Super Admin and open Employees.
2. Configure employee departments, create/edit employees and activate employment after supplying department, job title and start date. Record reasons and effective dates.
3. Invite an active employee into Admin or Tutor, or link an existing member of the same institution. Select existing class/student scopes through server-side search and pagination. An empty scope does not grant all records.
4. Copy the returned activation token through your own private handoff channel. The recipient opens Activate account on the sign-in screen. Tokens expire after 24 hours and are single-use. Email delivery is not implemented. Invitation receipts deliberately do not retain the secret; reissue if its first response is lost.
5. Manage workspace roles, remove employee workspaces, suspend/restore institution membership, revoke invitations, and revoke institution sessions. Employment suspension/end retains history and removes employee workspace access. Restoring employment does not silently restore previous roles.
6. Inspect employment history and current access. Owner/self/last-Super-Admin safeguards remain enforced by the existing business services and constraints.
7. Issue a private recovery token where authorized. The recipient opens Reset password. Tokens expire after 30 minutes; successful redemption revokes the global account's sessions/devices. Shared identities spanning institutions have additional recovery restrictions described in TENANCY.md.

The web API uses a server-only context marker and verifies browser sessions and current tenant permissions inside the existing school transaction. It does not mint desktop device credentials. Existing transactional commands preserve version checks, idempotent receipts and audit rollback. A request with an uncertain network outcome has a same-request retry while the page remains open; no request is persisted in browser storage or replayed offline.

Student and class directories now use tenant-scoped query-level search and cursor pagination (25 records per page). Employee directory pagination retains the existing 100-record page size. The dashboard's bounded overview projection remains separate; a large-institution indexed overview/aggregate optimization is still future performance work. Department/account lookup bounds and existing legacy class-based scopes remain constraints to review as those workflows grow.

Browser session revocation uses school session IDs. Legacy desktop device revocation affects those devices only. Password recovery is a global identity event; institution membership suspension and institution-session revocation stay tenant-specific. There is no automatic device-to-browser credential migration or shared offline store.

## Fixing the local database setup

The screenshot's database error was caused by the missing `apps/server/.env`. A persistent loopback-only PostgreSQL helper is now available:

```powershell
npm.cmd run dev:db
```

It stores local development data and a generated database credential in ignored `apps/server/data/local-postgres`, writes the API `.env` only when missing, and preserves an existing configuration. Keep that command running when using it normally. This database is for local development; it is not a VPS deployment or a production database installer.

During this phase the helper was started in a hidden background process, the API was confirmed ready, and the local database was checked to contain **zero institutions and zero accounts**. No tenant or owner identity was created automatically.

When you are ready to create a tenant explicitly:

```powershell
npm.cmd run setup:owner
```

Enter the institution name, owner email/name and password at the terminal. The password is hidden and is not a command-line argument. There is no default password. Repeat for another tenant when appropriate; tenant setup is data entry, not a code change. If the API was already running before configuration existed, restart `npm.cmd run dev:api` so it reads the environment file. The web startup entry now loads its environment file itself as well.

Continue running `npm.cmd run dev:api` and `npm.cmd run dev:web` in their terminals. Browser URL remains `http://127.0.0.1:5173`. The local helper creates no employee/student examples; test fixtures live in separate disposable databases.

## Verification and limitations

Run `npm.cmd run check`, `npm.cmd test`, `npm.cmd run test:web`, `npm.cmd run test:web-admin`, `npm.cmd run test:server` and `npm.cmd run build:web`.

Tests exercise two institutions, forged tenant/record/reference IDs, same-operation retries, current-role denial, public activation, existing shared-password verification, institution-only suspension, shared-identity reset restrictions, single-use recovery/session revocation and cursor pagination. Headless Edge creates/activates an employee, issues and redeems an invitation, and checks responsive entry forms. Screenshots are saved under `dist/ui-review/web-02-*.png`; secrets are dismissed before capturing employee evidence.

Local results: React build and syntax/TypeScript checks passed; all 46 unit tests passed; PostgreSQL regressions passed 84 tests with seven opt-in UI scenarios skipped; dedicated web and web-administration suites passed all five and seven tests, including real Edge workflows. Browser tests also confirm that revocation clears private employee data and that one account can switch between two institutions. Local `/ready` returned 200 and the persistent database contained zero seeded institutions/accounts.

Institution signup remains operator-driven. Public SaaS tenant onboarding, platform-owner UI, subscriptions, email delivery, PostgreSQL RLS and offering-based Tutor scopes are not claimed here. Editing and access changes require API confirmation; failed requests are not reported as saved. No offline architecture, installer or hosting change was added.

## Next: Web 03

Migrate tertiary academic configuration and admissions authoring into the browser. Preserve published-curriculum rules, intake/checklist versioning, explicit legacy mapping, duplicate review, admission numbering and transactional conversion. Replace the former local admission drafts with online API-backed drafts. Institution tenant boundaries must be checked on every command, lookup and report.
