# Lifecycle specifications

These are proposed command/state rules for later implementation. Every transition needs permission, expected version, idempotency key, effective date where relevant and an audit event. The server revalidates offline commands against current state. Invalid transitions retain actionable error context; no silent data loss or automatic approval.

## Employee and account

Employee status: draft → active → suspended or ended. Suspended may return to active with reason; ended may be rehired through a new dated employment episode. A department/position change appends an assignment rather than rewriting history. Draft employees cannot receive teaching assignments.

Account membership status: invited → active → suspended → active, or revoked. Invitation expiry/cancellation does not delete the employee. Activation verifies a single-use invitation, credential setup and intended membership. Invalid/expired tokens do not create partial active accounts. An identity already belonging to the institution links through a verified administrative process; matching an email alone cannot claim a person record.

```mermaid
flowchart LR
  E[Create employee draft] --> V[Validate number and department]
  V --> A[Activate employment]
  A --> I[Invite linked identity]
  I --> C[Accept invitation and set credentials]
  C --> P[Assign workspace roles and scopes]
  P --> D[Authorize device and offline profile]
  D --> W[Work in permitted workspace]
  W --> S[Suspend access or end employment]
  S --> R[Revoke sessions and invalidate grants online]
```

| Command | Checks and durable outcome | Offline policy |
| --- | --- | --- |
| Create/update employee | Unique institution employee number, valid dates, allowed fields, expected version; do not collect payroll/bank data in the first employee form | Draft capture may be queued; identity uniqueness can require correction after sync |
| Activate employment | Approved identity/profile fields and department assignment; records actor/date | Initial proposal: online confirmation |
| Invite/activate account | Authorized administrator, no privilege beyond issuer, explicit employee link; no plaintext credentials in employee record | Online only |
| Assign roles/scopes | Current issuer authority, known actions, valid scope, workspace entitlement, last-admin safety and permission revision increment | Online only |
| Suspend account | Immediate server session denial, device/grant invalidation, audit reason; employment remains separate | Online only; disconnected device limitation disclosed |
| Suspend/end employment | Explicitly review linked account access and active teaching assignments. Default command also suspends associated employee access in one server transaction; retain records and teaching history | Online confirmation; no ambiguous local claim of revocation |
| Reinstate employee/account | Separate employment and access decisions; no silent restoration of old roles or device tokens | Online only |

An employee who also studies may retain a separately justified student entitlement after employee suspension; suspension UI must show which memberships/workspaces are being affected. Institution-wide membership suspension blocks all its workspaces. The last Super Admin cannot be suspended, revoked, have its final admin assignment removed or be ended without a confirmed successor. Recovery is an audited operator procedure, not a hard-coded master password.

## Application and admission

Keep applicant identity, application review and admission conversion separate. Proposed application path:

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Submitted: required fields complete
  Submitted --> UnderReview: reviewer claims
  UnderReview --> AwaitingInformation: request missing items
  AwaitingInformation --> Submitted: applicant information updated
  UnderReview --> Offered: authorized decision
  UnderReview --> Rejected: reason required
  Offered --> Accepted: conditions satisfied
  Offered --> Declined
  Offered --> Expired
  Accepted --> Admitted: confirmed conversion
  Draft --> Withdrawn
  Submitted --> Withdrawn
  UnderReview --> Withdrawn
```

Conditional offers store explicit unsatisfied conditions; accepting an offer does not waive them. Before conversion, verify intake/program availability, required checks, duplicate identity review and admissions authority. Offer expiry and reopening require explicit commands. Deferral creates a linked application/offer for the target intake rather than replacing the original intake history. Rejection and withdrawal retain reasons with restricted visibility.

`admitApplication` creates or explicitly links one student, assigns an authoritative admission number, creates program registration and records conversion in a single server transaction. Unique conversion per application plus command idempotency prevents two clerks/devices admitting it twice. A failed transaction creates none of those effects. Existing students applying for another program reuse the reviewed identity; simultaneous program enrollment policy remains to be agreed.

Offline reception/admissions can capture drafts and queue submissions. Until online confirmation, display **Admission pending confirmation** and a device-unique provisional reference, never a final institutional admission number or a claim of confirmed admission. No final admission letter or student account activation from provisional state. Number allocation is centralized initially; preallocated offline ranges are a separate possible enhancement.

Document checklist requirements are intake/program-versioned. Store verification decisions separately from files; replacing a file invalidates its verification unless an authorized reviewer reconfirms. Upload status distinguishes metadata saved, file pending upload, available and rejected. Missing bytes cannot be represented as a verified document.

## Student lifecycle

Student identity remains stable. Academic standing belongs to program registration: pending registration → active → deferred/withdrawn/completed. Deferred returns to active through approved resumption; withdrawn readmission creates a new episode linked to the old one. Program transfer closes the prior registration and opens the new one with explicit credit decisions. Completion requires approved academic clearance; any financial clearance condition is a pending institution policy, not an assumed rule.

For each semester, register selected offerings after checking eligibility, offering capacity, duplicate registrations, timetable rules and prerequisite outcomes. Record denied checks and authorized overrides. A unit repeat creates a new course attempt; it never overwrites the previous result. Curriculum versions remain pinned to the relevant registration until an explicit migration/transfer decision. Canceling a registration preserves attendance and posted charges; charge adjustment requires an explicit finance command.

Student self-service initially reads published, authorized records. Requests for contact corrections or registration are separate submitted requests, not unrestricted edits to official records. A pending request never changes official student identity or enrollment before approval. Phase 11 must not expose these later workflows as implemented.

## Fees and receivables boundaries

KES is confirmed as the example currency; initial receivables scope is KES, represented as integer minor units. A charge of KES 30,000.00 is `3000000` minor units. No floating-point amounts, implicit currency conversion or automatic interest/penalties. Fee rules and rounding remain institution policies to approve in Phase 16.

Invoice: draft → posted → partially paid → settled, with adjustments recorded separately. Payment: captured/provisional → confirmed → allocated; allocation may be partial. Refund/reversal: requested → approved/rejected → posted. Failed external confirmation cannot become a confirmed payment. Posting groups balance in one currency; each original transaction and its reversal remain visible. Balances are derived from postings, not editable student fields.

Example: posted semester charges KES 30,000; confirmed and allocated payment KES 12,000; outstanding KES 18,000. A valid KES 2,000 credit reduces outstanding to KES 16,000. Retrying the same payment command on two sync attempts must still produce one KES 12,000 payment. Reversing it requires a reason and approval and restores its net effect without editing the original entry. A bank transfer screenshot alone is not bank confirmation.

Offline collection uses unique operation/payment IDs and clearly marked provisional receipts. Definitive numbering and server confirmation occur on sync. Concurrent devices can receive two genuinely different payments; do not deduplicate just because student, amount and day match. Review suspected duplicate real-world collections explicitly. No finance changes are implemented by Phase 10.
