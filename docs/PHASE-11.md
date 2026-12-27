# Phase 11 — secure entry and scoped workspaces

Historical handoff: [Phase 12](PHASE-12.md) adds employee/access administration and its online-authorized command path for Super Admin. The read-only description below records the Phase 11 delivery, not the newer employee command capabilities.

Implemented locally for the current foundation entities. This handoff delivers real account/workspace entry and a restricted read model, not the later employee, course, fees or results modules. The full tertiary permission matrix will grow with those modules; existing legacy office permissions are explicitly retained, not silently relabeled as the new role system.

## Working behavior

- Sign-in, offline unlock, activation and recovery occupy the application window without a sidebar or workspace header. Routine sign-in keeps institution/device configuration in a separate expandable setup section. Passwords and handoff tokens are cleared from submitted forms.
- Credentials are verified before workspace discovery. Users enter their sole entitlement or choose among server-authorized Admin, Tutor and Student workspaces. Choosing a button never grants a role. Switching locks the old context, drains scheduled sync and clears renderer data. Selection expires after two minutes and releases the staged password.
- Versioned role templates cover Super Admin, Registrar, Accountant, Reception, Academic Administrator, Auditor, Tutor and Student. Unknown roles deny. New memberships are activated through single-use invitations; new scoped memberships cannot call the legacy institution-wide sync or administration APIs.
- Student projection includes only its explicitly linked student identity, placements, related academic structure and nonvoided daily attendance. Tutor projection includes students currently enrolled in assigned legacy classes and a minimal roster without birth dates, guardian contacts, placement-history payloads or attendance notes. Administrative projections expose only supported actions. Accountant/Reception/Auditor currently receive institution identity and account settings; their operational projections belong to their module phases.
- Each new user/institution/workspace profile has an independent encrypted payload containing credentials, scoped records and PIN metadata. SQLite stores OS-encrypted blobs, including its WAL; there is no plaintext fallback when OS encryption is unavailable. Profile contents are never copied from the legacy office database. Only the most recently selected profile has a restart/unlock entry; selecting another profile requires online sign-in in this version.
- Snapshots are paged in groups of 100, bound to user, institution, device, workspace and access revision, and expire after ten minutes. The server materializes the projected snapshot at one consistent query point. The client stages all pages and replaces the encrypted cache only after complete validation. No partially received dataset becomes visible. Existing 20-second attempts fetch fresh snapshots; this first restricted read protocol uses complete snapshots rather than a differential change stream.
- Reassignment increments authorization revision and invalidates old snapshots even without roster record edits. A fresh snapshot removes old scope and includes newly permitted history. Observed denial clears restricted cached records and locks access. Workspace grants have a distinct signed audience and bind the selected workspace, device/profile, revision, actions and scopes. Offline unlock retains the 72-hour bound and PIN lockout rules.
- Sidebar destinations are grouped, collapsible and compactable. Group/compact preferences are kept per profile. Future modules are not dead menu links. Scoped administrative menus use granted read actions; Tutor and Student have their own study/teaching navigation.

## Compatibility and limits

Migration `005-workspace-access.sql` adds access revisions, an explicit legacy-access flag, workspace assignments, snapshot storage and recovery-token hashes. Existing IDs, frozen outbox requests, conflicts and attendance history are unchanged. Existing office memberships remain legacy until explicitly assigned a scoped role. No automatic staff→Tutor or viewer→Student conversion occurs.

The original office profile is now bound to its first known identity and refuses another identity, including through the old IPC connect path. Existing pending office work is retained in its original store. A second broad legacy office account needs its own OS/application profile; scoped accounts can switch within the new profile system. The old office database remains in its existing storage format; this change does not encrypt that database retroactively.

New scoped workspaces are **read-only** in this delivery, including newly scoped Super Admin. Existing legacy office accounts retain their live admission, academic and attendance commands. There is no new scoped outbox to lose or replay: writes, conflict-resolution commands, exports, arbitrary documents and legacy IPC are blocked in restricted contexts. This deliberately avoids introducing pending restricted writes before command permissions and quarantine are implemented. Tutor marking follows the teaching phase; employee/access administration screens follow Phase 12. Do not claim that restricted-write quarantine, departmental scopes or course-offering access are implemented.

Supported scope IDs currently mean student IDs for Student/Registrar and legacy class IDs for Tutor/Academic Administrator. Department, campus, program and offering scopes require their own entities and migrations in subsequent phases. A scoped Student link is unique per institution. No student identity is claimed merely by matching an email.

