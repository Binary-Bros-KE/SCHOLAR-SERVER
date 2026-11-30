# Local persistence boundary

Uses Node's built-in `node:sqlite` in Electron's main process. No external native addon or ABI rebuild is required. Node 24 and Electron 45 are the verified runtime baseline. See [Node SQLite documentation](https://nodejs.org/api/sqlite.html).

`openLocalStore(filename)` enables foreign keys, WAL journaling and FULL synchronous commits, applies checksummed migrations atomically, and creates a stable device ID. It exposes school setup/rename/read, bounded pending-outbox reads, status, and close. The renderer never receives SQL or filesystem access.

School/foundation-note writes and outbox entries commit together. A no-op rename creates no extra entry. UUIDs and queue order persist across restart. An installation configures one school and binds to one server origin; mismatched enrollment is rejected. Phase 4 adds frozen outgoing requests, explicit acknowledgements, resumable incoming changes, tombstones, server snapshots and persistent conflicts. Only acknowledged own writes can rebase subsequent unsent revisions. Conflict resolution archives pending operations with a reason instead of fabricating server acknowledgements. See `docs/PHASE-4.md`.

Migrations are contiguous numbered SQL files. Never edit a released migration: add a new file. The runner verifies checksums, refuses newer schemas, and rolls back an entire failed upgrade. This is forward-only migration support, not a downgrade mechanism.

The live database is `app.getPath('userData')/scholar.sqlite`. Do not copy only the main database file while it is open: committed data may reside in WAL. Close the app before a manual backup; online backup/restore tooling is future work.
