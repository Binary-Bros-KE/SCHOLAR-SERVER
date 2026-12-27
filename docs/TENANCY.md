# Scholar tenant architecture

An institution is a tenant. No institution name, owner email or tenant ID is hardcoded. Production institution records are created explicitly, not from test fixtures or startup seeds.

Web 12 additionally requires verified operator MFA for platform catalogs, commands and monitoring. Password-only platform sessions can enroll/verify MFA but cannot manage tenants. Password recovery retains the authenticator, and trusted device-loss recovery revokes platform sessions before requiring enrollment again. Local activation/recovery messages are encrypted and accessible only through SERVER's trusted CLI inbox; no institution role can browse it. See [account security and key recovery](WEB-12-SECURITY.md).

```mermaid
flowchart LR
  U[Shared user identity] --> A[Membership in Institution A]
  U --> B[Membership in Institution B]
  A --> AR[Institution A roles and scopes]
  B --> BR[Institution B roles and scopes]
  AR --> AD[Institution A records]
  BR --> BD[Institution B records]
```

| Concern | Boundary |
| --- | --- |
| Tenant identifier | Existing `schools.id`; school ID and institution ID refer to the same tenant |
| Identity | Global `users` record; one email/password can serve multiple authorized institutions |
| Access | Active `(school_id, user_id)` membership, institution-specific workspace assignment and record scopes |
| Data | Shared PostgreSQL database/schema, with institution-owned rows carrying `school_id`; row-level security limits each institution transaction to its own rows ([tenant isolation](TENANT-ISOLATION.md)) |
| Relationships | Tenant-qualified lookups and composite foreign keys where implemented, including employee department/membership links |
| Roles | Institution Super Admin can administer that institution; it is not a platform-wide superuser |
| Browser | Separate platform and tenant cookies/session audiences; explicit tenant/workspace on institution requests, independently authorized server-side |
| Administration | Employee commands require current membership and owner/Super Admin entitlement in the selected tenant |
| Academics/admissions | Catalog authoring and intake checklists require owner/Super Admin; application review and conversion also allow the institution Registrar |
| Student administration | Profile contacts/sponsors, program lifecycle, prior-learning verification and course enrollment require the institution owner/Super Admin or Registrar; other workspaces cannot fetch the administrative detail API |
| Finance | Owner/Super Admin controls structures and reversals; Accountant posts bills/payments/allocations; Auditor reads. Each institution has separate balances, document sequences, references, journals and receipts |
| Teaching | Super Admin and Academic Administrator configure offerings and publish results; Tutors need explicit current offering assignments to read rosters or mark attendance/assessments |
| Student portal | A Student assignment links one institution student record; APIs return only that student's attendance and published results, with no draft scores or other students' records |
| Student access | Only the institution owner/Super Admin may invite, explicitly link or revoke a student account; revocation removes Student access and ends selected-institution sessions |
| Reports/audit | Only institution Super Admin and Auditor may read institution-wide operational totals and bounded metadata-only audit pages; exported pages never contain another tenant's records |
| Database recovery | Backups are operator-only archives of all tenants and authentication state; they are never exposed through an institution API or treated as tenant exports |
| Platform | Explicit active `platform_operators` grants permit onboarding/lifecycle metadata only; institution roles cannot grant this authority, and platform authority does not imply institution membership |
| Institution lifecycle | Tenant API transactions coordinate with suspension; suspended institutions disappear from choices, pending invitation redemption is blocked, and old school sessions stay revoked after resume |
| Session revocation | School-session revocation affects the selected institution, not another institution's membership |
| Recovery | Global identity password changes cannot be delegated to an unrelated institution administrator |

The selected tenant in the URL is untrusted input. Server requests validate membership and role before querying or changing its records. A guessed employee UUID, department UUID, account ID or tenant ID does not grant access. The React sidebar is only navigation; it is not an authorization boundary. Query parameters cannot construct the server-only Symbol used to bridge browser administration to existing services.

Global identity is intentional: an employee can work at Institution A and study/work at Institution B using one login. An invitation for an existing email requires its existing password before adding membership. It never overwrites the shared password or renames the existing identity. Suspending an institution membership does not suspend the user everywhere.

Password recovery affects a global account and revokes its sessions. An institution administrator may issue recovery for its own single-institution account, or for self. If the target has multiple active institutions, an institution administrator cannot issue that global reset for someone else; account-owner/platform-operator verification is required. Public recovery redemption requires a secret, expiring, single-use token. There is no public email enumeration/reset-token endpoint and no pretend email delivery.

Isolation currently uses application authorization, tenant-qualified SQL and existing database constraints. PostgreSQL Row Level Security, separate tenant databases and subdomain routing are not implemented. Platform plans, subscription access, manual billing and licence keys are implemented; see [Web 10](WEB-10-BILLING-LICENCES.md). Platform authority is separate from a school Super Admin role. The control panel manages platform metadata without granting access to institution records. Query-level isolation and adversarial tests are mandatory even if database-level defenses are added later.

## Current application boundaries

SERVER owns data and permissions. REACT serves institution users through /web APIs; ADMIN serves platform operators through /admin APIs. Session audiences, cookie names and trusted frontend origins are separate. Neither frontend imports the other or shared root packages. See [independent apps](INDEPENDENT-APPS.md).

## Institution onboarding

The trusted database operator enables an explicit platform operator with `npm.cmd run setup:platform` from SERVER. This creates/reuses a shared identity without requiring an institution and is never an HTTP route. The operator then issues an approved, expiring owner activation through the platform screen. Only owner redemption creates the institution and scoped owner/Super Admin membership. Existing identities must prove their current password and retain other memberships. See [Web 08](WEB-08.md).

Operator approval is manual attestation plus private token handoff, not automated domain verification or email delivery. Public signup, ownership transfer and automated payment collection remain future work. Manual subscription invoices/payments and single-use owner licence redemption are implemented in Web 10. The old trusted `setup:owner` command remains for compatibility; neither setup command hardcodes a school or runs on startup. Keep institution onboarding distinct from staff/student activation inside an existing institution.

## Verification

`test:web-admin` provisions two temporary institutions and checks foreign tenant IDs/department references, cross-tenant employee reads/writes, shared identity joining both schools, institution-specific suspension, shared-identity recovery refusal, scoped pagination, browser administration and invitation acceptance. Fixtures use an isolated temporary PostgreSQL cluster; their names/accounts are never inserted into the configured local database.

`test:web-academics` verifies foreign academic references and admissions are rejected, Registrar/Super Admin browser permissions remain distinct, and tenant-qualified admission conversion retains duplicate safety and numbering. No desktop device credential is accepted as a substitute for a browser session on these routes.

`test:web-teaching` checks offering assignments, student account activation, cross-tenant references, timetable clashes, publication privacy, revoked access, audit rollback and real administrator/tutor/student browser workflows. Student invitation secrets are returned once, stored only as hashes and omitted from retry receipts. Reissuing an invitation revokes the previous unconsumed invitation.

`test:web-platform` verifies explicit platform authority, shared-identity owner activation, token lifetime/receipt privacy, institution suspension serialization and isolation, active issuer checks, stale/concurrent decisions, audit rollback and real browser onboarding. A platform-only operator cannot use tenant record APIs without membership. Suspended tenant invitation acceptance and reads/writes fail while another institution remains available to the same identity.
