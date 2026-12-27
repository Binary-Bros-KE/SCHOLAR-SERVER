# Phase 8 — daily attendance

The agreed first version uses **one daily mark per learner**, with **Present, Absent, Late and Excused** statuses. The selected school timezone is **Africa/Nairobi**. Attendance saves locally through the existing authorized commands and uses the established cloud sync engine.

## Start using it

1. Run `npm.cmd run dev:desktop` and sign in with a provisioned account. The running API must also include this phase's migrations and domain package.
2. An owner/admin opens Settings and confirms **Africa/Nairobi** under Attendance timezone. Staff receive that setting through sync. It cannot change once any attendance record exists, including voided records, because changing it could reinterpret recorded dates.
3. Create or open an enrollment. New enrollments retain class history from their enrollment date. For older enrollments, explicitly confirm the current class from a date you can verify. Earlier dates stay unknown; no migration invents old transfer dates.
4. Open Attendance, choose a class and school date, then mark each learner. The register shows four status totals and a separate unmarked count. **Unmarked does not mean absent.** Nothing is auto-filled as present or absent.
5. Save each mark on this device. Pending counts distinguish a local commit from cloud acceptance. Other authorized devices receive the marks after successful sync. Each learner's save is independent; a whole class is not one transaction.
6. To correct a mark, reopen it and save another status/note. To remove an erroneous mark from totals, choose **Void / return to unmarked**. The record and change history remain. Reopening its register row lets staff mark it again.

The selected date stays fixed while the register is open, including across midnight. “Today” explicitly selects the current school date. Attendance date defaults use the configured school timezone, rather than the execution host's local date. Access/sync timestamps are displayed in Africa/Nairobi for this installation.

## Class history and transfers

An enrollment may now include ordered `placements` segments:

```json
[
  { "classId": "old-class-uuid", "from": "2026-01-01", "to": "2026-02-28" },
  { "classId": "new-class-uuid", "from": "2026-03-01", "to": null }
]
```

Dates include both endpoints. Segments must be continuous and non-overlapping, remain in the enrollment's academic year, and reference that year's classes. The final class matches the enrollment's current class; its end matches the enrollment end date. A withdrawal/completion date is inclusive. A learner is excluded on subsequent days. Archived students/classes remain readable on dates where their confirmed history places them in the register.

Edit an existing enrollment to review its dated history. To transfer, select **Destination class** and **Effective from**. Scholar ends the previous segment on the preceding day and adds the destination segment. Historical segment classes/dates can be corrected explicitly, but existing non-voided attendance prevents changes that would invalidate a saved mark. Void/correct affected marks before changing incompatible history. A learner cannot have overlapping confirmed placements across enrollments, even across academic years.

Older enrollment payloads remain valid without history so queued Phase 7 operations and receipts keep their original meaning. Their attendance eligibility is unknown until a staff member confirms it. A partial confirmation beginning after enrollment does not establish anything about earlier dates; the register continues to flag those dates for confirmation. The migration never guesses that a learner was always in their latest class.

## Data and synchronization

| Type | Payload | Permission |
| --- | --- | --- |
| `attendanceSettings` | `timeZone` | Owner/admin |
| `attendance` | `studentId`, `enrollmentId`, `academicYearId`, `classId`, `settingsId`, `date`, `status`, optional `note` as null/string, `voided` | Owner/admin/staff |
| `enrollment` extension | Optional `placements: {classId, from, to}[]` | Owner/admin/staff |

The settings record uses the school UUID. Attendance uses a deterministic UUID derived from the learner UUID and ISO school date. Two disconnected devices marking the same learner/day therefore edit the same logical record. Server version checks retain a conflict, rather than silently keeping whichever mark arrives last. Use Sync center to compare and choose the retained local or cloud version. If placement history changed concurrently, review the correct register/history before correcting the retained mark.

