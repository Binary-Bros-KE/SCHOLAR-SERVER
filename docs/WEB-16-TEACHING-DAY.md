# Web 16 — Teaching operations and daily attendance

Open **Teaching operations** under **Teaching & learning** in REACT. Academic administrators and institution Super Admins see open offerings across their institution. Tutors see only their currently active offering assignments. The authorized legacy-owner workspace also receives institution oversight. Students retain their own My learning experience; they cannot use this operations endpoint.

## Teaching-day workflow

Choose a date or use **Today** to use the server's current Africa/Nairobi date. Search by unit name, offering section, campus or academic period. Each card shows:

- The active tutor-assignment count, including a staffing prompt when no active Tutor account is assigned.
- Students enrolled on the selected date, explicit attendance tallies and unmarked counts. Unmarked is separate from Present, Absent, Late and Excused.
- Active weekly timetable occurrences within the next seven calendar days, starting on the selected date and respecting the period's teaching window. Times are shown as school-local wall-clock times.
- Assessment-plan coverage, assessments due by the selected date, current active roster size and missing due marks. A published-results indicator refers to the existing publication snapshot; it is not a new publication-readiness decision.

**Open attendance and teaching** opens the actual authorized offering and seeds its attendance date. The existing forms retain their own audited, versioned commands. The selected date/search/page stay only in page memory while navigating back; changing workspace clears them. Cards remain usable on phones, and connection loss clears current data until reconnect/refresh.

Daily course attendance remains one mark per course registration/date. Multiple timetable meetings on a day do not create additional marks. A timetable meeting is not required to mark attendance on an otherwise valid teaching date; this preserves the existing academic policy.

## Enrollment-aware marking

The operations summary uses the same enrollment-history function as the attendance command. Withdrawal dates are inclusive; gaps before readmission/re-enrollment do not count as continuous attendance eligibility. Historical counts can include a student who has since withdrawn, rather than assuming that the current roster was enrolled on every past date.

The teaching detail API now accepts a `day` query parameter and returns the checked attendance date, whether the offering/period/window permits attendance, and an enrollment-on-date flag for each roster row. The marking screen fetches those flags when the selected date changes. Rows outside their enrollment interval say **Not enrolled on this date** and do not offer an attendance action. Future dates, dates outside the teaching window and closed offering/period states do not offer attendance actions. Existing recorded marks remain visible. The command endpoint continues to enforce all these rules independently.

Draft assessment follow-up uses currently registered students with active program registrations and active student identities, matching the existing result-publication roster. A recorded scored/absent mark counts as present in the due-mark coverage summary. Final weights, scores, revisions, moderation and publication rules still belong to the existing Teaching commands. The summary does not auto-publish results or mark students absent.

## API, scope and limits

`GET /web/teaching/operations?schoolId=UUID&workspace=tutor&legacy=false` uses the existing teaching authorization path, browser sessions, active membership, current workspace, tenant lifecycle, subscription and school-session revocation checks. Admin workspaces require Super Admin or Academic Admin; Tutor workspaces require current active assignment to each offering. Assignment rows are checked and locked during a Tutor read. Registrar, Accountant, reception, auditor and Student workspaces do not gain teaching operations access.

Optional filters are `day` (valid ISO civil date, default server Nairobi day), `search` (literal case-insensitive substring, maximum 200 characters), and `after` (UUID cursor). Pages contain at most 25 open offerings with a next cursor. Counts describe each returned offering, not an institution-wide total. The seven-day date range is kept within four-digit calendar years. Unknown/malformed dates and cursors are rejected.

The endpoint returns offering metadata and aggregate student/mark counts, not roster names or individual scores. It refuses incomplete context with `413 TEACHING_CONTEXT_LIMIT`: more than 500 roster rows, 500 selected-day marks, 15,000 assessment marks or 100 active meetings per offering, or more than 1 MiB of returned data. Reads are bounded per page and reuse existing PostgreSQL statement timeouts. Production-scale profiling remains part of release rehearsal. Pages are live advisory reads; commands recheck current rules after other staff make changes.

Each app retains its own package management and runtime boundary. There is no new dependency, offline queue, browser data persistence or schema migration. The configured local database remains at migration 019. Test accounts and records belong to disposable fixtures, not the configured institution database.

## Verification

From SERVER:

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:integration
npm.cmd run test:ui:teaching
```

The optional Edge command runs the real administrator, Tutor and Student teaching workflows against isolated PostgreSQL and the independently installed REACT development server. From REACT, `npm.cmd run build` includes TypeScript and import-boundary checks.

Acceptance covers unmarked/absent separation, assignment scope/revocation, Student and foreign-tenant denial, literal search and pagination, historical enrollment gaps, future/closed-period restrictions, timetable occurrence dates, due-mark coverage, published snapshots, date propagation into the correct offering, retained selection, mobile marking and reconnect. Local review images are generated under `SERVER/dist/ui-review/web-16-teaching-*.png`.

Completed local validation: SERVER syntax/import checks and 17 unit checks passed. The full PostgreSQL regression passed 153 checks with 14 optional checks skipped. The teaching Edge acceptance command passed all 11 checks, including a historical date carried into the offering, enrollment-aware marking controls, mobile attendance entry and reconnect. REACT's independent build, TypeScript and import-boundary checks passed. Desktop/mobile review images were visually inspected. All fixtures used disposable databases; the existing configured database and account-security key were preserved.

## Next phase

Web 17: student portal and financial self-service. Give each student a clear personal overview of published academic progress, attendance and their own fee statements/receipts, with strict identity scope and a responsive phone experience. Keep payment posting with authorized finance staff while building the student's read-only account view.
