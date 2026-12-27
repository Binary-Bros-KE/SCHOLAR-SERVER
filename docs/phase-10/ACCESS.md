# Permissions, identities and offline data

This is the target authorization contract for Phase 11, not the current implementation. `Admin`, `Tutor` and `Student` select a workspace context after authentication. Credentials establish identity; entitlement and permission checks establish what the user may do. Each command uses the selected workspace's grants so a tutor session does not accidentally inherit a separate administrative context.

## Permission representation

Use named actions such as `people.employee.read`, `access.assignment.manage`, `admissions.application.review`, `students.profile.update`, `academics.offering.manage`, `teaching.attendance.mark`, `assessment.result.publish` and `finance.payment.record`. Assign grants through versioned role templates, scoped to institution, campus, department, assigned offering or self. An assignment has validity dates and actor/reason. Export is a separate permission, not implied by read. Future custom roles cannot introduce unknown actions.

For a request: verify membership/device/session or signed offline grant → verify active workspace entitlement → require action grant → resolve authoritative subject scope → apply field projection → enforce workflow state and separation-of-duty rules → perform transaction and audit. Scope follows authoritative relationships, not client-submitted department or student IDs. Multiple grants within one workspace union their allowed scopes; suspension/revocation and workflow restrictions take precedence. Cross-institution access always fails.

## Default action matrix

These are proposed template defaults. All unlisted permissions deny. Scope is I institution, D assigned department/campus, T assigned teaching offerings, S self. Super Admin has I access across modules but must still obey irreversible-action and approval rules. Role assignment is online-only and restricted to authorized administrators; initial templates reserve it to Super Admin.

| Action family | Registrar | Accountant | Reception | Academic admin | Auditor | Tutor | Student |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Employee profile read/update | — | — | — | — | Approved audit projection | Own minimal directory entry | — |
| Employee create/status/manage | — | — | — | — | — | — | — |
| Accounts, roles, devices manage | — | — | — | — | — | Own device/session actions | Own device/session actions |
| Enquiry/application create | D | — | D, intake fields only | — | Read approved audit view | — | — |
| Application review/offer/admit | D | — | — | — | Read approved audit view | — | — |
| Student directory/profile | D, permitted full registrar fields | I, billing identity only | D, minimal lookup | D, academic fields | Approved report projection | T, minimal roster | S, self projection |
| Student lifecycle/register | D | — | Intake correction requests only | D academic overrides, explicit grant | — | — | Own registration request, future |
| Curriculum/offerings manage | Read D | — | — | D | Read approved view | Read T | Published S timetable/catalog |
| Attendance read/mark/correct | Read D; no mark by default | — | — | Read D; correction approval by grant | Read approved view | T, within open marking window | S read |
| Draft assessments/marks | — | — | — | D review/moderate | Approved audit view | T entry/submit | — |
| Approve/publish results | — | — | — | D; cannot approve own submitted work | Read approved view | — | Published S read |
| Student fee statements | — | I | — | — | Approved finance report | — | S read |
| Fee setup/invoice/payment | — | I, action-specific | — | — | — | — | — |
| Refund/reversal approval | — | Separate approver grant; not own request | — | — | — | — | — |
| Export | Explicit registrar export D | Explicit finance export I | — | Explicit academic export D | Explicit report export | — by default | Own permitted statement download |

Employee administration initially belongs to Super Admin; a future People Administrator is a separate explicit template, not an implicit power of Reception or Registrar. Accountants do not see unrelated student health/documents, tutors do not see fee balances, and students do not see peers or unpublished results. Audit access has its own bounded projection and is not blanket school-table read access.

## Account and offline contract

- Online activation, role changes, password recovery, Super Admin recovery and device enrollment require server authority. Record all access administration actions. Use single-use, expiring activation/recovery tokens with stored hashes and generic public responses; define delivery during Phase 11. Development token delivery must never masquerade as production email delivery.
- Retain the selected 72-hour offline window. Grants bind user, institution, device, profile, workspace, permission revision, permitted scopes, policy/protocol version, issue and expiry. Switching to a workspace without a valid matching grant requires online authorization. PIN unlock never extends expiry.
- Distinct account profiles have separate databases, encrypted credential/key material, outboxes and cursors. Lock/sign-out/workspace switch clears in-memory views, dialogs and query caches; shared-process handlers cannot retain the prior account's store. OS account or local administrator compromise remains a distinct threat boundary; SQLite encryption/key management must be reviewed before claiming local confidentiality on shared workstations.
- New profile bootstrap is online and restricted from its first byte. Filter server queries and field projections, including errors, conflicts, counts, documents and exports. Never download a full institution database then hide rows in the renderer.
- Use a server-issued subscription ID and authorization epoch. A cursor is bound to profile/user/workspace/projection/epoch; a cursor from another scope is rejected. Initial snapshot and subsequent changes must share a consistent watermark with catch-up semantics, avoiding gaps during bootstrap.
- On assignment/permission change, stop delivering the old scope, invalidate its epoch and grant, and rebootstrap into a fresh authorized cache. Access loss emits a removal directive or forces reset even when the removed record has not changed. Adding a scope must include historical authorized rows; filtering an old school cursor alone cannot do this.
- Stop and drain sync before store changes. Quarantine pending writes from removed scopes for authorized review; do not silently delete them, replay them under another identity, or return inaccessible server payloads in conflict responses. The quarantine is not readable by the removed user. Accepted operations remain deduplicated by stable identity/device/operation keys.
- A role change while disconnected is unknown until reconnection or grant expiry. On observed denial, lock immediately, cancel active requests, clear sensitive renderer state and block sync. Planned 20-second attempts do not guarantee immediate revocation. Offline revocation exposure is at most the remaining grant window under the stated clock/device assumptions; deliberate OS-level clock manipulation is not solved by renderer checks.
- Exports and cached attachments require separate offline policies. Revoking access cannot recall an exported file. Avoid broad offline exports by default and display actor/time/scope metadata on permitted reports.

## Mandatory adversarial cases

Student A requests Student B by guessed UUID through API, IPC, exports, attachments, count endpoints and conflict resolution: no data returned. Tutor reassigned from offering X to Y loses X even if no X rows changed, receives Y history, and cannot push queued X marks. A Registrar/Tutor identity switches workspace without carrying administrative query permissions into Tutor. Suspended employee restarting offline stays subject to grant expiry and observed-denial rules; a cached valid grant is not described as instantly remotely revocable. Last-active-Super-Admin removal and concurrent removal attempts fail transactionally. Self-promotion, role-template escalation, forged scope IDs, expired grants and legacy unfiltered pull for restricted profiles fail closed.
