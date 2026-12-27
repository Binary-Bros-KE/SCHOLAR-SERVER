# Decisions, worked examples and implementation gates

## Confirmed choices

User-confirmed: Electron/SQLite local application; Node/PostgreSQL server; attempt cloud sync every 20 seconds; green/teal identity; flexible academic structure; 72-hour offline access; existing daily Present/Absent/Late/Excused attendance; Africa/Nairobi timezone. Phase 10 worked examples use **certificate/diploma programs with semesters** and **KES**. Admin, Tutor and Student workspaces are required, with differentiated administrative roles and a full-window login outside the application layout. Releases and VPS work remain deferred.

## Proposed defaults and decision gates

| Policy | Proposed design / unresolved question | Must settle before |
| --- | --- | --- |
| Structure | One institution, optional campuses/departments, semester examples; certificate/diploma award types; flexible period labels | Phase 13 migrations |
| Identity | Verified email for initial sign-in; institutional student/employee ID aliases later; no automatic email-to-student linking | Phase 11 account contract |
| Recovery/activation | Single-use server token, audited activation/recovery; local development delivery explicitly distinguished from production channel; Super Admin recovery procedure | Phase 11 completion |
| Role scope | Templates and action defaults in ACCESS.md; employee administration initially Super Admin; confirm departmental responsibility boundaries | Phase 11 authorization implementation |
| Offline confidential storage | Per-user profiles with protected key material; decide encryption implementation, shared-OS-user policy and supported threat boundary | Phase 11 restricted-profile acceptance |
| Teaching scope | Active dated assignment controls offering access; historical retention available only through explicit reporting grant | Phase 11 scope contract, expanded Phase 17 |
| Academic rules | Program lengths, semester count, credit system, pass marks, prerequisites, simultaneous programs and repeat rules remain configurable but unspecified | Phases 13/15/18 respectively |
| Admission | Server-confirmed conversion and final numbering; offline drafts/provisional references; required documents, offer conditions and approvers require institution input | Phase 14 |
| Finance | KES example/initial scope; explicit fee schedules, installment rules, approval thresholds, sponsor obligations and clearance policy remain unconfirmed | Phase 16 |
| Retention | Institution defines records/document retention and export handling; no arbitrary deletion schedule | Attachments and production data onboarding |

These are visible decision gates, not claims of institutional approval. Academic/finance details do not block defining identity and navigation, but security policy must be settled before restricted accounts are enabled. Do not invent grading scales, mandatory payment gates or curriculum rules from a generic school template.

## Worked example A — One employee, two workspaces

Fictional **Amina Otieno**, employee EMP-0042, works in Computing and teaches an assigned diploma offering. Super Admin creates the employee, activates employment and invites a linked identity. Registrar permissions scoped to Computing grant Admin access; a Tutor assignment grants Tutor access to `ICT101 / Semester 1 / Section A`.

After verified sign-in, Amina chooses Admin or Tutor. Admin shows authorized admissions/student administration categories. Tutor shows only assigned offerings, rosters, attendance and assessment entry. Tutor mode cannot fetch Computing's full admission documents, despite Amina's separate Admin entitlement. Switching contexts drains sync, clears forms and opens the correct profile/subscription.

When the teaching assignment moves to Section B, a new authorization epoch removes Section A and bootstraps B history. An unsent A attendance correction is quarantined for authorized review. Ending employment suspends employee workspaces and active sessions online, preserves historic attribution and flags reassignment tasks. A disconnected device cannot learn this immediately; its existing grant expires within the agreed remaining window. No screen claims otherwise.

Acceptance examples: direct IPC reading an unassigned offering fails; switching to Tutor cannot replay an Admin request; concurrent last-Super-Admin removals cannot both succeed; restarting into another account cannot expose Amina's profile or pending operations.

## Worked example B — Diploma learner through completion

Fictional **Brian Mwangi** applies for Diploma in Information Technology, January intake. For demonstration only, assume two semesters in the first example year; actual duration and curriculum remain institution-configured. Reception saves the draft offline with a provisional reference. Online submission and review verify required documents, offer conditions and duplicate identity candidates. Registrar confirms admission once; a retry returns the same student/conversion rather than a second admission number.

