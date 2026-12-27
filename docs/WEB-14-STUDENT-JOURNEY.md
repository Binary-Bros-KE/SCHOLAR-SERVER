# Web 14 — Guided student journey

REACT now connects the existing application, registration and finance workflows through **Student journey**, under **Student onboarding** in the institution sidebar. This is a tenant-side workflow; ADMIN remains the independent platform control panel.

## Using the journey

1. Owners, Super Admins and Registrars can browse/search applications by applicant name or application reference. Open **Follow journey** to see the current decision, unverified required-document count, unmet-condition count and expired-offer warning. **Review application** opens that actual application in Admissions.
2. Once admission is confirmed, the journey follows its recorded student and program-registration IDs. It displays the existing admission number; it does not allocate another one. Registrars can open the actual student registration, review profile/history, explicitly activate the program and enroll courses using the existing forms.
3. Owners, Super Admins and Accountants can browse student records and review initial billing. Choose a program journey when there is more than one registration. The billing summary is restricted to the selected registration and its intake's entry period. **Review student account** opens that student's finance account and preselects the chosen registration when opening Issue invoice.
4. Return to Student journey after saving changes. The selected journey is retained in page memory while moving between these screens and is fetched again on return. Use **Refresh journey** to check another staff member's changes.

Registration activation and billing are separate decisions. Existing finance rules permit an active student with a pending or active program registration to be billed. Course enrollment is a follow-up, not an invoice prerequisite. The journey does not introduce a new mandatory payment-before-registration policy or automatic financial actions.

## Authorization and API

`GET /web/journey` requires an institution browser session and an authorized Admin workspace, with current membership, tenant lifecycle, subscription and session-revocation checks. Supported roles are Super Admin, Registrar and Accountant; the existing authorized legacy-owner workspace also works.

- `kind=application` is restricted to Super Admin/Registrar. Accountants cannot read application directories or details through this endpoint.
- `kind=student` returns student identity and program progress. Registrars receive no financial amounts or billing summary. Accountants cannot use the links to change admissions or registration; the existing command endpoints retain their own authorization.
- With no `id`, results are UUID-ordered pages of 50, with optional `search` (maximum 200 characters) and `after`. Searches use literal substring matching, including `%` as a literal character.
- With `id`, the service returns the selected application/student journey. Optional `registrationId` must belong to that student and institution. Missing/foreign records return 404; cross-tenant access is denied. No application ID or student ID supplied by the client establishes authority.
- Student detail refuses more than 100 program registrations with `413 JOURNEY_CONTEXT_LIMIT`. It does not silently pick a registration from truncated history.

Billing checks match active fee structures against the chosen program and entry period, with an active program, available period and open year. Initial invoice progress counts only issued invoices for that registration/entry period; reversed invoices are excluded. Invoice, active-allocation and outstanding totals remain exact minor-unit strings from PostgreSQL and BigInt arithmetic. They are not whole-account balances or a claim that all charges have been invoiced. Receipts still require allocation to reduce invoice outstanding amounts.

The journey is a read-only advisory view, not a new command or a guarantee that the next action will succeed. Existing commands recheck intake/date eligibility, documents, duplicate review, cohort capacity, academic references, current versions, fees, balanced journals and numbering. There is no new migration or dependency; schema remains 019. All changes remain online API calls. Connection loss clears displayed records; reconnect and refresh. Tenant identities/configuration remain data-driven. No VPS, hosting, actual email delivery or production payment integration is part of this phase.

## Verification

From SERVER:

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:integration
npm.cmd run test:ui:journey
```

The journey browser command runs the academics/admissions, registration and finance fixtures with Edge enabled. It requires the independent REACT dependencies installed in its own folder. Tests use disposable PostgreSQL and HTTP/browser interaction; this test harness is not a sibling application runtime dependency. From REACT, `npm.cmd run build` checks its own imports and TypeScript before building.

The acceptance coverage includes draft-to-admitted linkage, required-document counts, Registrar/Accountant separation, rejected foreign registration selections, literal search and directory pagination, current-role revocation, closed-calendar fee availability, exact allocation/reversal progress, opening the correct application/student/account, preserved selection, invoice registration preselection, mobile layout and reconnect. Local review screenshots are under `SERVER/dist/ui-review/web-14-journey-*.png`.

Completed local validation: SERVER syntax/import checks and 17 unit checks passed. The full PostgreSQL regression passed 149 checks, with 14 optional checks skipped. The journey acceptance command passed 26 checks across its three fixtures with Edge enabled, with the separate optional restore check skipped. REACT's independent build, TypeScript and import-boundary checks passed. Desktop/mobile journey screenshots were visually reviewed. A historical admitted application with a past offer date was verified not to display an expired-offer warning. The local API readiness and institution frontend returned HTTP 200. These fixtures did not seed or alter the configured local institution database.

## Next phase

Web 15: institution work queues. Give each role actionable, server-filtered lists for applications awaiting review, pending program activation, initial billing and overdue invoice follow-up. Link each permitted item to its student journey and existing command workflow, while keeping academic and finance visibility separate.
