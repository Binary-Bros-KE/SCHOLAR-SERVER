# Domain and migration model

All entities below are target concepts. Use stable UUIDs for identity, institution scope on owned records, UTC instants for events, explicit local dates for academic rules, and Africa/Nairobi as the current institution timezone. Human-readable numbers are separate from IDs. Historical events keep actor, reason, effective date and recorded time. Sensitive documents and contacts are not generic roster fields.

## Relationships

```mermaid
erDiagram
  INSTITUTION ||--o{ CAMPUS : contains
  INSTITUTION ||--o{ DEPARTMENT : contains
  USER ||--o{ MEMBERSHIP : holds
  INSTITUTION ||--o{ MEMBERSHIP : authorizes
  MEMBERSHIP ||--o{ ROLE_ASSIGNMENT : receives
  ROLE ||--o{ ROLE_ASSIGNMENT : grants
  MEMBERSHIP ||--o| EMPLOYEE_ACCOUNT_LINK : links
  EMPLOYEE ||--o| EMPLOYEE_ACCOUNT_LINK : identifies
  MEMBERSHIP ||--o| STUDENT_ACCOUNT_LINK : links
  STUDENT ||--o| STUDENT_ACCOUNT_LINK : identifies
  DEPARTMENT ||--o{ PROGRAM : owns
  PROGRAM ||--o{ CURRICULUM_VERSION : versions
  CURRICULUM_VERSION ||--o{ CURRICULUM_UNIT : requires
  UNIT ||--o{ CURRICULUM_UNIT : appears_in
  PROGRAM ||--o{ INTAKE : admits
  INTAKE ||--o{ APPLICATION : receives
  APPLICANT ||--o{ APPLICATION : submits
  APPLICATION ||--o| ADMISSION_CONVERSION : converts
  STUDENT ||--o{ ADMISSION_CONVERSION : results_in
  STUDENT ||--o{ PROGRAM_REGISTRATION : follows
  CURRICULUM_VERSION ||--o{ PROGRAM_REGISTRATION : governs
  ACADEMIC_PERIOD ||--o{ COURSE_OFFERING : schedules
  UNIT ||--o{ COURSE_OFFERING : offered_as
  EMPLOYEE ||--o{ TEACHING_ASSIGNMENT : teaches
  COURSE_OFFERING ||--o{ TEACHING_ASSIGNMENT : assigned_to
  COURSE_OFFERING ||--o{ COURSE_REGISTRATION : contains
  PROGRAM_REGISTRATION ||--o{ COURSE_REGISTRATION : registers
  COURSE_OFFERING ||--o{ TEACHING_SESSION : meets
  TEACHING_SESSION ||--o{ SESSION_ATTENDANCE : records
  COURSE_REGISTRATION ||--o{ SESSION_ATTENDANCE : attends
  COURSE_REGISTRATION ||--o{ RESULT : earns
  STUDENT ||--o{ STUDENT_ACCOUNT : owes
  STUDENT_ACCOUNT ||--o{ FINANCIAL_POSTING : records
```

Here USER is the login identity; STUDENT_ACCOUNT is a financial receivable account, never a login. The membership-to-person link tables each allow at most one active link per membership; employees/students may exist without either link. An authorized member can have both links when institution policy permits. An applicant can have several applications and prior student identity; conversion reuses an explicitly matched student rather than creating a duplicate.

## Entity boundaries and invariants

