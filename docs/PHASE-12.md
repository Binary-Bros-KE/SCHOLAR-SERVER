# Phase 12 — employees and access administration

Implemented locally: employee directory and dedicated profiles, employee departments/job titles, employment history, explicit account linking, invitation activation, workspace role/scope assignment, account suspension/restoration and device/institution-session revocation. Entry points appear under **People & access → Employees / Departments** for the original institution owner and scoped Admin Super Admin. Other roles are denied in both IPC and server APIs.

## Employee workflow

1. Add an employee department. These are organizational units for employment records; they are not automatically the academic departments, campuses or programs planned for Phase 13.
2. Create an employee draft with an institution-unique employee number, names and optional contact details. Choose a department, position/job title and start date before activating employment.
3. Open the dedicated profile. **Overview** edits details; **Employment** controls dated activation, suspension, reinstatement, ending and rehire; **Access** links accounts/invitations/roles; **Devices** manages device and institution-session access; **Activity** shows employment snapshots and access audit events.
4. Activate employment, then invite a new institution member or explicitly select an existing member. Existing-account lookup supports name/email search. Matching the contact email never links a login automatically. One employee record per linked institution membership is enforced.
5. An invitation contains one Admin or Tutor role and explicit scopes. The employee uses **Activate invited account** on the full-window entry screen. Acceptance creates the membership/assignment and links the employee atomically. A draft, suspended or ended employee cannot activate an old invitation. Existing institution members use explicit linking instead of a replacement password/invitation flow.
6. Assign additional employee workspaces after activation. A person can hold Admin and Tutor access. Available administrative templates are Super Admin, Registrar/Admissions, Accountant, Reception, Academic Administrator and Auditor. Student access is managed separately from employee role assignment.

Employee numbers are unique ignoring case. Server commands validate required fields, date ranges, referenced departments, employee status and expected version. A stale form retains entered values and requires a refreshed profile before resubmission. Existing active status cannot be reached without the required employment fields. Status transitions cannot be future-dated. Ending employment records an end date. Rehire starts a new dated employment episode after the previous end, retaining the earlier employment snapshot; it does not restore prior roles or account access.

## Access behavior

| Action | Result |
| --- | --- |
| Suspend institution account | Membership becomes inactive; registered devices and invitations issued by that member are revoked. All that membership's workspaces are blocked online. Employment history remains. |
| Restore institution account | Requires active employment and explicit confirmation. Previously revoked devices stay revoked; signed-in users must reauthorize. |
| Suspend/end employment | Removes Admin/Tutor assignments, disables legacy office access and revokes devices/pending invitations. A separately authorized Student workspace can keep the membership active, but requires device reauthorization. |
| Reinstate/rehire employment | Changes employment only. Account restoration and role assignment require separate commands. |
| Set/remove role | Validates role/workspace pairing and scope IDs; increments access revision and invalidates scoped snapshots. Setting a scoped role disables that account's legacy office access. |
| Revoke device | Revokes the specified device only for the selected employee/institution. It cannot revoke another employee's device by guessed ID. |
| Revoke institution session | Blocks that session at this institution. Global login sessions and other institution memberships are not automatically revoked. Only sessions previously used at this institution are listed. |

Self access changes and changes affecting the original institution owner are refused. The protected original owner remains an administrative recovery anchor; ownership transfer is not implemented. Super Admin authority in the new workspace requires an Admin-bound device, not merely a Tutor device belonging to someone who also has an Admin entitlement. Legacy office accounts retain their earlier permissions; this phase does not silently migrate all historical memberships to scoped roles.

Current role scopes use student IDs for Registrar and existing class IDs for Tutor/Academic Administrator. Other administrative templates have no record-scope selections. The selector disables incompatible choices. Course offerings and department/campus permission scopes still require their academic domain work; an employee department assignment does not itself grant academic access. Tutor course assignments, timetables, payroll, qualifications/documents and salary/bank details are outside this delivery.

## Offline behavior and confirmation

Employee administration changes require an online server transaction. They are not put into the general school-record sync outbox and are not described as saved offline. Authorized users can view recently opened directory pages and profiles from an OS-encrypted cache after offline PIN restart. Cached views show their timestamp; mutations fail offline. Directory reads are paged at 100 employees and support server-side search. Account lookup returns up to 50 matching members; device/session/activity lists show the latest 100, and invitation history the latest 30.

