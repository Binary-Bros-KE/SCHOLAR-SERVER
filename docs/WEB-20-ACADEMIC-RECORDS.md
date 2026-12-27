# Web 20 — academic records and transcript workflow

Implemented locally in SERVER and REACT with migration `021-academic-records.sql`. Admin workspaces use **Academic review → Academic records**; Student workspaces use **My academic record**. Platform operators receive no institution academic authority from ADMIN.

## Academic record and issue policy

The live record lists course history across semesters, program status, course status and published percentages. Results come only from live teaching publications and must match both the course registration and student ID. Draft assessment marks, other students' results, employee identities and finance data are not included. Unpublished registered courses are explicitly marked pending publication.

Super Admin and Registrar can issue or revoke a transcript with a required reason. Academic administrators and Auditors can read institution records but cannot issue or revoke. Students can read only their own records, derived from the current single-student workspace assignment. Tutor, Accountant and Reception workspaces cannot use these routes. Inactive/deleted student identities and revoked links cannot continue using student self-service; authorized staff retain access to nondeleted historical records.

The first document is a **published-results transcript**, using percentages, semester names, course/program status and institution/student identity. No letter grade, GPA, credit equivalence or graduation award is invented. All registered courses must have published results, and at least one registered course is required before issuance. This is not a final-award workflow; progression, fees and graduation remain separate decisions.

## Snapshots, numbering and revocation

Issuance stores an immutable snapshot with its evidence fingerprint. Numbers use the institution's own sequence: `TRN-YYYY-000001`, with the year determined in Africa/Nairobi. The sequence continues across years rather than restarting. Concurrent requests serialize numbering. An existing active transcript for identical evidence prevents duplicate issuance; retrying the same operation returns its original receipt. Reusing an operation with changed actor or payload is rejected.

Transcript snapshot, numbering, audit event and command receipt commit atomically. Audit failure rolls them back. Revocation appends a separate immutable event with reason, actor and time; it never erases or edits the issued snapshot. Issued and revoked history remain visible as metadata. A corrected document receives a new number.

Every read compares the snapshot fingerprint with the current academic record. Publication withdrawal/republication, changes to course enrollment or relevant identity/catalog labels can make a document's source stale. Staff see the historical snapshot and a review warning. Students receive no snapshot content when a document is revoked or stale, so withdrawal does not reveal historical results through another student route. Internal issue/revocation reasons are omitted from Student responses.

## Printing and online behavior

Open an issued transcript and choose **Print transcript**. The app fetches and validates the document again before invoking browser printing. Revoked or stale documents cannot use that print action. The print layout contains the institution name, Scholar icon, transcript number, issue date, student identity and the issued course/results snapshot; navigation and internal reasons are excluded. The browser can print or save PDF. Previously exported files cannot be recalled, and this phase adds no public verification service or digital signature.

API reads and commands are timed. Data is held only in page memory and cleared by the application connection guard on network loss. Unconfirmed commands can retry the same operation while the form remains mounted; after navigation or an uncertain reconnect, inspect the server's issued-document history before issuing again. There are no cached transcripts, offline queues, external deliveries or deployment changes.

## API, bounds and verification

- `GET /web/academic-records`: authorized staff directory with literal `search` and UUID `after`, or selected `studentId`. Student scope is derived from the account; another student selector is denied.
- `GET /web/academic-records/transcript/:id`: authorized snapshot and current validity; staff-only reasons/capabilities are projected separately.
- `POST /web/academic-records/commands`: explicit `issue` or `revoke`, operation UUID and reason. Issue also requires the student ID and current evidence fingerprint; revoke requires the issued document ID.

Usual verified school/workspace/session, membership, subscription, origin and CSRF checks apply. All related joins qualify the school. School transaction/head locks synchronize the snapshot with current registration and publication data.

Bounds: 50 directory entries per page; 1,000 course records per student; 100 issued documents per student, including revoked history; snapshot payload at most 900,000 bytes; live response at most 1 MiB. Exceeding a bound is an explicit error, never a silently truncated transcript. Longer histories need future document pagination/archival work.

Disposable PostgreSQL/Edge checks cover published-only data, own-student isolation, cross-tenant denial, read/write roles, incomplete evidence, changed evidence, duplicate/concurrent issuance, numbering rollback, immutable snapshots, revocation rollback and student redaction. Browser coverage exercises issuance, reopening, fresh print validation, PDF generation, mobile student reading, connection loss/recovery and revocation. Existing migration and registration regression tests preserve prior workflows.

SERVER commands: `npm run test:academic-records`, `npm run test:ui:academic-records`, `npm run check`, `npm test`. REACT: `npm run build`. Review artifacts: `SERVER/dist/ui-review/web-20-transcript.pdf` and `SERVER/dist/ui-review/web-20-academic-record-mobile.png`.

Next: **Web 21 — institution grading and completion policies**. Define grading scales, credit/recognized-learning treatment and graduation approval rules before calculating GPA or awarding qualifications.
