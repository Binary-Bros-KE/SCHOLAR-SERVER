# Web 04 - Student profiles and registration

This phase adds an online administration workflow under **Academic operations > Student registration**. Institution owners, Super Admins and Registrars can use it. Tutor, Student, Accountant, Reception and Academic Administrator accounts cannot use these administrative APIs or view emergency contacts and sponsor details through them. Their existing scoped read screens remain separate.

## Workflow

1. Confirm an admission in Admissions. It creates the student identity and a pending, admission-linked program registration. Open that student in Student registration.
2. Edit the contact profile: preferred name, email, phone, address, contacts, emergency-contact flags and sponsors. A reason is required. Profiles have independent versions and audit history. Admission numbers, legal names and original application snapshots remain protected; identity-correction workflow is outside this phase.
3. Review the program and select **Activate program** with a reason. Activation is explicit; it does not enroll the student in courses. The starting policy allows one pending/active program per student.
4. Select **Enroll in course** and choose an open offering. The server checks the student's active identity/program, pinned published curriculum, unit, campus, open academic year/period, registration window, prerequisites and offering capacity. The period's registration dates apply when configured, otherwise its start/end dates apply. Date checks use Africa/Nairobi.
5. For prerequisite completion earned elsewhere, select **Verify prior learning**, record the unit, completion date and documentary evidence, and give a reason. This is an audited administrative verification, not a grade or published result. Verification applies to that program registration and does not transfer automatically to another curriculum. A currently enrolled unit cannot be verified as prior learning; an already verified unit cannot be enrolled again without a future repeat-attempt policy.
6. **Withdraw course** releases a seat and retains its decision history. Selecting the same offering again reuses the withdrawn registration with a new version. A student cannot occupy two sections of the same unit in the same academic period.

Closing an intake stops new admissions; it does not archive continuing cohorts or terminate their programs. Existing students can register in subsequent open periods under the pinned curriculum. Progression and repeat-attempt rules are not inferred from semester numbers.

## Program lifecycle

- **Withdraw program** closes its active course registrations in the same transaction and releases their seats. The student identity, admission and program/course histories remain. Prior-learning verification remains valid until explicitly voided.
- **Readmit program** returns a withdrawn program to pending activation after cohort-capacity checks. It does not restore withdrawn course registrations. Activation and course selection require fresh decisions.
- **Transfer program** closes the source program's courses and creates a linked pending registration in a different open intake. The admission number and student profile stay with the identity. The new intake pins its own program/curriculum/cohort. No credits or courses are copied automatically. A withdrawn program can use **Transfer for readmission** when a new intake is needed. An intake with existing history cannot be duplicated; review the existing program record instead.
- **Void prior learning** retains its evidence and history. The server refuses the change while an active dependent course registration relies on that prerequisite.

## Integrity and tenant boundaries

Migration `010-student-registration.sql` extends existing admission-created registrations without replacing them. Existing rows remain pending at version one. New tables hold contact profiles, course registrations, prior-learning verification, command receipts and a registration revision head. Tenant-qualified foreign keys and lookups protect references.

Every command validates the browser session, active institution membership, workspace role, exact payload and relevant record version. Operation IDs bind an actor and exact request to a durable receipt. Audit failure rolls back the profile/program/course changes, history, revision and receipt together.

Admission and registration capacity decisions share a per-institution lock, followed by the academic-catalog lock. This deliberately favors a simple correct starting implementation over maximum write throughput. Simultaneous enrollments cannot oversell the last seat; transfers/readmissions/admissions count pending and active cohort occupants. Withdrawn/transferred program histories no longer consume cohort capacity. Database uniqueness also prevents concurrent duplicate unit registrations.

Academic edits cannot reinterpret course history by changing an offering's unit, period, campus or curriculum references. Intake/cohort references with program history are protected. Capacity reductions below current occupancy and cancelling occupied offerings are refused. Close or withdraw affected registrations explicitly instead of rewriting history.

Directory API reads support institution-scoped search and cursor/revision pagination. The current browser loads the directory pages and filters them in page memory. Details are bounded to 100 program records, 2,000 course records, 1,000 prior-learning records, 2,000 academic entities and a 1 MiB response. Each decision history is limited to 200 entries; large-history reporting/pagination is future work.

All authoritative changes require API calls. Forms and retry identifiers exist in page memory only. A deliberately interrupted response offers **Retry last request**, replaying the identical command. Resolve it before leaving the page. Navigation, reload, sign-out or a connection lock may discard page memory; there is no local draft store, offline queue or background sync. Observed authorization failures refresh workspace access and remove the administrative feature.

## Verification

Run `npm.cmd run test:web-students` for a disposable PostgreSQL database and installed Edge browser. It covers tenant/role denial, profile normalization, version and receipt checks, audit rollback, simultaneous last-seat enrollment, curriculum-history protection, prerequisites, dependency-safe verification voids, withdrawal/readmission, concurrent transfers, responsive browser profile editing/enrollment, reload persistence and lost-response replay. Screenshots use fixture data in `dist/ui-review/web-04-student*.png`.

Also run `npm.cmd run check`, `npm.cmd test`, `npm.cmd run test:server` and `npm.cmd run build:web`. Tests never seed the configured institution database. The application applies the migration through its normal API startup; no tenant or account is automatically created.

Completed validation: 48 unit checks passed; the full PostgreSQL regression run passed 94 checks with 9 opt-in UI checks skipped. After correcting continuing-cohort behavior, the targeted academic and student browser run passed 12 checks with the historical Electron UI check skipped. Type checking and the web build passed. The existing local API readiness and web endpoints both returned HTTP 200.

## Limits and next phase

This phase does not create student logins automatically, edit legal identity, infer curriculum equivalence, grade students, publish results, grant graduation, enforce a credit-load/timetable rule, or make repeated attempts. Those need explicit academic policies. Physical document upload and student self-registration are also separate work.

**Next: Web 05 - Finance.** Start with institution-specific KES fee structures, student billing, exact minor-unit amounts, balanced ledger postings, payment allocation, receipts, reversals and statements. Define finance roles and approval boundaries before exposing payment actions. Registration records provide references; enrollment must not manufacture invoices or payments implicitly.