Shared validation checks references, academic year bounds, confirmed placement on the chosen date, supported statuses, note length (500 characters), canonical IDs and future dates in the school timezone. Voiding preserves the record and permits correcting a mistaken placement/date association without destroying history. Student/day identity is fixed; an erroneous date is voided and recorded under the correct date rather than moving its identity.

Future-date and placement eligibility checks apply to non-voided marks. An erroneous future or historically misplaced entry can still be voided so that it does not count while its correction is recorded.

Both databases enforce a unique school/learner/day record and one attendance setting per school. PostgreSQL continues to serialize accepted school changes under its existing school lock and records durable operation receipts, actor metadata and ordered changes. Audit metadata does not include attendance notes or learner names. Local outbox transactions preserve commits offline. Retries of an uncertain delivery remain idempotent.

Existing record forms send the opened version/local revision; newly opened attendance forms also require the daily record to remain absent until save. A mark arriving through sync while a blank form is open triggers a stale-form error and retains the entered values. Users must reopen the latest mark before editing. Access lock, expiry, roles and PIN rules continue to apply.

## Upgrade and compatibility

SQLite migration **004-attendance.sql** rebuilds type-constrained tables while preserving record payloads, ordered outbox entries, frozen wire requests, acknowledgements, discard metadata and conflict reasons. PostgreSQL migration **004-attendance.sql** expands type constraints and adds attendance indexes. Neither rewrites legacy enrollment payloads or previously signed requests.

Update the server and all participating desktop clients together before starting attendance entry. Older clients do not understand the new entity types or placement arrays. An old-style edit cannot remove history from an enrollment that already has it. Take verified backups before upgrading real school profiles; the tests use isolated databases and do not deploy to the VPS.

## Verification

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:server
npm.cmd run test:sync-desktop
npm.cmd run test:desktop
npm.cmd run test:packaged
```

The standard suite adds coverage for canonical daily identity, future/invalid dates, unknown history, transfer boundaries, withdrawal/archives, overlapping placements, void/correction, Nairobi midnight, nested payload canonicalization and upgrade preservation of frozen requests/conflict reasons. The real PostgreSQL attendance suite checks competing offline marks, restart/PIN recovery, explicit resolution, delivery replay, historical placement protection, staff/owner permissions, actual cross-school references and audit contents.

The configured Electron check now creates a daily register and marks it through the real forms while network requests are unavailable. It tests a mark arriving while a blank form is open, void/re-mark, a second-device correction, returning after restart, and viewer restrictions. This runs in development Electron and the unsigned unpacked Windows application. Screenshots are copied to `dist/ui-review/development-attendance.png` and `packaged-attendance.png` before isolated test profiles are removed.

Handoff verification: syntax/contracts and all 34 standard tests passed. The complete PostgreSQL suite reported 46 passes and one configured-Electron skip; that Electron suite was run separately and reported all 17 tests passing. The attendance-specific PostgreSQL suite also passed against an actual foreign-school year reference. Development/packaged attendance screenshots were visually inspected. Hidden Windows smoke windows use software rendering and retain Electron sandboxing; the expanded form workflow has a longer test deadline. Production rendering settings are unchanged.

## Current boundaries and next phase

This is a daily register, not morning/afternoon session attendance. School holidays/weekend closures, late minutes, attendance lock/finalization, correction approval, notifications, exports, attendance percentages and date-range reports remain future work. Teachers explicitly choose school days; weekends are not assumed closed. Current directories/registers use the existing full local record cache; large-school pagination and aggregation need performance work before a broad rollout.

**Suggested Phase 9: release hardening and a controlled pilot.** Establish verified backup/restore for SQLite, PostgreSQL and signing keys; VPS HTTPS/service management; monitoring; signed installers/update handling; and pilot migration that includes confirming legacy placement history. Review daily registers and conflict handling with actual school staff before expanding deployment. Fees and assessment modules remain separate priorities to agree after this pilot.
