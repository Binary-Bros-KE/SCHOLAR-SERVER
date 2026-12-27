# Web 15 — Institution work queues

Open **Work queues** under **Student onboarding** in REACT. The server supplies the queues available to the signed-in institution role. Each list has literal search, a filtered total, pages of 50 and links to the actual student journey. Overdue invoices also open the student's finance account with the selected invoice marked for review.

## Queue definitions

| Queue | Roles | Included work |
| --- | --- | --- |
| Admission follow-up | Super Admin, Registrar | Applications in submitted, under review, awaiting information, offered, accepted or expired states. Enquiries and drafts stay in Admissions; admitted and other closed decisions leave this queue. An application-status filter narrows these states. |
| Pending program activation | Super Admin, Registrar | Pending program registrations. Inactive student identities remain visible with a lifecycle warning so the Registrar can investigate. Activated, withdrawn and transferred registrations leave this queue. |
| Initial billing | Super Admin, Accountant | Active students with pending or active programs and no issued invoice for the registration's intake entry period. This identifies initial billing work even when fee setup is still missing; it does not claim every applicable fee has been charged. Reversing the only current entry-period invoice returns the registration to the queue. |
| Overdue invoices | Super Admin, Accountant | Issued invoices due strictly before today's Africa/Nairobi date with an outstanding balance after active allocations. This includes inactive students and withdrawn programs because those states do not extinguish existing debt. Reversed or fully allocated invoices are excluded; voiding an allocation restores outstanding debt. |

An authorized legacy owner receives the Super Admin view. Accountants cannot request application/activation queues or their totals. Registrars cannot request billing/overdue queues or their amounts. Auditor, reception, academic administrator, Tutor and Student workspaces do not receive these administrative queues in this phase. Tenant names and all task data come from the selected institution.

## Online workflow

Select a queue, search by name, student/application reference, program or intake, and use **Open journey** to review the existing records. Overdue search also accepts the invoice number. **Review invoice** opens the actual student's account and labels that invoice **Selected from Work queues**; staff review its current balance before posting anything. This direct account link is useful for invoices outside the registration's original entry period, while the student journey's initial-billing summary continues to describe its entry period.

Search/filter/cursor selection stays in page memory while navigating to a journey or account and back. Changing workspace clears it. Refresh recomputes eligibility. A task can disappear when a colleague completes the action; every command still checks current permissions, versions and business rules. The queue itself is read-only. Connection loss clears records; reconnect and refresh to fetch current work. An empty queue describes its particular filters, not completion of every institution task.

On phones, queue rows become labeled cards with their action buttons visible alongside the task details. Desktop keeps the tabular comparison.

## API and boundaries

`GET /web/work-queues?schoolId=UUID&workspace=admin&legacy=false` uses the existing institution browser session, active membership, current role, tenant lifecycle, subscription coverage and revoked-session checks. Platform control-panel sessions remain separate.

Optional parameters:

- `queue`: admissions, registration, billing or overdue. Omit it to select the first queue allowed for the current role.
- `search`: a literal case-insensitive substring, maximum 200 characters. Percent signs are ordinary characters, not wildcards.
- `status`: one of the admission-follow-up states, valid only for the admissions queue.
- `after`: the last returned UUID cursor. Pages are UUID-ordered, capped at 50, with a next cursor when more records exist.

Unknown selectors and malformed filters are rejected. An otherwise valid queue outside the current role returns 403. Responses contain only the allowed queue definitions and the selected queue's records/filtered total. Records and that total are computed in one PostgreSQL statement; the total includes all matches, not only the page after the cursor. Counts and monetary values remain exact strings. Dates and overdue classification use the server's Nairobi date. Unallocated payments do not reduce invoice outstanding amounts.

Cursor pages are live views, not a frozen export. When work changes between requests, refresh or return to the first page. Global counts/search may scan matching institution records; production-scale query performance remains part of the deployment rehearsal. The current database statement timeout still bounds requests.

SERVER, REACT and ADMIN remain independently managed applications. No runtime sibling imports, dependencies or schema migration were added; schema remains 019. No configured institution was seeded by the fixtures. This phase runs locally.

## Verification

From SERVER:

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:integration
npm.cmd run test:ui:queues
```

The queue browser command uses the existing three-fixture journey harness and enables real Edge workflows for academics/admissions, registration and finance. It requires the independent REACT installation and disposable PostgreSQL. It is a development acceptance harness, not a runtime dependency. From REACT, `npm.cmd run build` checks imports and TypeScript before building.

Coverage includes role/tenant isolation, role revocation, suspension/subscription blocking, queue entry/exit during actual application/registration/invoice transitions, bounded pagination, literal search, Nairobi due-date boundaries, unallocated receipts, allocations/voids, inactive-student debt, invoice reversal, selected-record links, retained filters, mobile layout and reconnect. Local screenshots are generated at `SERVER/dist/ui-review/web-15-queues-*.png`.

Completed local validation: SERVER syntax/import checks and all 17 unit checks passed. The full PostgreSQL regression passed 151 checks with 14 optional checks skipped. The final queue acceptance command passed 28 checks with its separate optional restore check skipped, including desktop/mobile invoice navigation and reconnect. REACT's independent build, import boundary and TypeScript checks passed. Desktop/mobile screenshots were visually reviewed. Local API readiness and the institution frontend returned HTTP 200. All fixtures used disposable databases.

## Next phase

Web 16: teaching operations and daily attendance. Extend the guided role-specific experience to academic administrators and tutors: assigned offerings, upcoming timetable sessions, attendance marking and assessment follow-up, using the existing scoped teaching commands.