Brian's student identity links to a program registration pinned to its approved curriculum version. Semester 1 course registrations select real offerings. A tutor receives Brian's minimal roster fields only through an assigned offering. A posted KES 30,000 charge and a confirmed KES 12,000 payment yield KES 18,000 outstanding. Brian sees his own statement and published results; another student's UUID cannot reveal their statement, profile or existence through differently worded errors.

If Brian defers Semester 2, the dated program episode records the deferral. Resumption uses the appropriate intake/period without changing the old result or attendance. A repeat unit is a new attempt. Program completion follows approved academic rules and any explicitly agreed clearance requirement; no automatic completion simply because fees are paid. Student self-service remains restricted to Brian's linked identity throughout.

## Phase 11 implementation sequence

1. Define versioned permission/action/scope contracts, workspace context, account/person linkage and authorization test fixtures. Resolve recovery delivery and local confidentiality decisions above. Keep richer academic modules as later phases.
2. Add server-authoritative membership entitlements, role assignments, revision/epoch invalidation and scoped query projections. Protect last Super Admin, role delegation and account recovery. Preserve legacy accounts through an explicit reviewed compatibility policy.
3. Implement scoped snapshot/change delivery with authorization-bound cursors, removal/reset behavior and restricted conflict/error projections. Test two students and two independently assigned tutors before exposing new workspaces.
4. Implement isolated profile/key/store ownership and switching; cancellation, pending-write quarantine, access loss, expiry and restart must fail closed. Migrate legacy profiles without destroying queued work.
5. Replace entry rendering with full-window setup/sign-in/unlock and verified workspace selection. Add categorized permission-aware navigation for implemented destinations; future modules stay out of the live menu.
6. Validate end-to-end locally: real activation/sign-in, three test identities/workspaces, role denial via direct commands, offline unlock/restart, scope change, legacy upgrade, stale response cancellation, keyboard/zoom layouts and the account-isolation scenarios below. Record evidence and remaining limits before Phase 12.

| Scenario | Required evidence |
| --- | --- |
| Student A guesses Student B's record/document/payment ID | API, IPC, sync, counts, exports and error responses disclose no forbidden payload |
| Tutor loses offering with no new roster edits | Scope reset/removal removes old data; pending correction quarantined; new offering historical data appears |
| User switches workspace during sync/form submit | Old requests canceled or safely completed in their original profile; no cross-profile write/credential/cache reuse |
| Grant expires or observed suspension arrives | UI closes sensitive views; API/IPC deny; restart/PIN cannot extend grant |
| Account has legacy broad roles | No automatic viewer→student or staff→tutor mapping; reviewed migration preserves IDs/outbox and refuses unsupported restricted clients |
| Activation/recovery token reused or account suspended | No new unauthorized session, no secret token in audit/log output |
| New student profile initial sync | No institution-wide download, no draft marks or other student contact/financial rows, even transiently |
| Full-window entry and grouped navigation | No shell before authorization; only allowed destinations; keyboard/zoom and failure-state screenshots reviewed |

## Handoff and limits

Phase 10 delivers five linked specification documents plus this index, a domain diagram, concrete command/state rules, account/action matrix, representative screen wireframes, two worked institutional journeys, a compatibility map and Phase 11 acceptance criteria. Runtime features remain those of the existing foundation; no Tutor/Student portal, employee administration or finance implementation is claimed.

Development verification on 13 November 2026: `npm.cmd run test:desktop` passed first-run UI, failed sign-in feedback, SQLite writes, restart, identity, outbox and IPC. Evidence is in `C:\Users\Nyongesa\AppData\Local\Temp\scholar-smoke-vtLr0P`. No installer or packaged build was created. The earlier startup timeout did not reproduce in this run; its root cause remains unconfirmed. Source inspection places the earlier logged smoke marker after Electron readiness/profile locking and before store/cloud setup/window creation. This successful rerun verifies the current development startup path; it does not establish that intermittent timeouts are permanently fixed.

Suggested next phase: **Phase 11 — secure identity, scoped access and the full-window entry experience**. Complete its security and migration checks before starting employee administration in Phase 12. No installer or VPS work is required for this handoff.
