# Phase 5 — first school workflow

The agreed foundation is a flexible academic structure with a 72-hour offline staff authorization window. Scholar now supports school profile setup, academic years, terms, classes, students, guardians, guardian links, and enrollment. Local business rules and server acceptance use the same `@scholar/domain` package.

This phase delivers application commands and tested workflows. Screen design and navigation are Phase 6.

## Record model

```mermaid
flowchart LR
  Y[Academic year] --> T[Terms]
  Y --> C[Classes]
  S[Student] --> E[Enrollment]
  C --> E
  Y --> E
  S --> L[Student / guardian link]
  G[Guardian] --> L
```

| Type | Payload fields | Write access |
| --- | --- | --- |
| `academicYear` | `name`, `startDate`, `endDate`, `status: open/closed` | Owner/admin |
| `term` | `academicYearId`, `name`, `startDate`, `endDate`, `active` | Owner/admin |
| `class` | `academicYearId`, `name`, `capacity`, `active` | Owner/admin |
| `student` | `admissionNumber`, `firstName`, `lastName`, `birthDate`, `active` | Owner/admin/staff |
| `guardian` | `name`, `phone`, `email`, `active` | Owner/admin/staff |
| `studentGuardian` | `studentId`, `guardianId`, `relationship`, `active` | Owner/admin/staff |
| `enrollment` | `studentId`, `classId`, `academicYearId`, `status`, `enrolledOn`, `endedOn` | Owner/admin/staff |

Viewers can read authorized school records. An unlocked, valid signed grant is required for domain reads and writes through Electron. The server independently verifies active membership, role, registered device credentials, and each change.

## Business rules

- Dates are real `YYYY-MM-DD` calendar dates. Ranges include both endpoints. Terms stay within their academic year; active terms in the same year cannot overlap, including a shared boundary day.
- Academic year names are unique per school. Class/term names are unique within their year, comparing normalized names without case differences.
- Class capacity is null for no configured limit, or an integer from 1 to 10,000. Active enrollment cannot exceed it; lowering capacity below the current count is rejected.
- Admission numbers normalize to uppercase and use 1–40 ASCII letters, digits, `/`, `.`, `_`, or `-`. They remain unique and reserved after student archive.
- Guardian names need at least one phone/email contact. Phone formats remain flexible; email receives basic format validation. Student birth date is optional and validated as a calendar date; curriculum-specific age/eligibility rules are not presumed.
- A guardian link references an existing same-school student and guardian. Creating an active link requires both to be active. One link identifies that pair; update or deactivate it instead of creating a duplicate.
- An active enrollment requires an active student, active class, open academic year, and matching class/year. A student has at most one active enrollment per academic year, even across classes.
- Enrollment dates stay within the year. Active enrollment has a null `endedOn`; withdrawn/completed enrollment requires an end date on or after admission.
- Transfer changes `classId` on the existing enrollment within the same year, rechecking capacity. Enrollment student/year IDs, class/term year IDs, and guardian-link student/guardian IDs are immutable.
- A student/class cannot be archived while it has active enrollments. A year cannot close while it has active enrollments. A guardian cannot be archived while active guardian links remain.
- School records are archived using `active`, year status, or enrollment status. Physical domain deletes are rejected. Historical enrollment and relationships remain readable.

Names are trimmed and Unicode-normalized before checking length and uniqueness. Payloads have exact explicit fields; use null for optional values rather than omitting fields.

## Set up and unlock staff access

Start the PostgreSQL server, provision the school, and connect the desktop using [Phase 3](PHASE-3.md) and [Phase 4](PHASE-4.md). Deploy the updated server and desktop together because the protocol now carries additional record types and signed authorization grants.

After an online sign-in, the server issues an Ed25519-signed grant bound to the user, school, device and current role. Its validity is exactly 72 hours. This is separate from the eight-hour online bearer session: an expired bearer prevents sync but does not shorten an otherwise valid offline grant.

