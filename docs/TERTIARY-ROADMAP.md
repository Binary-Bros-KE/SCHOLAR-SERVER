# Scholar: tertiary institution delivery plan

> **Active direction changed:** Scholar is now a fully online React + Node.js + PostgreSQL application. See [Web 01](WEB-01.md) and the [online migration roadmap](WEB-ROADMAP.md). Offline/Electron decisions below are historical unless explicitly reused as server business rules.

**Current delivery:** Phase 14 admissions is implemented locally; see [usage and limits](PHASE-14.md). Next is Phase 15 student administration and registration. The baseline and target specifications below are historical/planning context; phase handoffs record delivered behavior.

This plan supersedes the release-first next step in the original roadmap. Phases 1–8 established useful storage, synchronization and workflow foundations; they did not complete an institution management product. Phase 9 recovery groundwork remains partial. Installers, VPS changes and deployment remain deferred. Work and reviews stay local.

## Foundation baseline before Phase 10

Authentication is implemented: PostgreSQL users and hashed passwords, expiring server sessions, school memberships, registered devices, revocation and signed 72-hour offline grants. PIN unlocking, lockout and OS-protected credential storage are implemented. Accounts are provisioned through operator tools/invitation APIs rather than a complete administration interface.

Current roles are owner, admin, staff and viewer. Tutor/student identities, fine-grained permissions, employee records, staff account administration screens, password recovery and institutional finance are not implemented. The login renders inside the workspace shell. Existing classes/enrollment are a starting point, not a complete tertiary academic model. School-wide replication must be redesigned before restricted tutor/student access is enabled.

## Account and access model

Provide three user-facing workspaces: **Admin**, **Tutor**, and **Student**. The full-window login and offline unlock screens sit outside the application shell: no sidebar, institution records, workspace header or dashboard statistics. First-device institution/server setup is a separate setup journey; routine login should not require technical configuration fields. Login validates credentials before offering only workspaces the account is allowed to enter. A workspace selector never grants permissions.

Use one identity with explicit institution memberships and workspace entitlements. An employee may be both an administrator and a tutor; a student record need not have a login until access is activated. Keep employee/student records separate from login credentials. Account suspension and employment/student status are related but distinct actions.

Admin contains named role templates: institution Super Admin, Registrar/Admissions, Accountant, Reception, Academic Administrator and Auditor. Templates are starting permissions, with explicit action and scope assignments. Institution Super Admin can access all institution modules; platform-wide administration is a separate future concern. No role may grant permissions it does not have. Protect the last active Super Admin and audit privileged changes.

Permissions combine actions (view, create, edit, submit, approve, reverse, export, manage access) with scopes (institution, campus, department, assigned class/course, own record). Enforce them in server commands, Electron IPC, queries, exports, sync and offline grants. Deny by default. Role labels and sidebar visibility are not authorization.

| Workspace / role | Intended scope | Restrictions |
| --- | --- | --- |
| Super Admin | All institution modules and access administration | Sensitive actions audited; recovery/last-admin safeguards |
| Registrar / Admissions | Applications, admissions, registration, student records | No finance posting or access administration by default |
| Accountant | Fee setup, billing, collection, reconciliation, finance reports | Approval/reversal limits and separation of duties |
| Reception | Enquiries, basic intake, permitted student lookup | No financial ledger changes, sensitive documents or role changes |
| Academic Administrator | Programs, curriculum, offerings, schedules and result approval | No finance/access administration by default |
| Auditor | Approved read-only reports and audit records | No posting, edits or approvals |
| Tutor | Assigned offerings, rosters, attendance and assessment entry | No unrelated students, payroll or general finance |
| Student | Own profile, registrations, timetable, attendance, published results and statements | No other students' records or administrative writes |

The existing 72-hour offline policy remains the starting policy. Access changes cannot instantly reach disconnected devices: document the bounded exposure, require online checks for access administration and other agreed high-risk actions, and invalidate/reissue grants on observed changes. Offline grants must carry versioned permissions/scopes. Do not place institution-wide databases in student profiles. Design restricted replication, account-isolated local storage, scope removal, pending-write quarantine and cursor/bootstrap behavior before enabling these workspaces. Local database encryption and shared-computer threat assumptions need explicit review.

