# Phase 3 — server identity and school access

The Node server now persists schools, users, memberships, sessions, invitations, registered devices and school audit events in PostgreSQL. PostgreSQL transactions commit access changes and their audit entries together. Queries use bound parameters; every school operation checks active membership in that school. No API accepts a role or school ID as proof of permission.

## Start locally

Use Node 24, `npm.cmd install`, and a running PostgreSQL database. A local container configuration is provided if Docker is installed:

```powershell
Copy-Item infra/.env.example infra/.env
# Edit infra/.env to set a long random POSTGRES_PASSWORD.
docker compose --env-file infra/.env -f infra/compose.postgres.yml up -d
Copy-Item apps/server/.env.example apps/server/.env
# Edit DATABASE_URL to match your database credentials.
npm.cmd run dev:server
```

The container binds PostgreSQL to localhost and retains data in a named volume. The server binds to localhost by default. Startup applies checksummed migrations under a PostgreSQL advisory lock; mismatched or newer schema history prevents startup. The connection role currently needs migration privileges. Separating migration and runtime database roles is deployment work.

`GET /health` checks the running process. `GET /ready` checks the configured database; without `DATABASE_URL`, it returns 503 and authenticated APIs are unavailable. A configured but unreachable database prevents server startup.

## Create the first school and owner

Provisioning is an operator command with database access, not a public HTTP signup route. Supply JSON over standard input:

```powershell
$scholarSecurePassword = Read-Host 'Owner password (at least 12 characters)' -AsSecureString
$scholarOwnerPassword = [System.Net.NetworkCredential]::new('', $scholarSecurePassword).Password
$scholarProvisioning = @{
  schoolName = 'Scholar Academy'
  email = 'owner@example.test'
  name = 'School Owner'
  password = $scholarOwnerPassword
}
$scholarProvisioning | ConvertTo-Json -Compress | npm.cmd run admin --workspace=@scholar/server -- provision
Remove-Variable scholarOwnerPassword,scholarSecurePassword,scholarProvisioning
```

This returns the school and owner IDs. Passwords are not command-line arguments. When provisioning an existing Phase 2 installation, include its local `schoolId` as the optional `schoolId` field to reserve the same UUID on the server. Confirm this deliberately as the operator; names never establish identity. Existing user accounts can own another provisioned school only after their existing password is verified. Provisioning a conflicting school rolls back the whole transaction.

Apply migrations without starting HTTP:

```powershell
npm.cmd run admin --workspace=@scholar/server -- migrate
```

## API

All request bodies are JSON. Unknown/missing fields are rejected. Passwords require 12 characters and are limited to 1024 UTF-8 bytes. Sessions use random 256-bit opaque bearer tokens, stored only as SHA-256 hashes, and expire after eight hours. Passwords use salted asynchronous scrypt. Invitations and device credentials are also stored only as hashes.

| Method | Path | Access / purpose |
| --- | --- | --- |
| POST | `/v1/auth/login` | `{ email, password }` → bearer token and expiry |
| GET | `/v1/me` | Bearer session → user and active school memberships |
| POST | `/v1/auth/logout` | Revoke the current bearer session; repeat calls are harmless |
| GET | `/v1/schools/:schoolId` | Any active member → school identity and own role |
| GET | `/v1/schools/:schoolId/members` | Owner/admin → members and active state |
| PATCH | `/v1/schools/:schoolId/members/:userId` | Owner/admin → `{ role?, active? }`; owner and self changes are protected |
| POST | `/v1/schools/:schoolId/invitations` | Owner/admin → `{ email, role }`; returns single-use token, valid 24 hours |
| DELETE | `/v1/schools/:schoolId/invitations/:invitationId` | Owner/admin → revoke invitation |
| POST | `/v1/auth/accept-invitation` | `{ invitationToken, name, password }` → user/school identity; login afterwards |
| POST | `/v1/schools/:schoolId/devices` | Active member → `{ deviceId, name }`; returns a device token once |
| GET | `/v1/schools/:schoolId/devices` | Owner/admin → devices and revocation state; never tokens |
| GET | `/v1/schools/:schoolId/device` | Active session plus device ID/token → validate the current device |
| DELETE | `/v1/schools/:schoolId/devices/:deviceId` | Owner/admin → revoke device credential |
| GET | `/v1/schools/:schoolId/audit?after=0` | Owner/admin → up to 100 ordered events, sequence cursor as string |

