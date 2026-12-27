# Web 19 — semester review, progression and guarded closure

Implemented locally in SERVER and REACT, with migration `020-progression.sql`. The institution app adds **Academic review → Semester progression**. ADMIN remains the SaaS control panel and does not acquire institution academic authority.

## Registrar workflow

Choose a semester, search students by name/admission reference and review up to 25 program registrations per page. Each record shows its registered and withdrawn courses and only live published totals. Draft marks are never included. The published-evidence figure is a percentage; no grade scale, pass threshold or automatic graduation rule is assumed.

The user selected explicit **Progress** or **Hold** decisions with a required reason. Super Admin and Registrar may decide; Academic administrator and Auditor have read-only access. Tutor, Student, Accountant and Reception cannot access this review. Existing tenant, membership, subscription, browser-session, CSRF and workspace checks remain authoritative.

Progress requires an active student, active program registration, an open or closed semester and at least one registered course, with a live published result for every registered course in that semester. Hold is available when evidence is incomplete. The Registrar applies the institution's academic policy after inspecting the results. A Progress decision does not itself enroll courses, move a student to another program, override prerequisites or award a qualification.

## Evidence, concurrency and history

Each decision stores its evidence snapshot and fingerprint. The decision version, fingerprint, actor and operation UUID protect stale submissions and retries. Concurrent decisions using the same version cannot both commit. A reused operation ID with a changed actor/payload is rejected. Corrections to a decision append another immutable history version rather than overwriting the previous evidence. Current decision, history, audit event and command receipt commit atomically; audit failure rolls them all back.

Published-result withdrawal, republication or changes to enrollment, registration, identity or relevant semester metadata mark an earlier decision as **Evidence changed — review again** on refresh. Semester status/version alone are excluded from the evidence fingerprint so successful closure does not invalidate the approvals it just checked. This preserves the difference between an existing decision and a decision supported by current evidence.

## Semester closure

Super Admin can choose **Check semester closure**. The check covers the whole selected semester, not only the displayed page. Every active student/program with a registered course must have a current Registrar decision. Progress and Hold are both explicit reviewed outcomes; incomplete results may remain under a documented Hold.

All planned/open offerings and intakes attached to the semester must first be closed through Academic configuration. Closure does not silently change them. The final confirmation requires a reason, rechecks its fingerprint and prerequisites, validates the complete academic graph, updates the period and catalog revision, and writes an audit event and duplicate-safe receipt in one transaction. If those checks fail, the semester stays open. Generic academic-editor closure uses the same prerequisite check; it cannot bypass review. Metadata changes must be saved separately before closure so approvals cannot be reused for changed semester details.

Closure preserves student program status, publications, fee balances and enrollment history. Reopening remains an explicit Super Admin academic configuration change. New-semester enrollment and graduation stay separate workflows.

## API and bounds

- `GET /web/progression`: optional `periodId`, literal `search`, UUID `after`.
- `POST /web/progression/commands`: operation ID, program registration, semester, decision version, evidence fingerprint, Progress/Hold and reason.
- `GET /web/progression/closure?periodId=…`: Super Admin closure readiness and fingerprint.
- `POST /web/progression/close`: operation ID, semester, closure fingerprint and reason.

All routes use the usual verified school/workspace context. A client-provided student or registration identifier never establishes access. Review lists are limited to 25 programs, 200 courses per program/semester, 200 semesters and a 1 MiB response. Closure is bounded to 1,000 active program reviews and 2,000 linked offerings/intakes. Complete graph validation is bounded to 5,000 academic entities and 2,000 legacy mappings/departments. Exceeding these bounds returns an explicit context-limit error; no truncated approval or closure is performed. Larger institution closure workloads require a batched server workflow in a future phase.

## Online behavior and verification

The screen uses abortable timed API reads and holds form values only in page memory. Unconfirmed commands can retry the same operation while that form remains mounted. If a navigation or application-wide connection guard unmounts it, refresh the current server decision before submitting another review. No offline queue, cached transcript or automatic success state is introduced.

Acceptance uses disposable PostgreSQL and Edge: role/tenant scope, incomplete evidence, published-only results, stale evidence after publication withdrawal, decision conflicts, lost-response replay, immutable history, audit rollback, closure blockers, academic-editor enforcement, successful duplicate-safe closure and closure-audit rollback. Mobile browser coverage includes a Registrar-style Hold submission, closure readiness, layout and connection loss/recovery. Existing academic, migration and student-registration regression checks cover compatibility.

Commands in SERVER: `npm run test:ui:teaching`, `npm run test:progression`, `npm run check`, `npm test`. REACT: `npm run build`. Review image: `SERVER/dist/ui-review/web-19-progression-mobile.png`.

Next: **Web 20 — academic records and transcript workflows**, including student access to their published academic history and controlled official transcript issuance. External payments, messaging, hosting and production deployment remain deferred.