## Sidebar information architecture

Use collapsible categories, clear active states, a compact mode and keyboard-accessible navigation. Display implemented, authorized destinations only; this is the target information architecture, not a promise that all modules exist today. Keep sync and account status accessible without consuming the main navigation.

| Category | Planned destinations |
| --- | --- |
| Workspace | Role-specific dashboard, tasks and approvals, notifications |
| Admissions | Enquiries, applications, document review, offers, admission, intake tracking |
| Students | Student directory, profiles, registration, progression, transfers, withdrawals, completion |
| Academic administration | Campuses, faculties/departments, programs, curricula, units/courses, academic calendar, cohorts, offerings |
| Teaching and learning | Tutor assignments, timetable, class lists, attendance, assessments, marks, results |
| Finance | Fee structures, student billing, invoices, collections, receipts, allocations, credits, refunds, reconciliation, statements, reports |
| People and access | Employees, departments/positions, user accounts, roles/permissions, devices and sessions |
| Reports and oversight | Operational reports, academic reports, finance reports, audit trail, exports |
| Institution and system | Institution settings, numbering, sync/conflicts, backup/recovery, integrations |

Tutor navigation emphasizes My teaching, timetable, assigned rosters, attendance and assessment work. Student navigation emphasizes My studies, registration, timetable, attendance, published results, fee statement and profile. Payroll, procurement, library, hostel and transport are future modules with separate requirements, not implied inclusions in employee or finance delivery.

## New delivery phases

Each phase ends with a reviewable local demonstration, relevant automated checks, migration evidence where applicable, documented limitations and the suggested next phase. A phase is complete only when its acceptance criteria are met. Financial behavior and access controls require adversarial and failure-path tests, not only successful clicks.

| Phase | Deliverable | Acceptance gate | Next |
| --- | --- | --- | --- |
| 10 — Institutional blueprint | Institution vocabulary, workflows, entity model, permission matrix, account lifecycle, module boundaries and representative screen flows | Reviewable model covers an employee with two workspaces and a learner from application through completion; unresolved policies recorded | Authentication and scoped access |
| 11 — Identity, permissions and entry experience | Full-window sign-in/unlock/setup, three entitled workspaces, role/action/scope model, account activation/recovery, permission-aware shell, restricted sync and isolated caches | Direct API/IPC, exports, offline restart and sync cannot expose another student's data or an unassigned tutor roster; unauthorized workspace selection fails; legacy upgrade preserves data | Employees and access administration |
| 12 — Employees and access administration | Employee directory/profile, departments/positions, status history, login invitation/activation, role assignment, tutor identity linkage, device/session revocation | Create employee → activate access → assign role → suspend; last-Super-Admin protection, no self-escalation, audited changes and offline revocation behavior verified | Tertiary academic structure |
| 13 — Tertiary academic structure | Campuses/departments, programs and versions, awards, curricula, units, prerequisites, intakes/cohorts, calendar periods and course offerings | One realistic program spans periods, shared units and repeat offerings; existing years/classes/enrollments migrate or map explicitly without losing attendance | Admissions |
| 14 — Admissions and onboarding | Enquiry/application states, intake/program selection, document checklist, review, offers, acceptance, admission numbering and resumable conversion to student | Application converts once under retries and two-device races; rejected/deferred/withdrawn paths preserve history; offline-created admissions have an agreed provisional/final numbering policy | Student lifecycle |
| 15 — Student administration and registration | Detailed student profile, contacts/sponsors, documents, program history, course registration, deferment, transfer, withdrawal, readmission and completion | Student's dated academic history remains consistent; prerequisite/capacity overrides require permission and reason; changes preserve attendance and downstream financial references | Fees and receivables |
| 16 — Fees and student receivables | Agreed charge rules, fee structures, billing, payments, allocations, balances, receipts, sponsorship, credits, refunds and reconciliation | Balanced append-only postings, exact monetary arithmetic, duplicate-proof offline retries, concurrent collection scenarios, approved reversals and statements reconcile; no silent conflict overwrite of money | Teaching operations |
| 17 — Teaching operations | Tutor assignments, timetable/conflict rules and attendance adapted to actual course offerings | Assigned tutor works offline only with permitted rosters; transfers, canceled sessions and timetable collisions behave consistently; existing daily attendance remains traceable | Assessments and results |
| 18 — Assessments and progression | Assessment schemes, marks, moderation, publication, grading, resits/repeats, progression and transcripts | Only published results reach students; approved marks are versioned and locked; agreed grading/progression examples reproduce exactly | Reports and operational readiness |
| 19 — Reporting and operational readiness | Scoped reports, controlled exports, approval inbox, audit review, performance checks, completed local backup/restore and recovery drill | Representative institution data remains usable; exports respect permissions; recovery retains pending operations and financial/audit integrity | Pilot and release planning |
| 20 — Pilot and release planning | Staff acceptance, migration rehearsal, support procedures, agreed installer/update and hosting approach | Institutional acceptance and explicit release authorization; packaging/deployment remains deferred until then | Controlled rollout |