Send `Authorization: Bearer <accessToken>` for protected routes. Device validation also requires `X-Scholar-Device-Id` and `X-Scholar-Device-Token`. The device must belong to the signed-in user and requested school. A device token alone is not a staff session. Staff/viewer roles cannot manage membership, invitations, audit access, or other devices. Viewers may register a device to support future read-only synchronization; Phase 4 must enforce write permissions independently.

Example login from PowerShell, using a password already obtained with `Read-Host`:

```powershell
$scholarLogin = @{ email = 'owner@example.test'; password = $scholarOwnerPassword } | ConvertTo-Json -Compress
$scholarSession = Invoke-RestMethod http://127.0.0.1:3000/v1/auth/login -Method Post -ContentType application/json -Body $scholarLogin
$scholarHeaders = @{ Authorization = "Bearer $($scholarSession.accessToken)" }
Invoke-RestMethod http://127.0.0.1:3000/v1/me -Headers $scholarHeaders
```

## Joining the same school on a second device

1. An owner/admin issues an invitation for the staff member's email and chosen role. The token is returned for deliberate sharing; Scholar sends no email in this phase.
2. The staff member accepts the token and chooses a password for a new account. If the account already exists, the existing password is required. Invitation acceptance never resets a password or reactivates an existing membership.
3. The staff member logs in and obtains the authorized school UUID from `/v1/me`.
4. Register that installation's stable Phase 2 device UUID against the authorized school UUID. Save the returned device credential securely in the future desktop account integration.
5. Phase 4 will connect this identity to local storage and first synchronization. A new installation must adopt the authorized school identity; an already initialized, different school must follow an explicit migration/reset workflow that preserves pending edits. Matching school names never merge records.

Registration refuses an existing device UUID in the same school, including a revoked device. It cannot replace another credential. Revoking a device immediately blocks that credential online. Deactivating a membership blocks all school routes and revokes that user's devices and issued invitations in that school, while preserving their access to other schools. Reactivation does not restore revoked device credentials. A device credential recovery/rotation workflow remains future work.

Phase 4 update: the same signed-in user can now rotate an active device credential through `/devices/:deviceId/credential`, enabling recovery after a lost registration response. Revoked devices remain blocked. Desktop cloud connection, encrypted credential storage, and data transfer are implemented in [Phase 4](PHASE-4.md).

## Offline access decision

Online session expiry is enforced now. Desktop account integration and offline staff authentication are not implemented yet. The intended contract is that local staff access uses a separately cached, bounded offline authorization grant, not an expired online bearer token. Reconnection must revalidate membership before uploading changes; rejected/expired permissions retain pending local edits for review. Remote revocation cannot be observed while disconnected. The offline grant duration and local unlock method need agreement before enabling staff workflows; Phase 4's sync implementation must preserve this boundary.

## Validation and operational limits

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:server
```

The server integration suite creates its own PostgreSQL cluster in an isolated temporary directory, binds it to localhost on a free port, uses random test credentials, and removes it after shutdown. It never uses `DATABASE_URL`, an existing PostgreSQL installation, or your VPS. The embedded database package is a development dependency. Linux runners must use a non-root user; the suite does not create OS users. Managed Windows execution may require running outside its execution sandbox so PostgreSQL can read the Windows user profile and start child processes.

Integration cases cover concurrent migrations, migration rollback/history checks, provisioning rollback, invalid/expired/logout sessions, school isolation, role escalation, one-time/expired/revoked invitations, existing-account authentication, user-bound device tokens, membership/device revocation, audit rollback, bounded JSON, rate limiting, and database restart persistence.

Verified on Windows with PostgreSQL 17.11: syntax/contract checks, all 11 standard tests, and all 12 PostgreSQL integration cases pass. The test-only runtime is pinned to PostgreSQL 17 because the PostgreSQL 18 Windows binary crashed during initialization in this environment.

Authentication endpoints allow 20 requests per minute per direct peer address per server process. The server ignores forwarded IP headers; a reverse proxy needs appropriate rate limiting, and multiple server instances need a shared limiter. Request bodies are limited to 32 KiB. Errors and audit events exclude credentials. School access changes are audited; login attempt history, password reset, session cleanup, offline grants, desktop credential storage, and signed release distribution remain later work. HTTPS is required when exposing this API beyond local development and belongs in the VPS deployment phase.

## Suggested next phase

Phase 4: authenticated push/pull sync with durable acknowledgements, device/user checks, server cursors, duplicate-operation protection, tombstones, conflict handling, and safe local school enrollment. Prove two devices converge after offline edits without losing pending work. The existing 20-second scheduler remains unconfigured until that transport is implemented.
