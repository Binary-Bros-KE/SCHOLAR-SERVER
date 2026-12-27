# Phase 4 — offline sync foundation

Scholar now transfers school profiles and foundation notes between independent SQLite installations through the authenticated PostgreSQL API. The 20-second scheduler calls a real sync client once a cloud account is connected. Foundation notes are small development records used to prove edit/delete behavior; school modules follow in Phase 5.

Phase 5 update: school records and signed 72-hour offline staff access are implemented. Connected profiles now restart locked; configure and unlock with a local PIN as described in [Phase 5](PHASE-5.md) before using protected records or conflict commands.

## Delivered behavior

- Atomic server transactions save a record, ordered change entry, operation receipt and audit event together.
- Stable operation UUIDs and request hashes prevent duplicate application after a lost response. Reusing a UUID with different content or from another device is rejected.
- Each school has a locked cursor counter. Cursor allocation follows transaction commit order; devices cannot skip a transaction that commits later. Cursors travel as decimal strings and sort numerically.
- A durable wire request is saved in SQLite before transmission. Retries reuse that exact request, even after app restart or another local edit.
- Queued revisions of the same record advance their base version only after their own earlier operation is acknowledged. Incoming unrelated edits never silently rebase local work.
- Pull pages commit local records and cursor progress together. Downloaded records preserve pending local edits and update a separate server snapshot.
- Stale versions become persistent conflicts. Choosing local or remote is explicit; original queued operations are archived with a resolution reason rather than falsely acknowledged.
- Note deletions create versioned tombstones. The school tenant/profile cannot be deleted through sync.
- Sessions, school membership, device ownership/credentials, and record write permissions are checked on every sync request. Viewers can pull; staff can write notes; owners/admins can also change the school profile.
- Timeouts, bounded work, retry backoff/jitter, cancellation, startup/resume/online triggers, and manual sync are implemented.
- Electron stores bearer/device credentials using OS encryption in its main process. Passwords are never persisted and credentials are not returned through the preload bridge.

## Connect an installation

Start the PostgreSQL-backed server and provision the school/owner as described in [Phase 3](PHASE-3.md). Existing server databases upgrade automatically. Both Phase 2 SQLite schemas and Phase 3 PostgreSQL schemas have forward migrations; released migration files remain unchanged.

Run `npm.cmd run dev:desktop`. Setup and conflict screens are still planned for the UI phase. Until then, these development commands are available from renderer DevTools (`Ctrl+Shift+I`):

```js
await window.scholar.connectCloud({
  serverUrl: 'http://127.0.0.1:3000',
  email: 'owner@example.test',
  password: '<your owner password>',
  schoolId: '<authorized school UUID>',
  deviceName: 'School office laptop',
});
await window.scholar.syncNow();
await window.scholar.getStatus();
```

`schoolId` may be omitted when the account has exactly one active school membership. Non-local server URLs require HTTPS. Credentials inside URLs, non-root URL paths, query strings, redirects and plaintext non-local HTTP are rejected. Development commands entered in DevTools may remain in its history; account screens will replace this setup path.

A fresh installation adopts the authorized school UUID and downloads the initial school profile without creating a duplicate local profile operation. An existing local school can enroll only under that same UUID. Provision its existing local UUID on the server deliberately as the operator. If its initial profile matches the server seed, the first local operation is acknowledged safely and later revisions continue. Different content produces a conflict for review.

An installation already bound to another school or server origin refuses enrollment, preserving its data and pending work. This phase does not merge schools, reset profiles, or move unsynced work between servers. A separate profile or a future explicit migration workflow is required.

Re-signing in registers the stable device UUID or rotates an existing active credential belonging to the same account. This recovers a lost registration response/credential file without replacing another user's device. Revoked devices cannot use this recovery path. The server audits credential rotation.

