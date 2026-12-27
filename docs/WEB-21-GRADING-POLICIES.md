# Web 21 — institution grading and completion policy foundation

Implemented locally in SERVER and REACT. Open **Academic review → Grading policies** in an authorized institution workspace. Migration `022-grading-policies.sql` applies on server startup. ADMIN, WEBSITE and PRINT-BRIDGE are unchanged and retain independent package management.

## Institution-owned policy lifecycle

There are no seeded pass marks or active grading defaults. Super Admin and Academic Admin can create a policy draft, edit it with a reason, publish the saved draft, or copy a saved policy into a new independent draft. Registrar and Auditor can read policies and use the calculator. Tutor, Student, Reception and Accountant have no access. Platform operator authority alone grants no institution grading permissions.

Each draft uses an optimistic revision number. Publishing validates the policy again and freezes it permanently, including its name, grade bands and completion requirements. PostgreSQL rejects subsequent updates/deletion of published rows and rejects table truncation. A policy copy has a new ID; its source is recorded in the audit event. Draft revisions and publication increment the revision. There is no deletion workflow. The limit is 200 policies per institution, including drafts and published versions.

## Grading and completion configuration

An institution supplies 2–20 uniquely named percentage bands, inclusive at the minimum. The lowest starts at 0.00%; the highest extends through 100.00%. Minimums must be unique. At least one passing and one failing band are required; higher bands cannot change pass back to fail. Optional grade points use 0.00–10.00 and cannot decrease in higher bands. Percentages and points are integer hundredths in storage and evaluation, so 49.99% and 50.00% are distinct with no floating-point boundary rounding.

Completion configuration records a minimum credit total (0.00–100000.00), requires all required curriculum units, and specifies whether valid recognized prior learning contributes to the credit total. Recognized learning satisfies unit requirements and is excluded from GPA in either choice. Explicit Registrar approval is required. No institution is assigned these rules implicitly.

The calculator reads a saved policy and requires its exact current revision. It works for drafts and published policies, returns one grade/pass outcome and optional grade points, and rejects stale revisions. Unsaved form edits do not affect it. The UI requires saving edits before publication and asks for explicit publication confirmation.

## Deliberate phase boundary

These are policy definitions and a calculator. This phase does **not** assign policies to curricula or students, recalculate published results/transcripts, compute cumulative or credit-weighted GPA, decide resit treatment, graduate students, alter program status, or issue awards. Existing Registrar Progress/Hold decisions remain unchanged. Existing immutable transcript snapshots are unchanged. The UI explains this boundary.

Web 22 will add explicit curriculum-policy assignment and a student completion review using published results, curriculum credit requirements and valid recognized learning. Its evidence must define treatment of electives, repeated attempts and missing credits before any cumulative GPA or award can be authoritative. Registrar approval will remain explicit; a calculator result is never an award.

## API and transaction behavior

- `GET /web/grading-policies` returns only the selected institution's policies and a server-computed management capability.
- `POST /web/grading-policies/commands` accepts `operationId`, `action` (`save`, `publish`, `clone`), `policyId` (null for a new draft), `version` (0 for a new draft), `policy` (null for publish/clone), and a required reason.
- `POST /web/grading-policies/preview` accepts a policy ID, its revision as `version`, and `scoreHundredths` (0–10000).

Standard browser session, tenant membership/lifecycle/subscription, workspace, origin and CSRF checks apply. Every lookup qualifies the institution ID. Per-institution head locks serialize commands, and policy change, revision, audit record and idempotency receipt commit atomically. Replaying an identical command by the same actor returns its receipt; altered reuse is rejected. An audit failure rolls the whole command back. Input bodies are limited to 32 KiB. UI requests time out and use no offline queues, persisted policy cache or background services. Uncertain requests retain an exact retry command in page memory; after leaving the page, inspect saved policies before issuing another action.

## Verification

`SERVER`: `npm run test:grading`, `npm run test:ui:grading`, `npm test`, `npm run check`. `REACT`: `npm run build`.

Disposable PostgreSQL checks cover tenant boundaries, role separation, exact grade boundaries, stale revisions, competing edits/publication, immutable publication, command receipts and audit rollback. Headless Edge checks cover policy copying/editing/publication, saved-policy calculation, Registrar read-only controls and a 390px mobile viewport. Test services shut down after the run. Review screenshots are generated under `SERVER/dist/ui-review/web-21-policy-desktop.png` and `web-21-policy-mobile.png`.

Next: **Web 22 — curriculum policy assignment and student completion review**.