| Aggregate / owner | Minimum data and rules | Delivery |
| --- | --- | --- |
| Institution / settings | Name, timezone, campuses, numbering policies; no assumption that a campus is a separate tenant | 10 specification; subsequent settings |
| Identity / access | User credentials; membership status; workspace entitlements; role assignments with scope and dates; permission revision; devices and sessions | 11 |
| Employee / people | Employee number, legal/display names, permitted contact fields, department/position assignments and dated employment status; login linked explicitly | 12 |
| Program / academics | Unique institution code, award type, mode; versioned curriculum, required/elective units, credits where applicable, explicit prerequisite rules | 13 |
| Calendar / academics | Academic year containing configurable periods; period label supports semester/trimester/term; registration, teaching and examination windows are distinct | 13 |
| Offering / academics | Unit taught in a period, campus, delivery mode, capacity and section; a cohort groups an intake, not a substitute for an offering | 13/17 |
| Application / admissions | Applicant, intake/program, state, document checklist versions, reviews and offers; submitted records have change history | 14 |
| Student / registrar | Stable student ID, authoritative admission number, demographic fields minimized; next of kin, emergency contacts and sponsors have explicit relationship types | 14/15 |
| Program registration / registrar | Student, intake, curriculum version, dated status and transfer history; entry requirements and overrides recorded | 15 |
| Course registration / registrar | Offering and program registration, attempt, registration status and overrides; uniqueness prevents duplicate active registration in one offering | 15 |
| Attendance / teaching | Existing daily marks retained; future session marks unique per course registration/session, explicit cancellation and correction history | 17 |
| Results / assessment | Assessment scheme version, marks, moderation, approval, publication; draft marks not projected to students | 18 |
| Finance / accountant | Currency-specific receivable account, immutable balanced posting groups, invoices, payments, allocations and reversals; exact minor-unit arithmetic | 16 |
| Documents / attachments | Owner reference, classification, checksum, content type, size, storage state and authorized download; attachment bytes use a separate resumable protocol | module-specific |
| Audit / oversight | Append-only actor/action/subject/outcome/reason metadata; permission-scoped viewing; never log passwords, tokens or full attachment bodies | cross-cutting |

No permanent delete for admitted students, employment histories, published academic records or posted financial entries through routine screens. Archive and reverse through explicit commands. Retention and legally required deletion policies remain institutional decisions; this is not a legal retention specification.

## Existing system compatibility

| Current concept / code | Target handling |
| --- | --- |
| `schools`, `schoolId`, school binding | Institution remains the tenant. Keep wire/database names initially; display Institution without risky global renaming. Campus IDs never replace tenant IDs. |
| `users`, `memberships`, `devices`, `sessions` | Retain identities and credential history; add membership entitlements, permission revision and explicit person links. No forced account recreation. |
| `owner/admin/staff/viewer` | Versioned legacy policy until a reviewed migration. Owner may seed institution Super Admin; admin mapping requires permission review. Staff/viewer do not automatically become tutor/student. |
| `academicYear`, `term` | Map to years/periods preserving IDs/dates; name/type remains configurable. |
| `class`, enrollment placements | Keep as legacy class/cohort placement history. Do not infer a program, credit, unit or offering from a class name. Explicit mapping required. |
| `student` | Retain identity/admission number; add profile fields incrementally. Never recreate a student to fit the richer schema. |
| `guardian`, `studentGuardian` | Preserve original relationship history; add typed contact/sponsor model and review mapping. Do not turn every guardian into a payer or emergency contact. |
| `attendance` | Keep daily identity, dates, four statuses, voids and placement references. Session attendance is a separate entity; do not silently reinterpret historical daily marks. |
| Frozen outbox, conflicts, receipts/cursors | Preserve operation IDs, request payloads and retry deduplication. Negotiate protocol versions; restricted projections require new subscription-specific cursors and rebootstrap. |
| SQLite profile / credentials | Current profile is one school/account. New user-isolated profiles need a controlled migration, encrypted-key lifecycle and pending-work preservation before switching identities. |

Schema changes must be additive and transactional where possible. Back up before migration; verify row counts, IDs, attendance references, pending requests and conflicts afterward. A client with an unsupported permission/sync protocol fails closed with an upgrade message. A restricted account must never fall back to legacy school-wide pull. Server snapshots, rollback compatibility and client minimum versions must be specified before rollout; no reset-and-reseed migration.
