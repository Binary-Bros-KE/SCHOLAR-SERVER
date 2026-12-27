# Tenant isolation controls

Institutions share one PostgreSQL database. Isolation is layered so that no single mistake exposes one institution's data to another.

| Layer | Control | Verified by |
| --- | --- | --- |
| Request | Every institution route carries a `schoolId`; `withSchool` re-checks the session, active membership in that exact school, tenant status and subscription on every request. A tenant subdomain additionally rejects a `schoolId` for another tenant. | Existing web and API integration suites |
| Query | Every SQL statement on an institution table in institution-facing modules filters by `school_id`. Reviewed exceptions are listed with reasons. | `test/tenant-sql-scope.test.js` (runs in `npm test`) |
| Database | Migration `026-tenant-row-security.sql` enables row-level security on every table with a `school_id` (plus `schools`). `withSchool` sets `app.school_id` and runs the rest of the transaction as the `scholar_tenant` role, so a forgotten predicate returns nothing from other institutions and cross-tenant writes fail. Without `app.school_id` the role sees no rows. | `integration/tenant-isolation.test.js` |
| Relationships | Composite `(school_id, id)` keys and foreign keys prevent linking records across institutions. | Schema |
| Platform | Operators can reach institution metadata, billing and lifecycle, never institution records. By policy, operators sign in with email and password only (no authenticator), so operator passwords must be strong and unique. | `integration/account-security.test.js` |
| Identity | Users are global. Recovery requested by an institution administrator or owner is queued only to the account's own email; the requester never sees the token. Recovery is refused for identities with memberships in any other institution, including suspended ones. | `integration/web-admin.test.js`, `integration/workspaces.test.js` |
| Edge | Tenant subdomains are selected from `X-Scholar-Tenant-Host`, trusted only with `TRUST_PROXY=true` (or the local development loopback proxy). The reverse proxy must overwrite it; see `SERVER/infra/nginx-tenant.conf.example`. | `test/tenant-origin.test.js` |

## Rules for new code

- Institution data is read and written inside `withSchool`. Code outside it (sign-in, platform operators, migrations) runs as the owning role and is not protected by row-level security.
- New tables that hold institution data carry `school_id`, a composite primary key and composite foreign keys. Enable row-level security with the same `tenant_isolation` policy in the migration that creates the table. The isolation test fails while any `school_id` table lacks it.
- `memberships` and `account_outbox` are deliberately outside row-level security: shared-identity checks must count every membership, and platform messages may have no institution.
- Do not add exceptions to the SQL scope check without a security review; stale exceptions fail the check.
