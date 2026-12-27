# Scholar online migration roadmap

The user-directed independent-app separation supersedes the former workspace layout. SERVER, REACT, ADMIN, WEBSITE and PRINT-BRIDGE each own their manifests and lockfiles; see [current architecture](INDEPENDENT-APPS.md). Deployment/subdomain configuration is deferred. Web 09 implements [plans and subscriptions](WEB-09-SUBSCRIPTIONS.md); Web 10 adds [licence keys and manual SaaS billing records](WEB-10-BILLING-LICENCES.md); Web 11 adds [monitoring and tenant detail views](WEB-11-MONITORING.md); Web 12 adds [mandatory operator MFA, recovery and encrypted local delivery](WEB-12-SECURITY.md). Web 13 adds [guided institution setup and server-checked readiness](WEB-13-SETUP.md). Web 14 adds the [guided student journey](WEB-14-STUDENT-JOURNEY.md) across admission, registration and initial billing. Web 15 adds [role-based institution work queues](WEB-15-WORK-QUEUES.md). Web 16 adds [teaching operations and dated attendance](WEB-16-TEACHING-DAY.md). Web 17 adds [student financial self-service](WEB-17-STUDENT-PORTAL.md). Web 18 adds [institution reports and reconciliation](WEB-18-REPORTS.md). Web 19 implements semester reviews, Registrar progression decisions and guarded closure. Web 20 now implements academic records and transcript issue/revocation. Next is Web 21: institution grading and completion policies. Actual external email delivery and production hardening remain release gates.

The user selected a fully online React + Node.js + PostgreSQL system. Previous Electron handoffs remain historical references and tested business-rule implementations. The old phase sequence does not resume unchanged.

| Phase | Deliverable | Acceptance gate |
| --- | --- | --- |
| Web 01 — Essentials | Responsive React shell, browser sessions, authorized workspaces, real overview and scoped read screens | Real PostgreSQL/Edge tests verify sign-in, role/tenant isolation, mobile layout, reload, logout and refusal to work offline |
| Web 02 — Online administration | Browser activation/recovery, employee/access administration, session/device transition policy, paginated server reads | Super Admin creates/manages staff through audited API commands; removed roles cannot continue; mobile forms handle failed requests honestly |
| Web 03 — Academics and admissions | Migrate existing academic catalog and admissions commands into browser authoring workflows | Published curricula stay protected; application review and conversion retain duplicate safety, numbering and audit rollback; no local drafts/outbox |
| Web 04 — Students and registration | Full profiles, contacts/sponsors, program history, course registration and lifecycle decisions | Prerequisites, capacity, transfers, withdrawal and readmission preserve history and references under concurrent API calls |
| Web 05 — Finance | Fee structures, billing, payments, receipts, allocations and statements | Exact arithmetic, balanced postings and duplicate-safe/reversible operations reconcile under concurrency |
| Web 06 — Teaching and student self-service | Offering assignments, attendance, timetable, assessments/results and Student views | Server scopes protect every page/action; student results are published-only and tutor access follows assignments |
| Web 07 — Operational readiness | Reports, audit exports, backups, recovery, mobile accessibility, security/performance and deployment rehearsal | Representative datasets and recovery drills pass; hosting/release proceeds only when authorized |

Web 08 is implemented locally; see [usage and limitations](WEB-08.md), [operations runbook](OPERATIONS.md) and [tenant architecture](TENANCY.md). It separates platform operators from institution administrators and uses operator-approved owner activation. Web 09 adds plans and subscriptions; Web 10 adds licences and manual billing; Web 11 adds monitoring; Web 12 adds account security and local delivery. Web 13 addresses institution setup and readiness. No installers or VPS changes belong to this migration foundation. No fake modules or inactive sidebar destinations should be presented as implemented features.

All authoritative changes use API calls with server-side permissions, PostgreSQL transactions and confirmation before success is shown. Network failure retains unsaved form values only in page memory; it must not create offline queues or claim a committed result. Idempotent server receipts remain useful for uncertain responses even without offline synchronization. One responsive application serves desktop and mobile browsers, with different permitted workspaces rather than separate native products.

Web 17 implements the Student workspace portal with personal invoices, receipts and fee statements, linking to published learning. See [phase details](WEB-17-STUDENT-PORTAL.md). Web 18 reporting and reconciliation is implemented; Web 19 is now implemented; Web 20 is now implemented; Web 21 policy configuration is implemented; Web 22 is implemented; next is Web 23: repeated-attempt and elective requirements.

Web 18 adds role-scoped enrollment, unpaid invoice and unallocated receipt reports, ledger reconciliation checks and page CSV exports. See [phase details](WEB-18-REPORTS.md).

Web 19 adds published semester evidence, immutable Registrar Progress/Hold decisions and Super Admin semester closure. See [phase details](WEB-19-PROGRESSION.md).

Web 20 adds student academic history, immutable numbered published-results transcripts, revocation and print/PDF layouts. See [phase details](WEB-20-ACADEMIC-RECORDS.md).

Web 21 adds institution-owned grading scales, optional grade points, completion requirements and immutable policy publication. See [phase details](WEB-21-GRADING-POLICIES.md).

Web 22 adds explicit curriculum policy assignment, credit/GPA evaluation and evidence-bound Registrar completion review. See [phase details](WEB-22-COMPLETION-REVIEW.md).
