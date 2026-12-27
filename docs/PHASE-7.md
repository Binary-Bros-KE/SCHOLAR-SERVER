# Phase 7 — live core workflows

Scholar now opens the real application instead of the Phase 6 fictional preview. Run `npm.cmd run dev:desktop`. Sign-in requires a running Scholar API and a provisioned account; use [Phase 3](PHASE-3.md) for server setup and account provisioning. No sample records are inserted into a real school profile.

## Working screens

| Area | Behavior |
| --- | --- |
| Device access | Online sign-in/device registration, optional school ID for a single-school account, real PIN setup/confirmation, offline unlock, lockout feedback, authorization expiry and online renewal |
| Overview | Counts from actual local records, open year, admissions missing guardian links or active placement, navigation into working modules |
| Academic structure | Create/edit years, terms and classes, capacity, open/closed and active/archive state; fixed year references on existing terms/classes |
| Students | Search name/admission number, include archived records, create/edit student and birth date, reopen student profiles |
| Guardians | Search name/phone/email, create/edit/archive contacts, link existing guardian or create one from a student profile, edit/deactivate relationships |
| Enrollment | Add placement, transfer to another class in the same year, withdraw/complete with end date, preserve history |
| Sync center | Actual pending count, transport state, last success, durable conflicts, retained local/cloud payload comparison, correct local record, retry latest local version or accept cloud version |
| Settings | School name, current role, PIN management, online renewal, explicit sign-out retaining local records and binding |

Owner/admin maintain school and academics. Staff maintain student/family/enrollment records. Viewer sees read-only controls, with cloud-version conflict acceptance where the repository permits it. These UI controls reflect authorization; main-process IPC and the server independently enforce it.

## Admission and recovery

1. Prepare an open academic year and classes, with terms as required by the school.
2. Open Students → Admit student. Save identity and admission number. This commits the student and its outbox operation to SQLite.
3. In the profile, link an existing guardian or create a guardian and then save the relationship. The guardian directory can be searched first to avoid duplicate contacts. Native reference selectors support keyboard selection; large-directory autocomplete/pagination is later work.
4. Add enrollment: choose year, class and enrollment date. The class selector follows the selected year. Existing enrollment fixes student/year; editing its class performs a transfer. Withdrawal/completion requires an end date.

Each record save is independently durable. If the app closes after step 2 or 3, reopen the saved student and continue. The directory identifies missing guardian/active placement; it does not infer whether a withdrawn learner should be enrolled again. A guardian saved before a failed relationship remains available to link later. Unsaved form buffers are not durable drafts. Cancel/Escape prompts before discarding edited modal forms; previously saved records are retained. Access lock deliberately clears unsaved buffers and displayed student data.

## Offline, locking and error behavior

No school record is loaded until the local grant is unlocked. The renderer clears its record cache, profile dialogs and form content on explicit lock and OS lock/suspend notifications. Status polling detects expiry, observed revocation and role changes, closes invalid forms and refreshes access controls. Polling is every two seconds; it does not renew authorization itself. Epoch checks reject late data responses after a lock, and refreshes are serialized to keep background status work from replacing active form inputs.

Online sign-in grants the existing 72-hour offline window. Set a 6–12 digit PIN while connected to unlock after restart. Five incorrect PINs cause the persisted five-minute lockout. The screen shows expiry/lockout times in the device's local timezone. Offline unlock never extends the window. Cloud session expiry can require sign-in while a valid offline grant still allows local work. Passwords and PINs are cleared from form controls after submission. Tokens and signing keys remain in the main process.

Record forms call the existing validated storage commands. Errors keep entered record values; common duplicate/date/contact/capacity/reference errors have readable messages, an error summary, and field markers where applicable. Submitted forms block duplicate submission. Archives remain subject to active-enrollment/relationship rules. Physical domain deletion is not offered.

Editing an existing domain record also sends its original version/local revision. Main-process IPC compares it immediately before the synchronous save. A record changed while the form was open is refused as a stale form; entered values remain for review, and the user must reopen the newer record before editing again. This prevents a background pull from silently rebasing an older whole-form payload over newer data.

A successful local save is explicitly separate from cloud acceptance. Sync attempts use the existing 20-second schedule, timeout and retry backoff; “Sync now” and restored connectivity can request another attempt. Conflicts remain visible until explicitly resolved. Correct a rejected record before retrying its latest local version. Accepting the cloud snapshot may be refused where local dependent records would be lost. Conflict comparison currently displays exact payload fields as formatted JSON; richer field-by-field presentation is a later refinement.

## Verification

Checks used for this handoff:

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:desktop
npm.cmd run test:packaged
npm.cmd run test:sync-desktop
```

The 26 standard tests cover storage, domain rules, offline grants/PINs and scheduling. Unconfigured development/packaged smoke tests check first-run access boundaries, failed connection feedback, password clearing, minimum-width overflow and SQLite restart preservation. The real PostgreSQL/Electron suite creates a full admission through the actual forms while network requests are deliberately unavailable; reopens a partially saved student; links family contacts; transfers and withdraws enrollment; rejects a duplicate without losing form values; synchronizes to a second profile; resolves a real competing edit through the sync UI; and checks viewer UI/IPC restrictions. Restart exercises wrong/correct PINs and the returning second-device edit. A subprocess-only clock shift tests expiry while the workspace is open. No VPS or real school data is touched.

The configured suite runs both development Electron and an unsigned unpacked Windows application. Overview, sync and conflict screenshots are copied to `dist/ui-review/` before isolated database profiles are cleaned up. Windows requires these Electron checks outside the workspace execution sandbox; Electron's own renderer sandbox remains enabled. This is not a signed installer or production release.

Handoff results: syntax/contracts passed; all 26 standard tests passed; development and packaged first-run/restart checks passed; the PostgreSQL/Electron suite reported 17 passing tests, including stale-form rejection and post-sign-out protection for legacy school/note commands. The retained overview and conflict screenshots were visually inspected. Bound profiles require authorization even after credentials have been removed; signing out does not reopen the older foundation commands.

## Limits and next phase

Shared-computer account/profile switching, account/PIN recovery, bulk import, encrypted school database files, full accessibility audit, large-data pagination, installers/updates, VPS HTTPS and backup/restore operations remain later work. Accounts and schools are provisioned administratively; there is no public school-registration or membership-management screen. Attendance, financial and assessment modules are not included in this core-screen phase.

The user selected **Attendance** as the next module. Phase 8 should establish daily class registers from enrollment, agree present/absent/late/excused statuses and school-day/timezone rules, save attendance offline, and explicitly resolve two-device corrections to the same learner/day. First confirm how transfers/withdrawals affect historical registers: the present enrollment model updates class in place, so historical class placement must be designed before claiming accurate backdated registers. Then implement and verify the attendance schema, shared validation, SQLite/PostgreSQL migrations, sync and screens together. Release/VPS work follows the agreed modules and pilot acceptance.
