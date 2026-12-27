# Phase 6 — interface planning and review

Historical handoff: Phase 7 replaces the fictional preview with live forms. Use [Phase 7](PHASE-7.md) for the current application and checks. The design decisions and acceptance requirements below record the Phase 6 review.

Run `npm.cmd run dev:desktop` to explore the interactive design preview. Everything except **Live app status** uses fictional, in-memory data. No sign-in credentials are collected and no school records are created by this preview. Reload resets it. Production data commands remain available through the existing restricted preload bridge.

## Design direction

Scholar uses a forest sidebar (#103f37), teal actions (#087568), pale mint surfaces, white record panels and amber attention states. Text (#193c34) and secondary text (#5a6f68) sit on light backgrounds. These reusable values live in renderer/styles.css; spacing follows an approximately 4/8px rhythm, panels use 12px corners, and system fonts work without internet or font downloads. The bundled SVG is a provisional vector interpretation of the supplied four-tile education concept, not the original artwork. Confirm the original brand master before producing installer icons.

The desktop layout favors readable record tables and a persistent navigation sidebar. Compact windows stack cards and allow individual tables to scroll horizontally. Use text alongside status color. Controls have visible keyboard focus, native labels, native modal dialogs and disabled permission states. Full screen-reader, high-contrast, zoom and contrast audits are production acceptance work; this phase does not claim accessibility certification.

## Screen map and production bindings

| Screen | Review experience | Production command / requirement |
| --- | --- | --- |
| Overview | School essentials, sample counts, next steps | Derive counts from authorized `listSchoolRecords`; never invent financial/attendance metrics |
| Students | Search by name/admission, profile dialog, admission flow review | `listSchoolRecords('student')`, `getStudentProfile`, `saveSchoolRecord` |
| Academics | Year, terms, classes, setup specifications | Save academicYear/term/class; owner/admin only |
| Guardians | Family list and relationship flow review | Search contacts first, save guardian then studentGuardian separately |
| Enrollment | Placements and transfer/withdrawal specification | Save enrollment with same-year transfer, capacity and date validation |
| Sync center | Local/cloud comparison and simulated explicit choice | `listConflicts`, `resolveConflict`; show actual pending count and last success |
| Setup/sign-in | Flow specification; no credential form | `connectCloud` with server URL, email/password, school ID and device name |
| Locked | Demo PIN form; hides sample record tables | `unlockOffline`; real cached grant required; read role and expiry from status |
| Expired | Requires online renewal; no PIN shortcut | `connectCloud`; retain local records and outbox |
| Live app status | Reads actual storage/access/sync status | `getStatus`; no secrets or school record contents |

The top review controls select owner/admin/staff/viewer and online/offline/conflict/locked/expired/setup scenarios. They are design tools, not authorization controls. Backend authorization remains authoritative. The demo PIN is explicitly fictional and never sent through IPC.

## Primary journeys

1. **Authorize a device:** enter administrator-provided HTTPS server and school ID, sign in online, register device, set 6–12 digit PIN. Show exact offline expiry and explain 72-hour policy. Registration errors stay in context. Membership/invitation management needs additional desktop commands; do not imply that UI exists yet.
2. **Prepare the school:** owner/admin creates an open academic year, terms within that year and active classes with optional capacities. Explain duplicate names, term overlaps and year closing restrictions next to affected fields.
3. **Admit a learner:** collect unique admission number, first/last names and optional birth date; save student locally. Search/create guardian, require phone or email, save relationship. Select open year, active class and enrollment date; save enrollment. Each record is independently durable: show which steps saved and let staff resume an incomplete admission. Cancel after a save cannot imply rolling the entire admission back. The prototype collects names and opens a review of the later steps; it does not implement a complete admission wizard.
4. **Maintain records:** profile shows student, contacts, relationships and enrollment history. Edit and archive require write access. An active enrollment must end before archiving a student/class or closing its year. Keep history visible; do not offer destructive domain deletion.
5. **Work offline:** show “Saved on this device”, pending count, last successful sync and access expiry. Distinguish local save from server acceptance. A valid offline grant allows permitted writes; session expiry may stop sync while the offline grant remains valid. PIN unlock does not renew it. Five failed real attempts lock for five minutes. Known revocation locks access; disconnected revocation can remain unknown until reconnection or expiry.
6. **Resolve a conflict:** show entity, reason and retained local/server versions. Local retry needs permission and may require editing an invalid record first; cloud acceptance may be blocked by dependent local records. Keep the conflict visible until durable resolution, then show pending sync until server confirmation. The preview demonstrates a version comparison only, not all business conflict correction forms.

## Permission and state requirements

Owner/admin can maintain academic structure and school details. Staff can maintain students, guardians, relationships and enrollments. Viewer can read records and choose the cloud conflict version where valid, but cannot write or retain local edits. UI visibility is convenience; IPC enforces actual roles. Do not display records while real local access is locked. A production lock must close profile dialogs, clear sensitive DOM and discard/recover form buffers under an agreed draft policy.

Production screens must cover loading, empty directory, no search results, field validation, duplicate admission, capacity full, missing reference, save failure, partial admission, retry pending, syncing, synced, conflict, auth-required, lockout, expired grant and unavailable status. Preserve submitted form values after errors; focus the error summary and link to fields. Announce save/sync feedback without repeatedly rerendering focused inputs. A 20-second interval is an attempt policy, not a guaranteed completion time; backoff and outages can delay sync.

One desktop profile currently binds one school/account. Do not present shared-computer switching as implemented. Offline database encryption, bulk import, attendance, fees, assessments and reports remain outside this phase.

## Validation and next phase

Verified in this handoff: syntax/contracts, development Electron smoke and packaged Windows Electron smoke all passed. Overview and compact screenshots were visually inspected. Windows required running the Electron checks outside the workspace execution sandbox; Electron's own renderer sandbox stayed enabled.

`npm.cmd run check` checks syntax/contracts. `npm.cmd run test:desktop` and `npm.cmd run test:packaged` exercise the preview as well as existing SQLite restart checks. UI checks cover search, profile modal, viewer restrictions, hidden records while locked, bad/good demo PIN, expired access, conflict choice, HTML escaping, minimum-width overflow and unchanged real outbox. Each smoke profile retains overview/conflict/compact PNG evidence in the printed temporary directory. These are automated behavior checks, not a substitute for keyboard and assistive-technology review.

**Phase 7 should first implement the reviewed core screens against real IPC**: setup/sign-in/PIN, live status/access shell, academics, admission with partial-save recovery, guardian/profile maintenance, enrollment and durable conflict handling. Verify actual offline save/restart and two-device convergence through those forms. Then prioritize additional school modules with the user; attendance is a proposed first module, followed by fees, assessment and reporting according to school needs. Do not begin financial features without agreeing their rules.
