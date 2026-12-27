# Web 17 — student portal and financial self-service

Implemented locally in the independent SERVER and REACT applications. No database migration or deployment is required.

Students can open **My studies & fees** under Teaching & learning. The portal shows their admission identity, KES fee totals, invoices and due dates, receipt history, unallocated payment credit and the chronological account statement. The learning action opens the existing My learning screen for course timetables, personal attendance and published results. Students open an offering there to inspect its results; unpublished assessment marks remain private.

## Authorization and data

`GET /web/student-portal?schoolId=…&workspace=student&legacy=false` requires a tenant browser session, current active membership, an enabled Student workspace linked to exactly one student, and an active, nondeleted student identity in the same institution. The server derives the student ID from that assignment. Client student selectors do not determine authority. Admin and Tutor workspaces cannot use this endpoint, even if the same person also has a Student assignment. Revocation and subscription/tenant lifecycle enforcement use the existing school transaction boundary.

The student response explicitly projects invoice and receipt fields. It excludes employee IDs, internal finance reasons, payment references, unrelated student data and finance command capabilities. Existing finance command permissions remain unchanged. Students cannot post, allocate or reverse transactions.

The portal and staff finance view share one account reader and exact minor-unit ledger calculations. Running balances retain posting order for entries on the same date. Invoice outstanding and account balance are different: unallocated receipts affect the account balance but do not settle an individual invoice. Reversed records remain labelled in history. Negative balances represent credit. KES display uses BigInt without floating-point conversion.

The shared reader retains existing bounds: 1,000 invoices, 1,000 payments, 2,000 allocations, 2,000 statement entries, 100 registrations and a 1 MiB response ceiling. Exceeding a bound returns an explicit context-limit error rather than a truncated statement. Financial pagination and downloadable statements remain future work.

## Online behavior and validation

Requests are abortable and time-limited. Switching workspace remounts the feature; financial data is held only in page memory. Loss of connectivity clears current data through the application-wide online guard. Reconnect using the page Refresh action. There are no offline queues, financial caches or browser storage copies.

Validation uses disposable PostgreSQL fixtures and real Edge acceptance: own-account identity, ignored substituted student selector, cross-tenant denial, Admin/Tutor denial, inactive student denial, revoked sessions, restricted staff finance APIs, exact invoice/payment balances and omission of internal notes/references. Browser coverage exercises mobile layout, network loss/recovery and the published-learning navigation. The existing finance regression checks shared account calculations, allocation, reversal and audit rollback behavior.

Commands: `npm run test:ui:teaching`, `npm run test:integration`, `npm test`, and `npm run check` in SERVER; `npm run build` in REACT. Mobile review image: `SERVER/dist/ui-review/web-17-student-mobile.png`.

## Next phase

Web 18: institution reporting and reconciliation workflows. Provide role-scoped, filterable academic and finance reports, clear reconciliation exceptions and safe exports, with tenant and student privacy checked at every endpoint. External payments, email delivery, production hosting and release remain deferred.
