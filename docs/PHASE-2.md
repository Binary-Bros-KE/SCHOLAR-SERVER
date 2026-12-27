# Phase 2 — local data foundation

## Delivered

- Built-in SQLite driver verified in Node, Electron development, and a Windows unpacked application.
- Versioned, checksummed migrations with atomic upgrade rollback and downgrade refusal.
- WAL, FULL synchronous commits, foreign keys, a five-second lock timeout, parameterized statements.
- Stable device UUID, one school per installation, school UUID, local revision and reserved server version.
- Atomic school setup/rename and immutable, ordered, durable outbox entries with bounded reads.
- School-scoped sync state with a null initial cursor.
- TypeScript declarations for shared storage contracts, checked against the actual JavaScript repository by `tsc`. Runtime code remains JavaScript.
- Main-frame IPC commands through the sandboxed preload bridge; no SQL or filesystem bridge.

## Use

Run `npm.cmd run dev:desktop`. The status panel reports SQLite readiness and pending changes. The live database is `scholar.sqlite` inside Electron's platform-specific user-data directory. No sample school is created in the normal application profile.

Setup screens are deferred. Developers can call the bridge from renderer DevTools or a future setup screen:

```js
await window.scholar.getSchool();
await window.scholar.initializeSchool('Scholar Academy');
await window.scholar.renameSchool('Scholar School');
await window.scholar.getStatus();
```

Initialize once only. Names must be strings with 1–200 characters after trimming. Staff authentication and permissions are not implemented. This development foundation is not ready for real student or financial records.

## Verification

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:desktop
npm.cmd run test:packaged
```

Syntax/contract checks and ten tests cover server/scheduler behavior and storage: restart persistence, rollback on outbox failure, input validation, migration idempotency, migration rollback/checksum/downgrade protection, and recovery after abrupt process exit.

Desktop checks launch twice against an isolated temporary profile. The first launch writes through the preload bridge; the second verifies the same identity, school and pending operations. The packaged check stages runtime files and dependencies under `dist/`, launches `Scholar.exe`, and asserts `app.isPackaged` is true. It proves unpacked deployment; signing, installers, ASAR packaging and updates remain release work. Smoke profiles/evidence are retained in the system temp directory with the `scholar-smoke-` prefix.

In this managed Windows environment, execution-sandbox AppContainer ACLs prevent Chromium startup. Desktop checks passed outside that execution sandbox with Electron's own renderer sandbox enabled. No `--no-sandbox` flag is used. If Windows reports missing `ALL APPLICATION PACKAGES` read access on the Electron runtime directory, repair that runtime directory's read/execute permissions.

## Boundaries for later phases

The device ID is a local identity, not a registered credential. Choosing a local school name does not authorize cloud access. Phase 3 must design enrollment into an existing cloud school so multiple devices share a server-authorized school identity. Independently initialized schools with matching names must not be silently merged.

Server versions remain zero until sync exists. Multiple offline revisions are retained; Phase 4 must serialize/rebase them against acknowledgements or safely coalesce unsent operations. Subsequent edits cannot assume earlier edits have been accepted. No queue entries are acknowledged or removed yet.

Transport, conflict policies, cursor advancement, tombstones, retention, backup automation, encryption and offline sign-in remain pending. The 20-second scheduler is still unconfigured and does not drain the outbox.

## Suggested next phase

Phase 3: PostgreSQL persistence, authenticated API, school tenancy, users/roles and device registration. Settle how devices join an existing school and how staff sign in offline. One configured school per installation is the current assumption; multiple-school support needs an explicit workflow.