OS protection isolates stored data from ordinary file inspection and other OS users. It is not protection from malicious code running as the same OS account, an OS administrator, screenshots or previously exported files. Shared workstations should use institution-managed OS access; stronger independent user-key isolation remains a separate security decision. Disconnected revocation is unknown until a successful online check or grant expiry; 20-second attempts do not promise instant revocation. Broad export and attachment workflows remain unavailable for restricted accounts.

## Activation, access assignment and recovery

These are authenticated administration APIs; account-management screens arrive in Phase 12. Use an institution owner or scoped Super Admin session for workspace invitations/assignments. Current owner protection and self-change refusal preserve an active institution owner. Custom delegated role editors and date-limited assignments remain future work.

| Endpoint | Purpose |
| --- | --- |
| `GET /v1/me/workspaces` | Discover only the signed-in user's active workspace choices |
| `POST /v1/schools/:id/workspace-invitations` | `{email, assignment:{workspace,role,scopeIds}}`; returns one handoff token |
| `PUT /v1/schools/:id/workspace-members/:userId` | Assign a workspace, invalidate access revision and disable legacy access for that member |
| `POST /v1/schools/:id/workspaces/:workspace/device` | Authorize an authenticated user's isolated device/profile |
| `POST /v1/schools/:id/workspaces/:workspace/snapshot` | Start `{}` or continue `{snapshotId,offset}`; requires device headers |
| `POST /v1/auth/accept-invitation` | Single-use account activation; existing password cannot be overwritten |
| `POST /v1/auth/recovery-token` | Authenticated owner-requested recovery for a permitted account, or self-recovery; the token is queued to the account email, never returned to the requester |
| `POST /v1/auth/recover` | Consume `{recoveryToken,password}`, revoke existing sessions/devices and invalidate grants online |

Activation uses **operator handoff**: invitation tokens are delivered once to the authorized operator. Password recovery requested by an owner or institution administrator is delivered only to the account holder through the encrypted account outbox (see [tenant isolation](TENANT-ISOLATION.md)); the requester never sees the token. Tokens are stored only as hashes and omitted from audit payloads. Invitations expire after 24 hours; recovery after 30 minutes. Password change cannot instantly reach offline devices holding valid grants. A user reauthorizing after device revocation receives a new device identity and must set a new offline PIN.

For a locked-out original institution owner, the local database operator can use `recover-owner`. Configure the local server's database connection as for existing administration commands, then provide JSON `{schoolId,email,reason}` on stdin to:

```powershell
npm.cmd run admin --workspace=@scholar/server -- recover-owner
```

The command verifies ownership, audits operator recovery with the supplied reason and prints one short-lived recovery token. Enter that token in Recover access. It requires existing database-operator access; it creates no public recovery bypass or master password. Never place passwords or tokens in command arguments or commit them to a request file.

## Validation

`npm.cmd test` passes 36 focused tests, including workspace field projection and signed grant context/revision/expiry. `npm.cmd run test:server` passes 51 PostgreSQL checks with two opt-in Electron scenarios skipped. `npm.cmd run test:workspaces` separately runs development Electron against real local PostgreSQL, covering two students, multi-workspace Tutor selection, blocked legacy IPC, encrypted cache, live class reassignment, PIN setup and restart. `npm.cmd run test:desktop` covers first-run full-window entry, failed-login feedback, password clearing, compact width, SQLite persistence and restart. Code/TypeScript checks run through `npm.cmd run check`.

Screenshots are retained under `dist/ui-review/phase11-a.png`, `phase11-b.png` and `phase11-tutor.png`; isolated first-run smoke evidence includes `ui-signin.png`. These verify the implemented entry/access slice, not an independent security audit or completed institutional UI review. Windows Electron startup has intermittently timed out; successful subsequent runs do not establish a permanent root-cause fix.

## Next

Phase 12 should implement employee records and the actual access-administration screens over these APIs: invite, activate, assign roles/scopes, suspend and inspect devices. It must add the explicit employee/account link, review all permission templates in context, preserve owner safeguards and show disconnected revocation limits. Before enabling restricted writes, finish command-specific authorization, a durable restricted outbox, access-loss quarantine, approval rules and migration tests. Course-offering scope replaces the explicitly labeled legacy class bridge only when Phase 13/17 entities exist. Installers and VPS work remain deferred.
