# Scholar delivery roadmap

> **Active direction changed:** Scholar is now a fully online React + Node.js + PostgreSQL application. See [Web 01](WEB-01.md) and the [online migration roadmap](WEB-ROADMAP.md). Offline/Electron decisions below are historical unless explicitly reused as server business rules.

**Current delivery:** [Phase 14 admissions and onboarding](PHASE-14.md). Next: Phase 15 student administration and registration. Earlier phase sections are historical handoffs.

Complete and review one phase at a time. Each handoff records working behavior, checks, known gaps, and the suggested next step. Features below are proposed; confirm school workflows before implementing them.

**Current direction:** the [tertiary institution delivery plan](TERTIARY-ROADMAP.md) supersedes the release-first next step below. New Phases 10–20 cover institutional modeling, three account workspaces, scoped access, employee administration, tertiary academics, admissions, student lifecycle, fees, teaching, results and operational readiness. Installer builds and VPS deployment remain deferred. Earlier handoffs record foundation work, not production acceptance of a complete institution system.

**Phase 10 specification delivered:** see the [institution blueprint](phase-10/README.md) for entities, permissions, lifecycle rules, role-specific screens, migration constraints and acceptance scenarios. Worked examples use certificate/diploma programs with semesters and KES. Next implementation phase: Phase 11, secure identity and scoped access with full-window authentication.

**Phase 11 local access foundation:** [handoff and limits](PHASE-11.md) records full-window entry, activation/recovery, real workspace discovery, scoped encrypted read profiles, access revisions and grouped navigation. Existing office workflows remain live; new scoped workspaces are read-only. Employee/access management screens follow in Phase 12. Restricted writes, department/offering scopes and the broader tertiary permission matrix are not yet complete.

**Phase 12 employees and access:** [handoff](PHASE-12.md) records employee departments/profiles/history, explicit account links, activation invitations, workspace role/scope assignment, suspension/restoration and device/institution-session revocation. Administration mutations require online confirmation; authorized cached profiles remain readable offline. Next: Phase 13 tertiary academic structure. Payroll and offline employee mutation queues remain outside this delivery.

| Phase | Work | Exit evidence | Suggested next step |
| --- | --- | --- | --- |
| 1 — Scaffold | Workspace, Electron shell, server health, shared boundaries, scheduler, documentation | Checks pass; desktop launches; no false claim of persistence/sync | Build durable local storage |
| 2 — Local foundation | TypeScript contracts, Electron-compatible SQLite driver, migration runner, school/device identity, repository transactions, outbox | Save offline, restart, recover record and pending operation; migration rollback/failure checks | Add server persistence and trust |
| 3 — Server foundation | PostgreSQL migrations, school tenancy, users/roles, device registration, authentication, validation, audit trail | Unauthorized and cross-school requests rejected; migrations and transaction tests pass | Implement end-to-end sync |
| 4 — Sync foundation | Push/pull API, deduplication, acknowledgements, cursors, tombstones, conflicts, timeout/retry/backoff, initial bootstrap | Two devices converge after offline edits; retries, crashes, deletes, stale edits, and school isolation verified | Prove the first school workflow |
| 5 — Base school logic | Agree school setup, academic calendar, students, guardians, classes, enrollment and permissions; implement one vertical slice | Workflow works offline and converges across two devices with audit evidence | Plan UI around verified workflows |
| 6 — UI planning and design | User journeys, navigation, accessibility, green/teal design tokens, logo assets, sync/conflict states | Reviewable screens and flows with clear permissions and offline feedback | Implement approved interfaces |
| 7 — Live core workflows | Bind reviewed screens to real authentication, SQLite commands, permissions and conflict resolution | Real offline forms, restart/PIN recovery, viewer restrictions and two-device sync | Build attendance |
| 8 — Attendance | Daily registers, school-day rules, historical placement, statuses, correction conflicts and offline screens | Two-device attendance convergence and historical-register checks | Prioritize remaining modules and release readiness |
| 9 — Release and VPS | HTTPS, backups/restores, monitoring, signed installers/updates, pilot migration | Restore drill and pilot acceptance | Controlled rollout |

## Phase 1 handoff

Implemented: folder boundaries; Electron main/preload/renderer shell; local Node health endpoint; protocol constants; non-overlapping 20-second scheduler; checks and focused tests.

Deliberately pending: SQLite/PostgreSQL adapters, real sync transport, authentication, installers, production configuration, domain features, and final UI. The health endpoint reports process health, not database readiness.

Validation: `npm.cmd run check` passed; `npm.cmd test` passed all five tests. Dependencies installed and a lockfile was generated. Desktop startup verification remains pending: the Electron runtime download stalled in this environment. Run `npm.cmd run test:desktop` once the runtime download is available; it opens a hidden window, verifies renderer/preload IPC and scheduler configuration, then exits. Phase 1 desktop acceptance remains open until that check passes.

## Phase 2 handoff