From renderer DevTools during this development phase:

```js
await window.scholar.setOfflinePin('583941'); // choose your own 6–12 digit PIN
await window.scholar.lockLocal();
await window.scholar.unlockOffline('583941');
await window.scholar.getStatus();
```

Setting/changing a PIN requires unlocked access and a successful online grant renewal. PINs are salted with scrypt and stored only as hashes inside the OS-encrypted credential file. Five incorrect PINs persist a five-minute lockout. Restarting the app, manually locking it, or receiving a supported OS lock/suspend event locks local access. PIN verification in progress cannot reopen a subsequently locked app.

Unlocking offline does not renew the grant. Authorized sync renews a grant after one hour or when the server reports a changed role. Known membership/device revocation persists locally, locks access, and prevents offline unlock. Role downgrade on a successful pull replaces the cached grant before later business commands are authorized. Observed clock rollback beyond five minutes requires reconnection/correction.

While disconnected, a device cannot observe a new remote revocation; the existing grant can remain usable until its 72-hour deadline. This is the chosen offline policy. Pending records survive expiry, lock, sign-out, or revocation and are not silently deleted. Each online push still checks current server permissions.

The server generates its signing key once at `apps/server/data/offline-signing-key.pem`, or at `OFFLINE_SIGNING_KEY_FILE`. Back it up and supply the same key to API workers. Clients pin the public key for their saved server origin; an unexpected key change is refused. Planned key rotation/profile recovery must explicitly handle that trust change. Private-key backups and the server database are both required for normal restore operations. The signature implementation uses [Node's crypto APIs](https://nodejs.org/api/crypto.html).

## Example: configure a year and class

These examples assume the owner/admin has connected and unlocked Scholar. `saveSchoolRecord` creates a UUID unless an existing record ID is supplied.

```js
const year = await window.scholar.saveSchoolRecord('academicYear', {
  name: '2027', startDate: '2027-01-01', endDate: '2027-12-31', status: 'open',
});
await window.scholar.saveSchoolRecord('term', {
  academicYearId: year.entityId, name: 'First term',
  startDate: '2027-01-01', endDate: '2027-04-01', active: true,
});
const classroom = await window.scholar.saveSchoolRecord('class', {
  academicYearId: year.entityId, name: 'Level One / Blue', capacity: 30, active: true,
});
await window.scholar.syncNow();
```

The registrar's device receives those records on its next authorized sync. A registrar can then admit students offline while its grant is valid and local access is unlocked.

## Example: admit a student and link a guardian

Use the configured year/class UUIDs from `listSchoolRecords` when working on another device:

```js
const student = await window.scholar.saveSchoolRecord('student', {
  admissionNumber: 'SCH-001', firstName: 'Example', lastName: 'Learner',
  birthDate: '2018-02-28', active: true,
});
const guardian = await window.scholar.saveSchoolRecord('guardian', {
  name: 'Example Guardian', phone: '+254700000000', email: null, active: true,
});
await window.scholar.saveSchoolRecord('studentGuardian', {
  studentId: student.entityId, guardianId: guardian.entityId,
  relationship: 'Parent', active: true,
});
const enrollment = await window.scholar.saveSchoolRecord('enrollment', {
  studentId: student.entityId, classId: classroom.entityId, academicYearId: year.entityId,
  status: 'active', enrolledOn: '2027-01-15', endedOn: null,
});
await window.scholar.getStudentProfile(student.entityId);
await window.scholar.listSchoolRecords('student');
```

These writes commit locally with their outbox entries without waiting for internet. Each command is one atomic record write, not a multi-command form transaction. A partially completed admission is recoverable as saved student/guardian records; enrollment exists only when its own validated command commits. Whole-form batching is a possible later workflow improvement.

For transfer, update the enrollment with another same-year class ID. For withdrawal, preserve its identity and supply the ended date:

```js
await window.scholar.saveSchoolRecord('enrollment', {
  ...enrollment.payload, status: 'withdrawn', endedOn: '2027-04-01',
}, enrollment.entityId);
```

Development commands typed into DevTools may remain in its history. Production staff will use the account/unlock/workflow screens designed in Phase 6.

## Concurrent changes and corrections

The server serializes school changes before validating shared constraints. Two offline devices may temporarily hold competing data, but cannot both commit a duplicate admission number, a second active enrollment, or an over-capacity placement.

A domain rejection is a durable sync conflict with a reason such as `DUPLICATE_ADMISSION_NUMBER`, `ACTIVE_ENROLLMENT_EXISTS`, `CLASS_CAPACITY_EXCEEDED` or `REFERENCE_NOT_FOUND`. The server stores a stable receipt for that exact operation; delivery retries cannot bypass the rejection.

`listConflicts` returns the reason, latest local record and server snapshot. Correct the local payload with `saveSchoolRecord`, then resolve the original conflict as `local`. Resolution archives the old chain and queues the latest corrected record under a new operation UUID. Dependencies on an unacknowledged or conflicted new parent wait; later revisions cannot bypass an earlier pending revision of the same record.

For a server-rejected new record, selecting `remote` means accepting that it does not exist remotely. That choice is refused when other local school records still depend on it; correct the record instead. This preserves unsynced enrollment/guardian work. Invalid remote/local resolution cannot discard records before validation completes.

Domain data is stored separately from the server snapshot so accepted incoming records can coexist with conflicting unsynced records during correction. Consumers should surface those conflicts; do not assume a locally pending admission number is globally unique until acknowledged. Names/contact payloads are excluded from audit events; the audit records actor, entity type/ID, version and operation metadata.

## Verification

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:server
npm.cmd run test:sync-desktop
npm.cmd run test:desktop
npm.cmd run test:packaged
```

The standard suite covers local admission rules, 72-hour expiry, grant binding/signature tampering, PIN hashing/unlock/lockout, clock rollback, cancellation and migration preservation. The real PostgreSQL school suite covers a complete offline admission across devices, duplicate-number correction with retained dependencies, capacity races, duplicate enrollment, transfer/withdrawal, outbox rollback, real cross-school guardian rejection, role changes, revocation and audit contents.

The configured Electron check now creates year/term/class/student/guardian/link/enrollment records through the preload bridge while its network is deliberately unavailable. Another profile receives and edits the student. The first profile restarts locked, unlocks with its persisted PIN and observes the edit. This runs in development Electron and an unpacked packaged application. Test data, keys, profiles and PostgreSQL clusters are isolated from real school data and the VPS.

Handoff verification passed: syntax/contract checks, all 26 standard tests, the existing PostgreSQL authentication/sync suites, all 11 school-workflow integration cases, configured development/packaged Electron workflow checks, and both unconfigured desktop restart checks. The school suite also verifies that a background grant renewal cannot erase a failed-PIN counter written while that request is in flight.

## Current boundaries

There is one current account/device registration and one school per desktop profile. Shared-computer profile switching needs an explicit account/profile workflow. The repository layer is privileged infrastructure; staff access is enforced at the Electron application boundary and independently on the server. SQLite data is not encrypted at rest, and app/PIN controls do not defend against an administrator or another process with the same OS account's data access. Offline controls use the device clock with persisted rollback detection, not a tamper-proof hardware clock.

Attendance, fees, assessments, reports, attachments, term-based enrollment, curriculum eligibility, bulk admissions, password/PIN recovery screens, data migration tools, retention and production deployment remain later work. Setup currently captures the school name and academic structure; fuller school profile fields can be agreed during UI/workflow planning.

## Next: Phase 6

Plan the user interface around this tested workflow: initial school/account setup, online sign-in and offline unlock, school overview, academic structure, student admission and profile, guardian linking, class placement/transfer/withdrawal, and actionable sync conflicts. Agree navigation, role-specific actions, accessibility and the green/teal design system before building production screens. Plan the additional functional modules against that foundation.
