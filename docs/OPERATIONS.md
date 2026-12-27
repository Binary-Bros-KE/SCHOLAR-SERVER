# Scholar local operations runbook

## Health and configuration

Run `npm.cmd run dev` from SERVER for the API, from REACT for the institution application, and from ADMIN for the control panel. Run `npm.cmd run dev:db` from SERVER for the local database helper. Unless stated otherwise, all database/tool commands below run from SERVER. Each app installs its own dependencies. `/health` is process liveness; `/ready` is database readiness. Both can be checked without revealing database configuration. A successful readiness response is not a complete business-integrity or backup check.

Keep database URLs and passwords in private environment configuration. Do not paste them into chat, shell arguments, logs or committed files. Production origin/cookie/proxy configuration is validated by `SERVER/src/config.js`; development Vite is not a production server. Continue using the web-only API entry point so preserved legacy device/sync APIs are not exposed to the new client.

## PostgreSQL client tools

The embedded local SERVER development database package does not include pg_dump/pg_restore. Use compatible PostgreSQL client tools from the [official Windows download route](https://www.postgresql.org/download/windows/) / [EDB binary archives](https://productsdl.enterprisedb.com/download-postgresql-binaries). Set `PG_BIN` privately to the directory containing the executables, or put them on PATH. On Windows, the scripts also recognize the ignored `data/pg-tools` directory. No system service is installed by these scripts.

```powershell
npm.cmd run db:preflight
```

Preflight checks both executable versions before backup/drill work. The tested tools/server use PostgreSQL major version 17. Review version compatibility when upgrading.

## Create a backup

Ensure the parent directory exists, then choose a new directory for each backup:

```powershell
New-Item -ItemType Directory -Path data/backups -Force
npm.cmd run db:backup -- data/backups/backup-2026-11-14
```

The command loads the ignored server environment when present. `DATABASE_URL` identifies the source. It passes connection credentials through the child process environment, not command arguments, and suppresses raw tool diagnostics to avoid credential disclosure. It refuses an existing output directory, creates `database.dump` and writes `manifest.json` only after successful dump completion. A leftover `.partial` archive or an archive without a valid manifest is not a successful backup.

The archive uses PostgreSQL's custom format. [pg_dump provides a consistent single-database backup](https://www.postgresql.org/docs/17/app-pgdump.html), including application tables, constraints, triggers and sequence values. This does not capture cluster roles/passwords, tablespaces, PostgreSQL configuration, environment secrets, TLS keys, external file storage or an entire VPS. Recreate required database roles/privileges separately; archives deliberately omit ownership and ACL restoration.

Keep backups outside source control. Files are created with restrictive Unix modes, but Windows access must also be protected with appropriate directory ACLs. Encrypt verified backups before off-machine retention. Establish an agreed schedule, retention period, encryption-key recovery and alert for failed/missing backups before production. No scheduler or retention deletion runs automatically.

Since Web 12, separately preserve `ACCOUNT_SECURITY_KEY_FILE` (local default `SERVER/data/account-security.key`). PostgreSQL archives contain encrypted MFA/outbox data but **not** this file. Restore the matching original key before starting the API; a missing/wrong key is rejected when encrypted data exists. Protect its backup separately and validate restored MFA/message decryption as part of a full recovery rehearsal. See [account security recovery](WEB-12-SECURITY.md).

## Rehearse restoration

Start a separate disposable local PostgreSQL instance on a different port. Configure its privileged connection as `RESTORE_ADMIN_URL` privately in the process environment; it must permit creating and dropping databases. Keep `DATABASE_URL` identifying the source. Never use production as the restore instance.

```powershell
npm.cmd run db:restore-drill -- data/backups/backup-2026-11-14
```

The drill rejects non-local targets and matching source/target endpoints, including common loopback aliases. It verifies archive size/hash, creates a random `scholar_restore_*` database, restores in one transaction with exit-on-error, checks migration checksums and finance journal balance, then drops only that newly created database. The checksum establishes integrity against the supplied manifest, not the archive's trusted origin. Restore only trusted backups: [pg_restore can execute SQL contained in the archive](https://www.postgresql.org/docs/17/app-pgrestore.html).

If PostgreSQL is interrupted before cleanup, inspect the isolated instance for the named `scholar_restore_*` database and remove it only after confirming the instance/name. Never automate wildcard database deletion. A failed drill must be investigated before declaring the backup usable. A passed drill does not replace sampling student, academic, teaching and finance records through an isolated application instance and testing authorized sign-in.

Run the automated fixture drill with:

```powershell
npm.cmd run test:recovery
```

It never targets the configured institution database. It includes table-content/sequence comparison and restored authentication in addition to the operator drill checks.

## Incident and cutover checklist

1. Stop authoritative writes, preserve evidence and identify the affected tenant(s), time window and last verified backup. Do not delete audit events to hide a failed operation.
2. Restore into a separate isolated environment and verify schema history, representative records, journal balances and permissions. Measure elapsed time and compare with the agreed recovery objective.
3. Reconcile activity committed after the backup. This logical archive provides no point-in-time recovery or WAL replay. Define acceptable data loss before production.
4. Review restored browser sessions, platform operator grants, institution suspension state and outstanding owner/staff/student invitations/recovery tokens: restored authentication state can revive access that was revoked after the backup. Establish explicit grant/session/token review and invalidation before a real cutover. The drill does not alter source sessions.
5. Only after explicit cutover authorization, plan application configuration changes, communication, credential rotation where required and post-cutover checks. The supplied tooling performs no production switch, VPS access or deployment.

## Scale and security follow-up

The report is an exact current-position summary, not a materialized analytics warehouse. Existing module detail limits still apply. Use representative institution data and concurrent activity to measure latency, lock contention, query plans and database size before changing limits. Audit reads use the tenant/sequence index; reports aggregate tenant-qualified source tables. Keep statement/connect timeouts and bounded pagination.

Before hosting, separate runtime and migration database privileges, enforce TLS and secure cookies with an exact allowed origin, configure trusted proxy behavior deliberately, protect secrets/backups, review dependencies and browser security headers, and define monitoring/alerting ownership. These are release gates, not work already performed on a server.

Platform MFA is now mandatory. Trusted device-loss recovery uses `npm.cmd run platform:reset-mfa` after independent operator verification. Local account delivery can be inspected with `npm.cmd run mail:inbox` and read privately with `npm.cmd run mail:read -- MESSAGE_UUID`; this is not external email delivery. Never expose inbox reads through an HTTP route or public terminal log.
