# Web 22 — curriculum policies and completion review

Implemented locally in SERVER and REACT with migration `023-completion-review.sql`. Open **Academic review → Completion review**. ADMIN, WEBSITE and PRINT-BRIDGE remain independent and unchanged.

## Policy assignment

Super Admin and Academic Admin can assign a published grading policy to a published curriculum in their institution. No policy is assigned by default. A reason and confirmation are required: assignment applies to completion reviews for all registrations using that curriculum, including existing registrations. A versioned replacement retains immutable assignment history and makes previous completion decisions stale. Restoring an earlier policy still requires a fresh decision. Reassignment never changes published teaching results, transcript snapshots or registration curriculum IDs.

## Academic evaluation

The searchable directory lists 25 student program registrations per page. A selected review uses its actual curriculum, assigned policy, registered courses, current publications and valid recognized prior learning. Results must match both the course registration and student ID. Draft marks and withdrawn publications cannot supply a score.

Every required unit must have one passing published registered attempt or valid recognized learning. Withdrawn course registrations and invalidated recognized learning do not satisfy requirements. Earned credits count each satisfied curriculum unit once. Recognized learning contributes credits only if the policy permits it, and never contributes GPA points. Missing credit values block approval; explicit zero values are respected. The configured minimum credits must be reached, and the student/program registration must be active with a published matching curriculum.

Optional GPA is credit-weighted across unambiguous registered published attempts, including failing grades. Integer hundredths and BigInt weighted totals provide exact calculation with one final half-up rounding to two decimals. Recognized learning is excluded from numerator and denominator. Ambiguous evidence, missing credits, unpublished registered attempts or a zero denominator withhold GPA. A displayed GPA describes available published results, not an award classification or satisfaction of every completion requirement.

As requested, repeated registered attempts, overlapping prior-learning/registered evidence, elective groups and evidence outside the curriculum require Registrar review. This version cannot approve these cases: it does not select attempts, invent elective quotas or choose combinations. Staff can record a Hold while explicit institutional rules are prepared. Passed elective credits may appear in the provisional total, but the flag still prevents approval and suppresses GPA. The UI explains this restriction.

## Registrar decisions

Super Admin and Registrar can record **Approve completion evidence** when requirements are met, or **Hold** while evidence remains incomplete. Both require a reason and confirmation. Registrar cannot assign policies. Academic Admin and Auditor can read reviews but cannot decide them. Student, Tutor, Accountant and Reception cannot access these routes. Platform authority alone grants no institution academic permission.

The server recomputes evidence under the established admission → academic → registration → teaching → grading → completion lock order. Commands require the current fingerprint and decision revision. Changed policy assignments, course/registration records, recognized learning, publication withdrawal/correction and relevant identity/catalog changes reject stale submissions and mark prior decisions stale on read. The old decision remains in history; it is not presented as a current approval after its evidence changes.

Each decision appends an immutable evidence snapshot and history event. The UI displays past reasons and timestamps. Assignment and decision history reject updates, deletion and truncation. Changes, head revision, audit event and command receipt commit atomically. Audit failure rolls everything back. Identical retries by the same actor return the original receipt; altered operation reuse is rejected.

Approval records an academic review. It does not change program status, prevent future enrollment, issue an award/certificate, settle fees or rewrite transcripts. A future award workflow must revalidate the evidence before using an approval.

## API and limits

- `GET /web/completion/catalog`: curricula, published policies, current assignment revisions and role capabilities.
- `GET /web/completion?search=...&after=...`: paginated registration directory; literal search up to 200 characters.
- `GET /web/completion?registrationId=...`: academic evaluation, fingerprint, decision currentness and decision history.
- `POST /web/completion/commands`: `assign` takes operation UUID, curriculum ID, policy ID, expected assignment revision and reason. `decide` takes operation UUID, registration ID, expected decision revision, fingerprint, `approve`/`hold` and reason.

Standard verified browser session, institution membership/lifecycle/subscription, workspace roles, origin and CSRF checks apply. Joins qualify the institution. Browser responses project academic identity fields and omit private student contact data and external-learning evidence text. Requests time out. The existing app connection guard clears institution views on network loss; there is no offline cache or queue. Unconfirmed commands retain their exact retry body only in page memory. After leaving the page or an uncertain reconnect, inspect saved history before issuing another action.

Bounds: 500 curricula; 200 published policies; 1,000 course and 1,000 recognized-learning records per registration; 200 assignment revisions per curriculum; 200 decisions per registration. Source snapshots are at most 850,000 bytes, detail responses 1 MiB, and command bodies 16 KiB. Exceeding a bound is an explicit error, never silently truncated completion evidence.

## Verification

SERVER: `npm run test:completion`, `npm run test:ui:completion`, `npm test`, `npm run check`. REACT: `npm run build`.

Domain checks cover weighted GPA, failing results, missing credits, unpublished evidence, recognized-learning treatment, invalidation, repeated evidence, electives and withdrawn attempts. Disposable PostgreSQL checks cover tenant/workspace boundaries, assignment authority, publication requirements, complete/incomplete evidence, Registrar approval, stale versions, identical/altered retries, competing decisions, audit rollback, immutable history, recognized-learning invalidation and result withdrawal. Existing progression and transcript workflows run in the same fixture. Edge exercises confirmed reassignment, approval, mobile Registrar Hold and role-specific controls. Screenshots: `SERVER/dist/ui-review/web-22-completion-desktop.png` and `web-22-completion-mobile.png`.

Next: **Web 23 — explicit repeated-attempt and elective requirements**, allowing Registrar resolution of flagged cases using institution-defined rules.
