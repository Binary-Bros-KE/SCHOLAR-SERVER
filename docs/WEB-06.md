# Web 06 - Teaching and student self-service

Teaching uses registered course offerings from the academic catalog. One online application serves teaching administrators, assigned tutors and individually linked students. All reads and changes require the API and current institution permissions.

## Permissions and account setup

| Workspace | Access |
| --- | --- |
| Super Admin / Academic Administrator | Configure tutor assignments, timetable and assessment plans; mark attendance/scores; review, publish and withdraw results |
| Tutor | Read explicitly assigned offerings and minimal rosters; record attendance and draft scores; cannot publish or configure teaching |
| Student | Read own offerings, teaching team, timetable, attendance and currently published results |
| Registrar, Reception, Accountant, Auditor | No teaching administration access through those workspaces |

A Super Admin opens a student's administrative profile and expands **Student portal access**. Invite a new institution member, or explicitly link an existing active institution identity after verifying it belongs to the student. An existing shared identity must prove its password during invitation acceptance. Invitations expire after 24 hours, are single-use and are not emailed automatically. Copy the activation secret before dismissing it; it is not retained in retry receipts. Reissue if the initial response is lost. Revocation removes the Student assignment, invalidates pending invitations and ends that institution's sessions without suspending the identity in other institutions. Registrars cannot administer these links.

## Teaching workflow

1. Open **Teaching**, select an offering and assign active Tutor accounts. Access follows the current assignment on every request; removing it immediately blocks the tutor's subsequent reads and writes.
2. Add weekly meetings with weekday, start/end time and location. Times are school-local, using the existing Africa/Nairobi policy. The server rejects overlapping meetings for the same offering, shared tutors, shared registered students or the same normalized room label on the same campus. Checks include intersecting teaching dates and actual weekday occurrences. Later course enrollment and academic calendar changes are checked too.
3. Record daily course attendance explicitly as Present, Absent, Late or Excused. No mark means unmarked. Dates must be within the offering/period, not in the future, and within the student's actual course enrollment history. This is per-course daily attendance; historical class attendance remains separate. Corrections retain reasons/history and reject stale versions.
4. Define assessment names, dates, maximum points and percentage weights. A plan supports up to 30 assessments; publication requires weights totaling exactly 100%. Tutors enter draft scores or explicitly record absence. Scores allow two decimal places and cannot exceed the maximum; absence contributes zero. Assessment dates must have arrived before marking. Plans are protected once marks exist.
5. A teaching administrator reviews the current roster and complete results, confirms the review and publishes with a reason. Incomplete scores, incomplete weights and stale reviews are rejected. Students receive only their own published snapshot. Draft assessment plans/scores and other students' results are excluded from their responses.
6. To correct published scores, withdraw the publication with a reason, make corrections and review/publish again. Withdrawal immediately hides that publication from students. Previous snapshots remain immutable in staff history. A live publication also prevents new course enrollment into its offering until withdrawn and reviewed again.

Weighted totals use exact rational arithmetic and one final rounding to percentage hundredths. No pass/fail, letter grade, GPA, progression decision or prerequisite credit is inferred. Publication requires an authorized administrator, but does not enforce a different person from the marker.

## Integrity and limits

Migration `013-teaching.sql` adds tenant-qualified teaching records, versioned updates, command receipts and immutable publication snapshots. Teaching and registration coordinate their transaction locks to protect roster and timetable decisions. Publication reviews track academic, registration and teaching revisions. Operation IDs bind an actor and exact request to a receipt. Audit failure rolls back changes, revisions and receipts together.

The directory is revision-paginated at 100 offerings. Details refuse oversized results rather than silently truncating a roster: up to 500 course records, 15,000 marks, 5,000 attendance records and 100 assignment/meeting/publication records per offering, with a 1 MiB detail limit. Timetable collision checks are bounded to 2,000 active meetings and 50,000 tutor/student participant records. Larger institutions need targeted pagination and performance work before these limits are raised.

Weekly meetings are same-day intervals with free-text room labels. Room inventory, holiday exceptions, overnight sessions, travel time, exam scheduling, bulk marks import, grade appeals, transcripts and academic progression are not implemented. Students cannot self-enroll or access fee statements through this phase. Finance administration remains governed by Web 05 permissions.

Unsaved forms and exact uncertain requests exist only in page memory. Retry an uncertain command before navigating away. No service worker, offline cache, browser database, background sync or offline queue is introduced.

## Verification

`npm.cmd run test:web-teaching` passed all 9 checks using disposable PostgreSQL and installed Edge. Coverage includes invitation activation and secret handling, tenant/role/student isolation, removed assignments, revoked sessions, timetable clashes including later enrollment, attendance concurrency, audit rollback, exact scoring, incomplete publication, concurrent publication, immutable snapshots and withdrawal/correction. Real administrator, tutor and student browser sessions exercise the workflow and student mobile result display. Fixture screenshots are in `dist/ui-review/web-06-*`.

The full PostgreSQL regression passed 108 checks with 11 optional checks skipped. All 52 unit checks, type checking and the web build passed. Test fixtures do not seed the configured institution database. No installer, publication or VPS change is included.

## Next: Web 07 - Operational readiness

Add useful institution reports and scoped audit exports, rehearse backup restoration into an isolated database, and assess mobile accessibility, representative dataset performance and security controls. Establish recovery and production acceptance gates before any separately authorized hosting work.
