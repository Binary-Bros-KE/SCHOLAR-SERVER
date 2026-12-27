# Web 13 — Institution setup and readiness

Institution owners and institution Super Admins can open **Institution setup** in REACT, from its own sidebar category or the overview button. This is institution administration; ADMIN remains the separate platform control panel.

## Guided workflow

1. Create a campus, academic department, program and teaching units; publish the curriculum.
2. Create an open academic year, its planned/open entry period, and an intake.
3. Review employee departments and enable a colleague's access through the existing employee workflow. These are advisory tasks: the owner can begin admissions without creating another account.
4. Select an intake, inspect its academic dependencies, open status, admissions window, explicit document policy and active admission-reviewer access.
5. Follow the configuration links to the real authoring screens. Return to Institution setup or select **Check readiness** to read the saved records again.

Each foundation step opens the appropriate academic record type. The document-policy link opens the selected intake's actual checklist, including an explicitly empty checklist. Saving still uses the existing authenticated, audited commands. The readiness page cannot publish curricula, grant access or admit students.

## API and scope

`GET /web/setup/readiness?schoolId=UUID&workspace=admin&legacy=false` requires an authenticated institution browser session and Super Admin authorization. The existing authorized legacy-owner workspace is also supported. Optional `intakeId` selects a specific institution intake; optional `after` pages through intake UUIDs, 100 per page. Cross-tenant selections are rejected. Platform sessions, Registrars, reception staff, Tutor and Student workspaces do not gain setup administration access.

The service uses the existing tenant lifecycle, active-membership, subscription and revoked-session checks. It derives progress from saved PostgreSQL data; there is no stored checklist or user-controlled completion flag. One SQL statement reads the academic graph, document policies, fee pairs and staff totals together. More than 2,000 academic records, policies or distinct active program/period fee pairs returns `413 SETUP_CONTEXT_LIMIT`, rather than silently reporting readiness from an incomplete graph. Larger-institution setup review needs a future query/pagination extension; individual modules remain available under their existing limits.

Intake checks follow that intake's own references, not unrelated complete records elsewhere in the institution. A usable published curriculum belongs to its program and references active units; the program references an active department. The campus must be active. An open academic year with a planned or open entry period is valid during admissions. Date windows are inclusive and evaluated using the server's Africa/Nairobi date. An unset date imposes no restriction.

An explicitly saved zero-document policy is valid. A missing policy still needs an explicit configuration decision. Reviewers must have active membership and authorized Super Admin/Registrar access; linked inactive employees are excluded. Draft employees and pending invitations do not count as enabled colleagues. Active cohorts and matching student fee structures are displayed as follow-up tasks, separate from admission setup readiness. Student fees remain separate from platform subscription billing.

Readiness is an advisory snapshot, not a guarantee of a future admission or an authorization token. Every command rechecks its own rules. Refresh after another administrator changes records. Connection loss clears current records; reconnect and refresh. No browser persistence, offline queues, service-worker data cache, new dependency or schema migration was added. The configured database remains at migration 019.

## Validation

From SERVER:

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run test:integration
# Real Edge desktop/mobile workflow, including setup links and reconnect:
$env:SCHOLAR_WEB_ACADEMICS_E2E = '1'
node --test integration/web-academics.test.js
```

From REACT: `npm.cmd run build` includes the independent import-boundary and TypeScript checks. Integration tests use disposable PostgreSQL, not the configured local institution database. Browser review images are generated locally under `SERVER/dist/ui-review/web-13-setup-*.png`.

Completed local validation: SERVER syntax checks and 17 unit checks passed; PostgreSQL regression passed 146 checks with 14 optional checks skipped. The separate Edge academics/setup run passed all eight checks, including desktop/mobile setup navigation, the selected checklist, connection loss/reconnect and the existing academic/admission workflow. REACT's independent build, import boundary and TypeScript checks passed. Desktop and mobile screenshots were visually reviewed. The local API readiness and institution frontend returned HTTP 200. No accounts or records were added to the configured local database by these fixtures.

## Next phase

Web 14: guided first-student onboarding across application review, admission, program registration and initial billing. Connect the existing workflows with a server-checked student journey and actionable missing prerequisites, preserving Registrar/finance separation, admission numbering and exact fee accounting. Deployment and external email transport remain separate release work.