Credentials are written to `cloud-credentials.bin` next to `scholar.sqlite` in Electron's user-data directory. Windows uses DPAPI; other platforms depend on their available OS secret store. Scholar rejects unavailable encryption and Linux's `basic_text` fallback. See [Electron safeStorage documentation](https://www.electronjs.org/docs/latest/api/safe-storage). The SQLite school data itself is not encrypted in this phase.

## Exercise offline edits and deletions

After connecting two installations to the same school:

```js
const note = await window.scholar.saveNote('Created without internet');
await window.scholar.saveNote('Edited while disconnected', note.entityId);
// Reconnect; the normal scheduler attempts sync, or trigger it explicitly:
await window.scholar.syncNow();
await window.scholar.listNotes();
await window.scholar.deleteNote(note.entityId);
```

Writes go to SQLite immediately, including the durable outbox. They do not wait for HTTP. The other installation receives changes on its next successful sync attempt. Known viewer/staff role restrictions are also checked by the Electron bridge; the server remains authoritative when cached permissions are stale.

## Resolve a conflict

```js
const conflicts = await window.scholar.listConflicts();
// Inspect each conflict's local record and latest known remote record first.
await window.scholar.resolveConflict(conflicts[0].operationId, 'local');
// Or select 'remote' to accept the server record, including a tombstone.
```

Local resolution preserves the latest local content, archives the old pending chain, and creates a new operation against the latest known server version. A newer competing server edit can conflict again. Remote resolution archives the pending chain and applies the server snapshot. Other independent records continue syncing while a record is blocked by a conflict. Pulling a newer server snapshot does not overwrite the local content awaiting resolution.

## Sync protocol and bounds

All routes require an active bearer session and `X-Scholar-Device-Id` / `X-Scholar-Device-Token` headers.

| Method | Path | Contract |
| --- | --- | --- |
| POST | `/v1/schools/:schoolId/sync/push` | `{ protocolVersion: 1, change }` → `{ protocolVersion, operationId, outcome, record }` |
| GET | `/v1/schools/:schoolId/sync/pull?after=0&limit=100` | Ordered changes, `nextCursor`, `hasMore`, protocol version |
| POST | `/v1/schools/:schoolId/devices/:deviceId/credential` | Rotate the signed-in user's active device credential; returns its replacement once |

The wire change includes operation/school/device/entity IDs, entity type, operation, base server version, local revision and payload. Initial record version is zero before creation; accepted writes increment it. Supported types are `school` with `{ name }` and `note` with `{ text }`; delete requires a null payload and is valid only for notes. Arbitrary record types and extra fields are rejected.

One attempt sends at most 25 individual operations and pulls at most five pages of 100 entries. Remaining backlog returns `pending` and resumes on another attempt. Each request has a ten-second timeout and a 1 MiB response limit. HTTP/server failure leaves pending work durable. Repeated failures back off from approximately 20 seconds up to five minutes plus bounded jitter. Manual retry/resume/reconnect hints can bypass the delay; only one attempt runs at a time. Shutdown cancels and drains active work before closing SQLite.

Status meanings: `not-configured`, `syncing`, `pending`, `conflicts`, `retry-pending`, `auth-required`, `synced`, or `stopped`. Only a completed pull with no pending operations or conflicts records sync success. Delivery within 20 seconds is not guaranteed when offline, asleep, backlogged, or blocked by authorization/conflicts.

Eight-hour online session expiry or observed access revocation changes status to `auth-required` and preserves all queued edits. Sign in again to retry. Disconnecting clears saved credentials and revokes the online session when reachable; it preserves the school binding, local data, and outbox. Remote session expiry still applies when disconnect occurs offline.

## Verification

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:server
npm.cmd run test:sync-desktop
npm.cmd run test:desktop
npm.cmd run test:packaged
```

The standard tests cover scheduler timing/backoff/cancellation, HTTP timeout/size limits, SQLite migration compatibility, malformed acknowledgements/pages, atomic local writes, and restart/crash recovery. PostgreSQL integration checks use disposable local clusters and independent real SQLite files, including lost responses, competing edits, tombstones, duplicate/concurrent requests, pagination beyond cursor 9, pull rollback, server rollback, school/device/role isolation, expired sessions, enrollment mismatch and recovery after revocation.

`test:server` skips the optional Electron subcase so server CI does not need a desktop. `test:sync-desktop` enables it and stages an unpacked Windows application. Both development Electron and packaged Scholar run two profiles, exchange a note through the real IPC/HTTP/PostgreSQL path, then reopen the first profile to prove convergence and OS-encrypted credential restoration. Test accounts/databases/profiles are isolated from real school data and the VPS. Unpacked smoke builds under `dist/` are unsigned development artifacts. Managed Windows tests require execution outside the execution sandbox; Electron renderer sandboxing stays enabled.

Phase 4 handoff verification passed: syntax/contract checks, all 17 standard tests, all 12 Phase 3 PostgreSQL cases, all 15 Phase 4 database/HTTP cases, the additional configured Electron/packaged sync case, and both unconfigured desktop restart checks. The configured test verifies actual encrypted credential files and successful restoration after restarting the first device.

## Current limits and next phase

Staff login/unlock screens, bounded offline staff authorization grants, password reset, automatic refresh, device recovery after revocation, attachment sync, retention/compaction, backup/restore tooling and production deployment remain later work. Low-level local storage commands are a development foundation; local staff security is not complete until the offline authorization policy and user workflows are implemented. This phase keeps receipts, tombstones, conflict archives and change history without pruning so retries and bootstrap cannot lose required history.

Next is Phase 5: agree the first real school workflow, then build school setup, academic structure, students, guardians and enrollment as an offline-capable vertical slice. Decide local staff unlock and offline authorization duration before enabling staff use. Add domain-specific permissions and conflict rules to the proven sync transport; plan final navigation and the green/teal interface in Phase 6.
