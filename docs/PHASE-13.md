# Phase 13 — Tertiary academic structure

Scholar now has academic administration screens and PostgreSQL-backed commands. This structure will support admissions, registration, teaching and fees.

## Local walkthrough

Sign in as the legacy institution owner or an Admin with the Super Admin role. The sidebar adds Programs & curriculum, Academic operations, and Institution structure.

1. Create a campus, academic department and active units. An academic department can explicitly link to an employee department; names are never matched automatically and this link grants no permissions.
2. Create a draft certificate or diploma program, supporting full-time or part-time study.
3. Create a curriculum version with semesters, units, optional credits, electives and prerequisites. Publish it, then activate the program.
4. Create an academic year and semester, trimester or term periods, with optional registration, teaching and exam windows.
5. Create an intake using a published curriculum, campus and entry period, then its cohorts.
6. Create offerings for a unit, period, campus and section. Shared offerings can serve multiple published curricula containing that unit, including different programs. Other periods or sections support repeat offerings.
7. Use Legacy mapping to explicitly adopt existing years and terms or link an existing class to a cohort.

Published curricula have locked contents. Create next version copies the structure into an editable draft. Credits use optional integer hundredths; no institutional credit totals or grading policies are invented. Prerequisites must reference selected units in earlier semesters. Completion enforcement belongs to future registration and results workflows.

## Integrity and access

Additive migration `007-tertiary-academics.sql` introduces school-bound records, catalog revisions and command receipts. Commands, revision changes and audit events commit together. Identical retries return the original receipt; changed requests cannot reuse an operation ID. Expected record versions prevent silent overwrites. A per-school lock serializes validation of related changes.

Rules cover references, duplicate codes, dates, non-overlapping periods, publication and curriculum membership. Active programs require published curricula. Live intakes and offerings cannot depend on archived prerequisites. Published curriculum contents and the identities of their units are protected. Capacity is configuration only; seat allocation awaits registration.

The server and desktop bridge authorize only the legacy owner or scoped Admin Super Admin. Academic Administrator authoring permissions are not implemented for this catalog yet. Tutor and Student academic views require later assignments/registrations. Department links do not substitute for access rules.

## Offline behavior

Setup commands require online confirmation and do not enter the legacy offline outbox. The existing 20-second record scheduler remains unchanged; it does not synchronize offline edits to this catalog.

Catalog downloads use revision-checked pages. Only a complete snapshot enters the OS-encrypted, identity-bound cache. Partial downloads or changed revisions cannot overwrite it. Authorized users can view that snapshot after a network failure and offline unlock, subject to existing grant expiry. Screens identify cached data and its timestamp. Refresh online for current configuration. Observed access denial clears the cache.

Commands are limited to 1 MiB; individual stored payloads to 256 KiB. Pages contain at most 100 records with an approximate 256 KiB payload budget. Initial legacy/department context is limited to 2,000 entries per collection and 650,000 serialized bytes. Larger contexts fail explicitly and will need a paginated protocol.

## Existing data

Adopting years and terms preserves their original IDs. Class-to-cohort mapping requires an explicit choice and compatible year. Names never determine a program. Source versions are captured; subsequent source changes are flagged without automatic updates. A reconciliation workflow remains future work.

Existing students, placements, attendance, IDs and queued wire requests remain intact. Mapping does not create program enrollment, course registration or offering attendance.

## Verification

Run `npm.cmd run check`, `npm.cmd test`, `npm.cmd run test:server`, `npm.cmd run test:academics` and `npm.cmd run test:workspaces`.

Tests cover publication protection, shared certificate/diploma units, idempotent retries, stale writes, tenant isolation, audit rollback, additive migration and frozen queued work. Electron exercises curriculum creation/publication/cloning, intakes, cohorts, offerings, legacy adoption and offline restart. Restricted-workspace checks reject Tutor and Student access to academic administration. Screenshots are saved under `dist/ui-review/phase13-academic-*.png`.

## Next: Phase 14 — Admissions and onboarding

Build applications against actual intakes, document checklists, review, offers, acceptance and resumable conversion to a student. Agree numbering, duplicate checks, required documents, approval authority, Registrar permissions and provisional offline admission behavior before implementing those policies.

Phase 15 adds student program history and course registration; Phase 17 connects tutor assignments and attendance to offerings. Fees and results remain later modules. No installer or VPS deployment was prepared.

Latest local verification: syntax/TypeScript checks passed; 41 unit tests passed; PostgreSQL regression passed 65 tests with four opt-in Electron scenarios skipped. Dedicated academic and workspace suites each passed all six tests, including their Electron scenarios.

