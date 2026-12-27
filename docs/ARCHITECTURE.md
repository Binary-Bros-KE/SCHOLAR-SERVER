# Architecture decisions

> **Active direction changed:** Scholar is now a fully online React + Node.js + PostgreSQL application. See [Web 01](WEB-01.md) and the [online migration roadmap](WEB-ROADMAP.md). Offline/Electron decisions below are historical unless explicitly reused as server business rules.

## Local-first writes

The desktop works against its own SQLite database. Internet access must never be required to save an authorized local operation. SQLite belongs in Electron's main process, behind explicit application commands. The renderer has no Node.js, filesystem, or direct SQL access.

A business write and its durable outbox operation must commit atomically. Client-generated UUIDs let devices create records offline. The outbox survives crashes and restarts. Store application data in Electron's user-data directory, separate from code and installed binaries.

## Server authority

The Node.js API owns authentication, school membership checks, validation, authorization, and PostgreSQL transactions. Desktop clients never connect directly to PostgreSQL. Every record, operation, and change cursor is scoped to a school. Client-provided school IDs are not proof of membership.

Phase 3 implements school owners/admins/staff/viewers, scrypt password hashes, eight-hour opaque sessions, 24-hour single-use invitations, and per-school/user device credentials. Active membership is checked on every school operation. Access mutations and audit events share a PostgreSQL transaction. Device authentication additionally requires the signed-in user and matching school. The operator provisions schools through a stdin-based CLI; no public school signup endpoint exists.

A server account may join multiple schools; the current desktop configures one. Staff invitation acceptance authorizes the shared school ID. The desktop adopts that identity through authenticated enrollment and stores credentials with OS encryption. Offline staff access uses a separate bounded authorization grant; online session tokens do not provide offline sign-in.

Phase 4 delivered desktop school adoption and OS-encrypted credential storage. Phase 5 adds a separate Ed25519-signed 72-hour grant bound to the user, school, device and role. The desktop pins the issuer key, starts locked after restart, and uses a salted PIN hash to unlock locally. Observed revocation persists; disconnected revocation takes effect on reconnection or grant expiry. Business reads/writes require unlocked signed authorization at the Electron boundary, while every server write rechecks current membership and device status.

`@scholar/domain` now supplies canonical school payloads, role policy and relational rules independently of storage/UI. SQLite saves each validated school record and its outbox operation atomically. PostgreSQL revalidates references, uniqueness and capacity under the school's sync lock. Rejected domain operations produce durable conflict receipts rather than disappearing. Child records wait for acknowledgement of new parents; conflict correction uses a fresh operation ID and preserves previous work.

## Sync target

Each configured desktop attempts sync immediately and every 20 seconds. This is an attempt interval, not a guarantee of delivery within 20 seconds; connectivity, sleep, backlogs, and conflicts affect convergence. Only one attempt runs at a time. Phase 4 implements HTTP transport, bounded attempts, backoff/jitter and cancellation; unconfigured installations report that state explicitly.

Implemented cycle:

1. Read a bounded batch from the durable local outbox.
2. Send authenticated changes with stable operation IDs and base versions.
3. Server deduplicates operation IDs and commits accepted changes plus its ordered change feed in one transaction.
4. Client marks only explicitly acknowledged operations as delivered.
5. Pull school-scoped changes after a server-issued cursor.
6. Apply records and advance the cursor together in one local transaction.

Delivery is at least once; idempotency makes retries safe. Use server sequence cursors, never device clocks, for ordering. Propagate deletes as tombstones. Retain tombstones and change history until a safe bootstrap/retention policy exists. Attachments need a separate resumable transfer design.

Reject stale base versions and return explicit conflicts initially. Do not silently overwrite competing edits, particularly payments and grades. Conflict resolution depends on domain rules. Unsynced edits must survive incoming updates.

Phase 4 implements request timeouts, cancellation, bounded operations/pages, backoff/jitter, startup/resume/online/manual triggers, registered-device enrollment, token expiry handling and resumable first sync. OS-encrypted desktop credentials stay in the main process. PostgreSQL allocates school cursors under a transaction row lock so cursor order follows commit order. Stable receipts and frozen local requests make uncertain deliveries safe to retry. Explicit conflict resolution archives the original local operations, preserving the distinction between acknowledgements and discarded edits. See `PHASE-4.md` for bounds and unresolved production concerns.

## Initial technology choices

- npm workspaces keep desktop, server, and shared packages in one repository.
- Native JavaScript modules and Node's test runner keep the foundation small. Phase 2 adds TypeScript shared storage declarations and checks them against repository return types; domain expansion can adopt TypeScript incrementally.
- Phase 2 uses built-in `node:sqlite`, verified in Node 24 and Electron 45 development and unpacked Windows builds. No external native addon rebuild is needed. Backup automation remains pending.
- The built-in HTTP server now provides bounded JSON APIs, explicit field validation, auth throttling, and separate process/database health routes. `pg` supplies parameterized PostgreSQL access; transactions use a single checked-out connection.
- Phase 7 uses native ES modules and semantic HTML forms for the green/teal desktop interface. The renderer calls only explicit preload commands; SQLite, credential handling and network transport stay in the main process. Access invalidation clears sensitive UI state; serialized status refreshes preserve in-progress form focus and values.

## Security baseline and limits

Phase 8 stores one daily attendance record per learner/date using deterministic identity, with version conflicts for competing device edits. Dated enrollment placement segments establish historical class eligibility. Legacy placements remain unknown until explicitly confirmed; migrations preserve their original payloads and frozen requests. Attendance settings persist the school timezone, which cannot change after attendance exists. Marks can be voided without physically deleting their record/history. See `PHASE-8.md` for date rules, compatibility and limits.

The scaffold uses context isolation, sandboxing, disabled Node integration, a restrictive content security policy, blocked navigation/new windows, and a narrow preload API. Reference: [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security).

The selected offline duration is 72 hours with PIN unlock. Signing-key backups, school-data encryption policy, audit retention, restore tooling, device/profile recovery and HTTPS/VPS deployment remain release work. App authorization does not protect SQLite files against an OS administrator or another process with the same user's filesystem access.
