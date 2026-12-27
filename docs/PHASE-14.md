# Phase 14 — Admissions and onboarding

Scholar now connects intake enquiries and applications to review, offers, acceptance and confirmed student creation. This is a local development delivery. Installers and VPS deployment remain deferred.

## Use the workflow

1. Sign in as the legacy institution owner, an Admin Super Admin, or an Admin Registrar. Existing scoped profiles must reconnect to obtain the new `admissions.manage` action. Admissions is institution-wide for these roles; existing student scopes still govern their separate legacy student projection. Reception, Accountant, Academic Administrator, Tutor and Student have no admission access in this version.
2. In **Admission setup**, a Super Admin configures the document checklist for each intake. Use one line per document: `CODE | Document name | required` or `optional`. Saving a blank checklist explicitly allows no required documents. Nothing is silently assumed compulsory.
3. In **Applications**, choose New application. Capture an enquiry or application draft against an actual intake, with optional cohort, birth date, email and phone. Names and intake are required. The first enquiry workflow is intake-specific, rather than a general contact/marketing CRM.
4. Save the encrypted local draft. It has a device-local provisional reference and is not an admitted student. Upload draft creates a server enquiry/draft when online. An enquiry moves explicitly to an application draft before submission.
5. Submit, start review, request further information, and record decisions. Drafts and applications awaiting information can be edited. Intake changes use linked deferral instead of rewriting the original application. Every decision requires a reason.
6. Review document requirements and offer conditions. Verification records an inspected **physical original**, reviewer, timestamp and evidence reference. Revocation/reverification and condition changes retain before/after decisions in application history. File storage/upload/download is not implemented; an evidence reference does not claim stored bytes exist.
7. Make an offer with an expiry date. Conditional offers can remain outstanding; acceptance requires satisfied conditions and a valid offer. Expiry is explicit and can occur only after that date. An expired offer must return to review before a new offer is made. Rejection, withdrawal, decline and deferral preserve history.
8. After acceptance, Confirm admission opens a fresh duplicate review. Explicitly choose a matching existing student or justify creating a new identity. The server rechecks the candidate IDs, intake availability, required originals, conditions, expiry and cohort capacity before committing.

## Confirmed admission

Conversion atomically creates or links one stable student identity, records a program entry pinned to the intake/program/curriculum/cohort, marks the application admitted, and commits the audit event and operation receipt. Program entry starts at `pending_registration`; it does not claim course selection, active study, fee billing or student login activation.

New students receive `SCH-YYYY-NNNNNN` numbers, using the Africa/Nairobi calendar year and an institution-wide increasing sequence. The sequence does not reset annually; six digits are minimum padding. Existing students retain their admission number. Existing legacy numbers are checked during allocation so they are not reused. This is the initial implementation policy, not a configurable institutional numbering designer.

The new student's canonical record enters the existing sync change stream in the same transaction. Authorized legacy devices receive it through their normal 20-second sync attempts. Scoped projections retain their existing rules: admission does not automatically grant a Student workspace or expose the learner to unrelated Tutors/Registrars.

One application can convert once. Same-operation retries return the committed receipt; stale competing commands fail without creating another student. One student cannot receive duplicate entries for the same intake. Additional/transfer program entries for a student with an existing program entry are refused until Phase 15 defines the lifecycle policy. Cohort counts include confirmed program entries; there is no provisional seat reservation or capacity override.

## Offline, retries and access

Enquiries/drafts can be created and edited offline using previously downloaded intake choices. They remain in an OS-encrypted per-identity vault and survive restart. The last complete online application directory can be viewed offline after authorized PIN unlock, within the existing 72-hour grant. Without a previously downloaded catalog, configure/refresh online before selecting an intake.

Uploading drafts and making authoritative decisions require online confirmation. Upload and interrupted commands retain their exact operation IDs and inputs on disk. **Retry confirmation** resolves uncertain network/server outcomes. A pending operation blocks conflicting edits for that application. Uploading is explicit; drafts do not automatically become applications or admissions on the 20-second timer. After a definitive validation rejection, correct the draft/application and issue a new command.

Only complete, revision-consistent paginated directories replace the cached snapshot. Partial downloads cannot silently replace it. Snapshot dates/offline state are visible. Observed denial prevents further access; grants and current identity are checked before reading/writing local data. Drafts from removed access revisions are not replayed under another profile. Their administrative recovery/export remains future work.

The server validates live membership, institution session, Admin role and bound device for scoped access. The legacy owner retains its existing legacy entry path. Registrar can perform admissions but cannot edit checklist policies, manage employees or modify the tertiary academic catalog. These checks apply at the API and Electron bridge, not only the sidebar.

## Schema and limits

Additive migration `008-admissions.sql` introduces application records, intake policies, per-school revision/numbering heads, operation receipts and initial student program registrations. Existing SQLite data, legacy attendance and queued sync requests are not rewritten. Intake policy and academic references are captured per application; later policy edits do not silently change its checklist. Changed intake references block admission and require explicit reconciliation/deferral.

Requests are limited to 128 KiB, application payloads to 32 KiB, history to 250 events, checklist to 30 documents and offer conditions to 20. Directory pages contain at most 50 applications with an approximate 600 KB record budget and a 950 KB total response limit. Academic context is capped at 2,000 records. Larger context needs a separate paginated lookup design. Local drafts are capped at 200 per identity. Duplicate matching uses exact normalized name/date-of-birth or application email; it is a review aid, not a complete identity matching service.

Dates governing intake windows, offer validity and admission year use Africa/Nairobi. File attachments, admission letters, notifications, bulk import, advanced matching, configurable numbering and automatic offline submission are not implemented. Decision history is retained; a standalone audit reporting/export screen is future work.

## Verification

Run `npm.cmd run check`, `npm.cmd test`, `npm.cmd run test:server`, `npm.cmd run test:admissions` and `npm.cmd run test:workspaces`.

Tests cover additive migration, checklist snapshots, enquiries, expiry/reopening, conditional offers, physical-original checks, duplicate review/linking, same-intake protection, deferral, rejection, withdrawal, stale commands, capacity, closed intakes, tenant isolation and Registrar restrictions. Two concurrent conversions create only one student. Injected audit failure rolls back numbering, student sync, registration and application state together. Client tests retain exact pending commands through network failure and isolate identity caches.

Electron exercises checklist setup, provisional draft upload, review, offer, acceptance, admission, Registrar access and offline restart/editing. Tutor/Student workspace tests deny the admissions bridge. Visual evidence is saved under `dist/ui-review/phase14-admission-*.png`.

Latest local results: syntax/TypeScript checks passed; all 45 unit tests passed; the PostgreSQL suite passed 74 tests with five opt-in Electron scenarios skipped. Dedicated admissions and workspace suites passed all 10 and six tests respectively, including their Electron scenarios. Server integration tests run sequentially to avoid competing embedded-PostgreSQL startup processes on Windows.

## Next: Phase 15 — Student administration and registration

Build the full student profile and program-history screens over these confirmed entries. Add contacts/sponsors, registration into actual course offerings, eligibility/prerequisite checks, seat allocation, and explicit lifecycle decisions for deferment, transfer, withdrawal, readmission and completion. Agree rules for concurrent programs and overrides before enabling them. Keep attendance and future financial references stable through those changes. Fees remain Phase 16.