Implemented SQLite migrations, stable installation identity, one local school profile, atomic record/outbox writes, sync-state infrastructure, TypeScript storage contracts, and Electron integration. Syntax/contract checks and all ten tests pass. Development and packaged Windows Electron smoke checks verify SQLite, preload IPC, and persistence across two launches, closing Phase 1's outstanding launch check. See [Phase 2 details](PHASE-2.md).

The packaged artifact is an unsigned unpacked smoke build, not a release installer. School setup remains an application command until the UI phase. Cloud sync remains unconfigured.

## Phase 3 handoff

Implemented PostgreSQL migrations, operator provisioning, hashed passwords and expiring sessions, school membership/roles, single-use invitations, user-bound device credentials, revocation, and transactionally recorded audit events. Real PostgreSQL integration tests cover tenant isolation, role checks, credential lifecycle, rollback and restart. See [Phase 3 setup and handoff](PHASE-3.md).

One school per desktop installation remains the working model; a user may belong to multiple server schools. The API enrollment flow is implemented. Desktop account binding and offline authorization grants remain pending, with the required behavior documented in the Phase 3 handoff.

## Phase 4 handoff

Implemented authenticated push/pull, immutable wire requests, durable receipts/acknowledgements, commit-ordered school cursors, resumable pulls, tombstones, persistent conflicts and explicit resolution. Electron connects accounts through its preload bridge, persists OS-encrypted credentials, and runs the transport on the 20-second scheduler with timeout/backoff/cancellation. Independent SQLite databases converge through real PostgreSQL; development and packaged Electron profiles also exchange edits and restore credentials across restart. See [Phase 4 instructions and limits](PHASE-4.md).

School profiles and small foundation notes prove the transport; school domain modules and final UI are next. Different school/server bindings are refused without losing local work. Staff offline authentication policy, retention/compaction and production deployment remain pending.

## Phase 5 handoff

The user selected a flexible academic structure and 72-hour offline staff access. Implemented academic years, terms, classes, students, guardians, guardian links, enrollment/transfer/withdrawal and safe archive rules. Shared domain validation runs locally and on the server, including duplicates, date boundaries, references, capacity and active enrollment uniqueness. Durable domain conflicts retain rejected work and block dependent records until correction. Signed, device/user/school-bound grants support PIN unlock across restart, lockout and observed revocation. See [Phase 5 details](PHASE-5.md).

The admission workflow passes across independent SQLite/PostgreSQL devices and through development/packaged Electron IPC while offline. Interface screens, shared-computer profile switching and additional school modules remain planned work.

## Phase 6 handoff

Implemented a green/teal Electron design preview with navigation, student search/profile, admission flow review, academic structure, guardians, placement flows, sync comparison, role previews and offline/locked/expired/setup scenarios. The preview uses fictional data and does not write school records; Live app status reads actual device state. See [Phase 6 screen specifications and production requirements](PHASE-6.md).

## Phase 7 handoff

Replaced the fictional preview with live sign-in/PIN access, school overview, academic setup, student profiles and resumable admissions, guardian relationships, enrollment/transfer/withdrawal, settings and durable conflict correction/resolution. Local saves and cloud acceptance are shown separately. Lock/expiry clears sensitive renderer state and stale reads cannot reopen it. See [Phase 7 details and checks](PHASE-7.md).

## Phase 8 handoff

The user selected one daily mark per learner with Present, Absent, Late and Excused statuses, using Africa/Nairobi school dates. Implemented attendance settings, deterministic daily identity, dated class placements, explicit legacy history confirmation, register screens, void/correction, durable sync conflicts and database migrations that preserve queued work. See [Phase 8 usage and compatibility](PHASE-8.md).

## Next: Phase 9 — Release hardening and pilot

Release packaging and VPS deployment are deferred at the user's request. Continue locally with interface refinement and school workflow review before preparing installers. Recovery groundwork is partial; see [Phase 9 local status](PHASE-9-LOCAL.md). Fees, assessments and extended attendance reporting remain priorities to agree separately.

## Phase 13 handoff

Tertiary academic structure is implemented locally: programs, versioned curricula, shared units, calendars, intakes/cohorts, offerings and explicit legacy mapping. Configuration requires online owner/Super Admin access; complete encrypted snapshots support offline viewing. See [Phase 13 usage and limits](PHASE-13.md). Next: Phase 14 admissions and onboarding. Installers and VPS deployment remain deferred.


## Phase 14 handoff

Admissions now supports intake enquiries/applications, versioned document checklists, review, conditional offers, acceptance, linked deferral and atomic student/program-entry conversion. Drafts are encrypted locally; authoritative decisions and final numbering require online confirmation. Super Admin and Registrar have institution-wide admissions access, with policy setup reserved to Super Admin. See [Phase 14 usage and limitations](PHASE-14.md). Next: Phase 15 student administration and registration. Installers and VPS deployment remain deferred.