Scoped caches belong to the selected user/institution/workspace profile; original-office caches are also OS-encrypted and identity-bound. Cache entries are cleared on successful mutations, observed denial and relevant scoped permission changes. Lock/switch clears renderer people data and dialogs. Cache protection inherits Phase 11's OS-account threat boundary; it is not protection against code running under the same OS user or an OS administrator.

A disconnected device cannot know about revocation instantly. Its previously issued offline grant can remain usable until reconnection or the remaining 72-hour window ends. Screens state this limit. No revocation control promises that the next 20-second attempt will succeed during an outage.

## Integrity and tokens

Migration `006-employees.sql` adds employee departments, employees, append-only employee events, explicit invitation-to-employee links, idempotency receipts, workspace-bound devices and institution-session tracking. Existing school data, attendance, frozen outbox requests, identity IDs and conflicts are retained. Older scoped devices without a workspace binding must sign in online to reauthorize their profile; their data is not reset.

Every mutation uses a client operation UUID and canonical request hash. Exact retries return the prior result; reusing an operation ID for another payload is refused. Employee updates/access changes use an expected employee version. Mutations, history, receipt and audit writes share a transaction; audit failure rolls everything back. Duplicate employee numbers are rejected even when submitted concurrently.

Activation tokens are single-use operator handoff secrets, valid for 24 hours. The UI initially masks the token and clears it from the dialog on closing. Tokens are stored only as hashes, never in audit details or idempotency receipts. A lost invitation response therefore cannot retrieve the plaintext token through a retry: refresh and issue a new invitation, which revokes the previous pending one. There is no pretend email delivery.

If a network response is lost, a command may already have committed. Retry the unchanged open form to use its operation ID, or refresh to inspect authoritative state. Forms are not a durable offline draft queue; closing an unsaved form discards its entries. Offline employee draft capture and restricted write quarantine remain future work rather than an undocumented background retry.

## API and local checks

| Endpoint | Purpose |
| --- | --- |
| `GET /v1/schools/:id/people?search=&after=` | Paged employee directory and department choices |
| `GET /v1/schools/:id/people/employees/:employeeId` | Profile, linked account, workspace assignments, devices, institution sessions and history |
| `GET /v1/schools/:id/people/accounts?search=` | Explicit existing-member lookup |
| `POST /v1/schools/:id/people/commands` | Validated `{operationId,action,subjectId,input}` command |

The restricted preload bridge builds these routes from a fixed action list. It exposes no arbitrary URL, credential, SQL or token-store access. New scoped Super Admin requests carry an Admin-bound device identity; other workspace contexts cannot borrow its permissions.

Validation commands:

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:server
npm.cmd run test:people
npm.cmd run test:workspaces
```

The focused employee suite covers creation/retry, concurrent duplicates, stale edits, invitation activation/linking, scope-context denial, employment suspension/reinstatement/rehire, protected owner/self access, cross-institution isolation, audit rollback, invalidated pending invitations and separate Student-access retention. The Electron scenario exercises real forms, invitation handoff/activation, role assignment, device/session revocation, employment suspension, history and cached profile access after restarting with the local server stopped. Workspace checks verify Tutor/Student cannot call the employee bridge. Screenshots are retained in `dist/ui-review/phase12-people-access.png`, `phase12-people-history.png` and `phase12-people-offline.png`.

Verified: code/TypeScript checks passed; 36 focused tests passed; the PostgreSQL suite passed 60 checks with three opt-in Electron scenarios skipped; the dedicated people run passed all 10 checks including development Electron and offline restart. The existing packaged smoke scenario was not run because release/package preparation remains deferred.

No installer/package build or VPS modification is part of this phase. These are development acceptance checks, not an independent security audit or complete institutional HR product.

## Next phase

**Phase 13 — tertiary academic structure:** programs/awards, curriculum versions, certificate/diploma semester models, units, intakes/cohorts and course offerings. Reconcile employee organizational departments with academic departments explicitly. Preserve existing years/classes/enrollment and daily attendance; do not infer programs or course units from class names. These entities must exist before replacing the legacy class-based Tutor scope with real teaching assignments.
