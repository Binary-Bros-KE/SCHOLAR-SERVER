# Web 07 - Operational readiness baseline

This phase adds institution reports, scoped audit exports, append-only audit protection and operator backup/recovery commands. It establishes a local verification baseline; it does not authorize hosting or declare the application production-ready.

## Reports and audit

Open **Institution oversight > Reports & audit** as a Super Admin or Auditor. Other workspaces cannot call these APIs, including Accountant, Registrar, Tutor and Student. Permissions and membership are checked on every request; a removed role cannot continue using an already open page. A Super Admin is still limited to its own institution.

The report shows student records, active memberships, active program registrations, registered course records, live result publications and exact KES financial totals. Counts and amounts are decimal strings, avoiding unsafe JavaScript integer conversion. All report totals come from one PostgreSQL statement and therefore share its database snapshot.

- Invoiced: current issued invoices, excluding reversed invoices.
- Collected: current posted receipts, excluding reversed receipts. These remain manually recorded receipts, not verified bank collections.
- Allocated: active payment allocations.
- Outstanding: invoiced less allocated.
- Unallocated: collected less allocated.
- Net: invoiced less collected; also outstanding less unallocated.
- Ledger difference: sum of all debit/credit movements, expected to be zero. A zero difference does not establish bank reconciliation or detect every possible incorrect account posting.

Refresh retrieves current values. This initial report is an institution-wide current-position report, not a historical period report or regulatory return. It does not silently apply a date filter to mixed financial dates.

The audit view uses ascending sequence pagination, 100 records per page. It returns event name, timestamp, actor ID and affected record ID, deliberately excluding arbitrary event details that might contain personal information or secrets. **Export this audit page (JSON)** downloads exactly the displayed page with institution ID, sequence ceiling and next cursor. It is not a full-history export. Protect downloaded files according to the institution's data policy.

The first page captures an event-sequence ceiling. Later pages retain that ceiling so newly assigned sequences do not extend the traversal. This is not a long-lived database snapshot: a transaction that obtained a sequence earlier can commit during traversal. Refresh/repeat after concurrent operations settle when completeness matters. Reports and audit pages are separate reads and need not represent the same instant.

Migration `014-audit-protection.sql` prevents UPDATE, DELETE and TRUNCATE of audit events through ordinary database statements. Inserts continue normally. A database owner/superuser can still disable or remove this protection; database privileges, administrator accountability and off-machine retention remain operational responsibilities. Browser authorization and tenant-qualified SQL remain the isolation boundary; PostgreSQL RLS is not introduced here.

## Backup and recovery

See [the operator runbook](OPERATIONS.md). The commands create a custom-format PostgreSQL archive and SHA-256 manifest, verify archive integrity before restoration, restore into a newly named disposable database on a separate local instance, verify migration checksums and check restored journal balances. They do not overwrite an existing institution database or perform a production cutover.

A database archive contains all tenants, password hashes, sessions and invitation/recovery token hashes. It is not a tenant export and must never be downloadable through the institution UI. The checksum detects accidental corruption; it is not encryption, authentication or an off-machine retention policy. This phase does not schedule backups or supply encrypted storage.

## Verification and remaining release gates

`test:web-operations` exercises 1,500 fixture students and 15,000 audit events, current tenant/role authorization, bounded cursor traversal, excluded private payloads, audit immutability, security response headers, a real browser download, mobile layout and revoked access. The representative report query must complete within five seconds locally. This is a smoke performance gate, not a concurrent-load benchmark or institution-size guarantee.

`test:recovery` uses disposable PostgreSQL sources and targets. It exercises complete archive restoration, compares every public table's row count/content digest and sequence values, verifies restored sign-in, checks migration history and audit protection, verifies corrupt-manifest rejection and confirms disposable drill cleanup. The finance fixture includes invoices, receipts, allocations and reversal history; the operational fixture includes the larger audit/student dataset. No fixture is inserted into the configured local database.

Completed local validation: all 52 unit checks passed. The full PostgreSQL regression passed 113 checks with 14 optional checks skipped. The dedicated operational browser run passed 5 checks with its separate recovery check skipped; it also traversed the complete audit fixture in numeric order without omissions or duplicates. The recovery run passed 13 checks with 2 browser checks skipped, restoring and comparing all 50 public tables and sequence values in both fixtures. Type checking, the web build and PostgreSQL tool preflight passed. Configured API readiness and web endpoints returned HTTP 200; the local database is at schema version 14. `npm audit --omit=dev` reported zero known advisories in the installed production dependency set during this verification; development dependencies and independent security testing are outside that result.

Manual release gates remain: assistive-technology and keyboard review across all modules; multi-user load testing with realistic timetable/finance volumes; a production privilege/secrets review; independent security review; agreed backup retention, encryption and recovery objectives; an off-machine restore exercise; monitoring/alerting and an approved deployment/recovery rehearsal. No WCAG certification, penetration-test pass or production capacity claim is implied by automated mobile checks.

## Next: Web 08 - SaaS onboarding and platform controls

Separate the platform operator from institution Super Admins. Define institution creation/approval, owner verification, lifecycle controls and platform audit scope, then implement the selected onboarding workflow. Preserve shared identities and tenant isolation. Hosting and production cutover remain separately authorized work.
