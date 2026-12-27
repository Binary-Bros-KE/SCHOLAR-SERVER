# Web 18 — institution reports and reconciliation

Implemented locally in SERVER and REACT. Open **Reporting → Reports & reconciliation** in an authorized Admin workspace. Existing Reports & audit remains available separately. No migration, dependency addition or deployment is required.

## Reports

- Program enrollment: pending registration, active, withdrawn and transferred program registrations; admission date is determined in Africa/Nairobi.
- Unpaid invoices: issued invoices with a positive remaining balance after active allocations, including inactive students and withdrawn registrations. Overdue means due before the current school date; invoices due today remain current.
- Unallocated receipts: posted payments with positive unapplied credit. Reversed payments and voided allocations do not contribute.

Filters support literal name/reference/description search, applicable status and an inclusive date range. The date range selects admission date, invoice issue date or payment date according to the selected report. Balances are current, not historical balances as of the end date. Clearing filters retains the selected report. Changing report clears incompatible filters.

Counts and financial totals cover all matching records, independent of pagination. Each response contains at most 50 records, with a UUID cursor and a 1 MiB response ceiling. Count, rows and filtered amount totals share a SQL snapshot. Finance reads take the existing shared finance-head lock, preventing posting changes while the report and reconciliation checks are read. Each new page is a fresh live request; this is not a frozen multi-page export.

## Permissions and reconciliation

Super Admin and authorized legacy owners may read all three reports. Registrars and Academic administrators may read enrollment only. Accountants may read unpaid invoices and unallocated receipts. Auditors may read all three. Tutor, Student, Reception and platform-only sessions receive no authority from these routes. Membership, tenant status, subscription and browser session checks use the existing school transaction boundary. Client school/workspace parameters never establish authority.

Financial reports include four all-time institution checks, independent of filters: student-control balance versus issued invoices less posted receipts; overall ledger imbalance; unbalanced journals; and active allocations linked to reversed or mismatched invoice/payment records. Nonzero figures display an explicit review message. The report never repairs ledger records or posts adjustments. These are specific integrity checks, not a claim that every institution account or bank statement has been reconciled. Unallocated credit is legitimate follow-up work, not inherently an accounting error.

API: `GET /web/reports?schoolId=…&workspace=admin&legacy=false`, with optional `kind=enrollment|debt|credit`, `search`, `status`, `from`, `to`, `after`. Unauthorized report types are denied server-side. Enrollment responses contain no financial reconciliation figures or amounts.

## Export and online behavior

The CSV action exports only the currently displayed page, up to 50 records, with exact KES minor-unit columns. Cells are quoted and embedded quotes escaped; formula-like text is neutralized before spreadsheet use. Internal payment references, arbitrary finance notes, employee identities and unrelated tenant records are omitted. Exports contain personal student data and are initiated explicitly by the authorized user.

No financial report cache or offline queue is introduced. Requests time out, abort on navigation and clear displayed data on connection loss. Reconnect using the application Refresh action. Filters and data remain in page memory only.

## Verification and next phase

SERVER: `npm run test:reports`, `npm run test:ui:reports`, `npm run check`, `npm test`. REACT: `npm run build`.

Disposable PostgreSQL fixtures cover role and tenant boundaries, malformed filters, literal search, inclusive date ranges, pagination without repeats, exact remaining balances after allocation/reversal, reconciliation exceptions and omission of private fields. Real Edge coverage exercises mobile rendering, report selection, downloaded CSV including formula protection, pagination, network loss/recovery and access revocation. Mobile review artifact: `SERVER/dist/ui-review/web-18-reports-mobile.png`.

Next: Web 19 — semester close and academic progression, including explicit approval rules for progression and transcript workflows. Deployment, external payments and external message delivery remain deferred.