## Rules that must precede implementation

- **Institution model:** start with one institution and support campus/department scopes without inventing platform-wide access. Clarify certificate/diploma/degree structure, semester/trimester rules, part-time modes, credits and progression in Phase 10.
- **Identity:** distinguish institutional accounts from employee and student records. Agree employee/student numbers, activation, lost credentials, multiple workspace access and shared workstation behavior. Do not rename existing `staff` to tutor or `viewer` to student: neither mapping provides the required scope isolation.
- **Admissions:** agree required documents, approval authority, conditional offers, duplicate checks, numbering and when the institution considers an applicant admitted. Prefer adult student next-of-kin/sponsor concepts over assuming every learner has a guardian.
- **Documents:** specify metadata, storage, size limits, authorized download, offline availability and retention; do not embed large files in the record sync stream without a designed attachment protocol.
- **Finance:** agree currencies and rounding, charging periods, installments, scholarships/sponsors, penalties, overpayments, refunds and approval limits. Student receivables are the first scope; a full general ledger, payroll and procurement require separate plans. Never use last-write-wins for financial postings. Provisional offline receipts must be distinguishable from confirmed receipts; external bank/mobile-money confirmation requires a verified source. This phase promises no payment-provider integration until selected and specified.
- **Migration:** retain stable IDs, queued writes and histories. Version schemas, permissions and wire contracts; refuse incompatible clients clearly. Test upgrades from the current schema instead of resetting databases to hide migration work.
- **Experience:** design realistic empty, loading, denied, offline, pending, failed and conflict states. Prefer dedicated detail pages and multi-step journeys where dialogs cannot support real work. Retain green/teal branding while improving typography, hierarchy, density and keyboard use. Review representative full-window login, admin dashboard, employee profile, student profile, admissions journey and finance statement screens.

## Phase 10 handoff

Phase 11 has now delivered the [local scoped-access foundation](PHASE-11.md). Its handoff explicitly records read-only restricted workspaces, retained legacy office commands, supported student/class scope bridges and remaining write/quarantine/domain work. Do not treat this as completion of every future institutional permission or module.

The [Phase 10 blueprint](phase-10/README.md) contains the domain diagram, permission/action matrix, employee/account and applicant/student lifecycles, screen specifications, compatibility map and Phase 11 acceptance scenarios. Certificate/diploma programs with semesters and KES are confirmed for worked examples. Institutional academic, access and financial policy decisions are tracked explicitly. Next: Phase 11, secure identity, scoped access and full-window authentication. The blueprint specifies target behavior; new runtime modules are not yet implemented.

## Phase 13 handoff

Tertiary academic structure is implemented locally: programs, versioned curricula, shared units, calendars, intakes/cohorts, offerings and explicit legacy mapping. Configuration requires online owner/Super Admin access; complete encrypted snapshots support offline viewing. See [Phase 13 usage and limits](PHASE-13.md). Next: Phase 14 admissions and onboarding. Installers and VPS deployment remain deferred.


## Phase 14 handoff

Admissions now supports intake enquiries/applications, versioned document checklists, review, conditional offers, acceptance, linked deferral and atomic student/program-entry conversion. Drafts are encrypted locally; authoritative decisions and final numbering require online confirmation. Super Admin and Registrar have institution-wide admissions access, with policy setup reserved to Super Admin. See [Phase 14 usage and limitations](PHASE-14.md). Next: Phase 15 student administration and registration. Installers and VPS deployment remain deferred.
