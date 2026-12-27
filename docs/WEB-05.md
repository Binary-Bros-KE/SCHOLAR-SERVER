# Web 05 - Finance

Finance is available in the admin sidebar for the selected institution. This phase implements KES fee structures, explicit invoices, manually recorded receipts, allocations, student statements, linked reversals and institution totals. It does not move funds or contact a payment provider.

## Permissions

| Role                                                         | Access                                                                                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Institution owner / Super Admin                              | Read finance; create/activate/archive fee structures; issue invoices; record and allocate payments; void allocations and reverse documents |
| Accountant                                                   | Read finance; issue invoices from activated structures; record and allocate payments                                                       |
| Auditor                                                      | Read finance, student financial accounts and receipts; no mutations                                                                        |
| Registrar, Reception, Academic Administrator, Tutor, Student | No access to these finance administration APIs                                                                                             |

Permissions are resolved from current institution membership and workspace assignment on every request. Sidebar visibility is not authorization. A Super Admin is institution-specific, not a platform administrator. Accountant actions do not grant access to student emergency contacts or sponsor profiles.

## Local workflow

1. Open **Finance > Fee structures** as an owner/Super Admin. Create a structure for an institution program and academic period, with one to thirty uniquely coded charges. Amounts are KES with at most two decimal places. Draft structures can be edited; activate when approved. Activated structures are locked apart from archival; use a new structure for changed charges.
2. In **Student accounts**, find the student and open their account. **Issue invoice** selects a pending/active program registration, an activated matching structure and a due date. It snapshots the charge descriptions/amounts and assigns an institution-specific `INV-YYYY-NNNNNN` number. Billing is explicit; admission and enrollment do not generate charges automatically.
3. **Record payment** records money already received. Select cash, bank or mobile money, enter the amount, payment date, transaction/cash-voucher reference and reason. It creates a numbered `RCP-YYYY-NNNNNN` receipt and unallocated student credit. There is no bank/M-Pesa integration or pretend provider verification.
4. **Allocate payment** applies available receipt credit to an outstanding invoice for the same student. Partial payments, several receipts per invoice, several invoices per receipt and unallocated prepayments are supported. Overpayment remains unallocated credit; the system does not send refunds.
5. View the student statement and totals. Positive net student balances are owed to the institution; negative balances represent credit. Outstanding invoices minus unallocated receipts equals the net student-control balance. Reversed documents remain in history but do not contribute to current invoiced/collected totals.
6. **View receipt** displays the institution, student, admission number, amount, method, calendar date, canonical reference and current retrieved status. **Print receipt** uses a print layout that excludes navigation and other account content. A reversed receipt is marked as reversed. Printed documents are snapshots, not live or signed provider confirmations.

An institution may issue one current invoice per fee structure, program registration and period. A reversed invoice can be reissued explicitly with a new number. Different structures represent separate explicit charges; duplicate semantic charges across separately created structures are not inferred.

Payment references are normalized to uppercase with whitespace removed. An institution cannot reuse the same reference for the same method, even after reversal. Cash requires a distinct voucher reference. These checks and operation receipts prevent accidental replay, but cannot establish whether manually entered money was actually received.

## Corrections and ledger integrity

Posted invoices and receipts cannot be edited or deleted through the API. A Super Admin first voids any active allocations, then reverses the invoice or payment with a reason. The original journal stays intact and an opposite linked journal is added. Reversing a payment corrects the institution record; it does not transfer a refund. Reallocation creates a new allocation and retains the voided allocation with its reason and reviewer.

Invoices debit student control and credit fee income. Receipts debit the selected collection account and credit student control. Allocations change settlement balances, not journal balances. This is an initial student-fee subledger and fixed account mapping, not a complete institution general ledger or revenue-recognition policy.

Amounts are exact integer minor units. Inputs reject fractions of a minor unit, non-integers, zero, negative values, exponential notation and unsafe totals. Each document and fee-structure total is capped at 1,000,000,000,000 minor units (KES 10 billion). PostgreSQL BIGINT stores individual postings, aggregate calculations use exact PostgreSQL numeric/JavaScript BigInt arithmetic, and API aggregate balances are decimal strings. The browser formats integer values without floating-point currency rounding. Calendar dates are returned as date strings, avoiding timestamp/timezone day shifts.

Migrations `011-finance.sql` and `012-finance-journal-sealing.sql` add tenant-qualified finance tables, command receipts and immutable journals. A deferred constraint checks each journal has at least two entries and nets to zero at commit. Journal entries can be inserted only in the transaction that creates their journal; posted entries cannot later be appended, edited or deleted. This uses PostgreSQL's documented [constraint-trigger behavior](https://www.postgresql.org/docs/17/sql-createtrigger.html).

Finance commands share the admission-then-academic lock order before taking the institution finance lock. This serializes billing/allocation/correction decisions and preserves program-reference checks. Versions reject stale forms; operation IDs bind the exact actor and payload to a durable receipt. Audit failure rolls back the document, journal, counters, allocation state and command receipt. Invoice and receipt sequences are independent, institution-wide and increasing; they do not reset each year.

Every authoritative change requires an API call. Uncertain responses retain the exact command in page memory for **Retry last request**. Resolve it before navigating away. Reload, navigation, sign-out or a connection lock can discard page memory. There are no offline drafts, payment queues, service workers or background sync.

## Verification and limits

Run `npm.cmd run test:web-finance`. It uses disposable PostgreSQL and installed Edge to exercise permissions, tenant-forged references, CSRF, exact cents, duplicate billing/references, receipt replay, concurrent allocation, cross-student denial, reversal gates, sealed/balanced journals, audit rollback, browser fee creation/billing/payment/allocation, lost-response recovery, calendar dates, mobile layout, reload and print output. Fixture screenshots/PDF are in `dist/ui-review/web-05-*`. Fixtures never seed the configured institution database.

The current account view is bounded to 1,000 invoices, 1,000 receipts, 2,000 allocations, 2,000 statement rows, 100 program records and a 1 MiB response. It refuses oversized details instead of silently showing a partial financial balance. Student search is server-paginated, fee structures use revision-checked catalog pages, and institution totals are computed server-side. Large account statement pagination/exports are future work.

Completed validation: 50 unit checks passed; the complete PostgreSQL regression run passed 100 checks with 10 opt-in UI checks skipped. The dedicated finance suite passed all 7 checks, including its real Edge workflow and calendar-date assertions. Type checking and the web build passed. The configured local API readiness and web endpoints both returned HTTP 200.

This phase is KES-only. It does not implement tax invoices or tax reporting, discounts/waivers/credit-note policies, refunds, scholarship accounting, bank reconciliation, payment-provider callbacks, fiscal-period closing, expenses/payroll, chart-of-account configuration, automated bulk invoicing, institution subscriptions or public student payment access. Review those policies and operational controls before production financial use. No installer, publication or VPS change is included.

## Next: Web 06 - Teaching and student self-service

Use registered course offerings as the basis for tutor assignments and authorized rosters. Then add attendance, timetable, assessment definitions, moderated/published results and student views. Keep result publication separate from draft marking, and define who may view student balances before adding financial self-service. Preserve tenant and offering scope on every read and command.
