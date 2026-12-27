# Web 03 - Academics and admissions

This phase brings the existing tertiary academic and admissions services into the online React application. PostgreSQL remains authoritative. Browser sessions replace desktop device credentials on the new routes; historical desktop routes retain their existing authorization.

## Use locally

Start PostgreSQL, the API and the web client as described in the README. Sign in with an institution membership. No tenant, account or academic example is automatically created. The setup command remains the way an operator creates an institution and its owner.

Under **Academic operations**, institution owners and Super Admins can open **Academic configuration**:

1. Create campuses and academic departments. Optionally link an academic department to an employee department.
2. Create a draft certificate/diploma program and its units.
3. Create a curriculum version, select units, semesters, optional credits and prerequisites, then publish it. Published contents remain protected; use **Create next version** to change them.
4. Activate the program. Configure an academic year and its semesters/terms, including optional registration, teaching and examination windows.
5. Create intakes referencing the program, published curriculum, campus and entry period. Create cohorts and optional capacities. Course offerings can reference multiple eligible published curricula.
6. If migrating existing records, use **Legacy mapping** for explicit year/term adoption and class-to-cohort links. Original placements and attendance are preserved. Changed source versions are identified for review.

In **Admissions**, Super Admins and Registrars can work with server-saved enquiries and draft applications. Only the owner/Super Admin configures each intake's required-document checklist. A checklist must exist before applications are created. Checklist revisions affect new applications; existing applications keep their original checklist snapshot.

The application detail shows contact details, intake/cohort, checklist verification, offer conditions and decision history. Available controls follow the lifecycle: submit, review, request information, offer, accept, decline, reject, withdraw, explicitly expire/reopen, or defer to a different intake. Deferral creates a linked server draft and preserves the original application history. Document review records evidence of inspection; it does not upload files.

**Confirm admission** loads potential duplicates for explicit identity review. Select an existing matching student or confirm a new identity with a reason. The server rechecks matches, versions, documents, conditions, offer expiry, intake eligibility and capacity. One PostgreSQL transaction assigns the institution's admission number, creates/links the student, creates a pending program registration and writes the application decision, audit and idempotency receipt. Admission numbers use `SCH-YYYY-NNNNNN` with an institution-wide increasing sequence. Admission does not create a student login or select courses automatically.

## Boundaries and failure handling

- Every browser route authenticates the cookie session and resolves permission from current membership and assignments. Institution IDs in URLs are selectors, not authorization. Registrars cannot author the academic catalog or intake checklists; other roles cannot enter these administration workflows.
- Mutations retain Origin and CSRF checks, strict payload validation, optimistic versions, school-qualified references, audit writes and transaction rollback.
- Catalogs/directories load through revision-checked cursor pages. Search filters the loaded institution catalog in page memory. The existing server context/page limits remain; this is not yet a large-dataset search service.
- Forms and uncertain request identifiers exist only in page memory. There are no offline drafts, local storage, service workers, caches or background synchronization. A lost save response offers **Retry last request**, replaying the identical operation so the server can return its receipt. Resolve uncertain requests before navigating away; reload discards the in-memory request.
- A confirmed save closes its editor and reloads authoritative records. Observed access denial clears feature data and refreshes workspace access. Network failure never reports a successful save.
- No fees, document upload, applicant self-service, public tenant signup, student account creation, course registration or production deployment is introduced here.

## Verification

`npm.cmd run test:web-academics` uses a disposable PostgreSQL database and installed Microsoft Edge. It checks institution and role isolation, browser authorization without desktop credentials, curriculum protection, version conflicts, CSRF, required-document gates, simultaneous admission, duplicate-review changes, receipt replay and responsive browser forms. Its browser workflow creates a campus, saves an application despite a deliberately lost response, reloads the saved draft, reviews documents and confirms admission. Screenshots use disposable fixture data in `dist/ui-review/web-03-*.png`.

The ordinary unit and PostgreSQL regression suites continue to cover the preserved domain/services, including numbering and audit rollback. No migration or user-data seed is required by Web 03.

Validation completed: 46 unit checks; 88 PostgreSQL checks passed with 8 opt-in UI checks skipped in the bulk run; dedicated web, web-admin and web-academics suites passed (5, 7 and 5 checks respectively). Type checking and the web build passed. The academic browser test also proves that refreshing an open editor cannot replace its original version and overwrite a concurrent administrator's changes.

## Next: Web 04 - Students and registration

Build student profiles, contacts/sponsors, program history and semester/course registration. First define registration states and permission boundaries, then implement prerequisites, offering capacity, transfer, withdrawal and readmission with transactional concurrency checks. Keep student accounts separate from academic identity and retain admissions history. Finance follows in Web 05.
