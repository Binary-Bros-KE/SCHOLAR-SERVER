# Direct tenant management

This workflow supersedes the owner-activation UI from Web 08. In ADMIN, open **Tenants → New tenant**. Creation immediately creates the institution, owner membership, Super Admin workspace and trial subscription in one transaction. No activation token, outbound email or second activation screen is involved.

The list shows tenant name/slug, contact, plan, billing status, access status and next due date. Search matches literal name, slug or email; pages contain 50 tenants. A detail screen provides contact/profile editing, subscription/access metadata, Block/Activate and Open tenant. Renewals, invoices and licence keys continue through their existing tabs. Profile email/name edits do not alter account credentials or transfer ownership.

## Creation and account access

Enter the tenant name, slug and contact email. Slugs are suggested from the first word of the name and are editable before saving: AROBISCA TRAINING CENTER → `arobisca`. Names may be shared; slugs must be globally unique. Use 3–63 lowercase letters, numbers or hyphens, starting with a letter and ending with a letter/number. Reserved names such as `www`, `api`, `dashboard`, `admin` and `auth` are rejected. Slugs cannot change after creation, preventing accidental URL reassignment. Existing institutions receive stable `tenant-<uuid>` slugs during migration, preserving their data and memberships.

The contact email is the initial owner's account email. For a new account, provide an initial password of at least 12 characters in the local form. It is hashed, not returned in the response or written to audit details. An existing account retains its current password; creation grants it owner access to this new tenant without changing its other memberships or password. Owner name is optional; a new account receives an institution-derived display name when omitted. Operator authority is required for creation and profile changes.

Contact phone, country, timezone, currency and notes are stored as tenant profile metadata. Existing academic/finance modules retain their previously implemented timezone/currency rules; these profile fields do not silently convert ledger currency or rewrite attendance dates.

Creation defaults to a 14-day trial, visible and editable in the form (1–365 days). No paid plan is required: when none is selected, creation lazily creates/reuses a zero-price Trial plan in the selected currency. This plan and its audit event commit in the same transaction. An existing active plan can instead be selected; its currency must match. This records subscription coverage only; no payment is collected or external service contacted.

## Tenant URLs and scope

Local tenant URL: `http://arobisca.localhost:5173`. Chrome/Edge resolve `*.localhost` to loopback; Vite proxies `/web` to the existing local API. No hosts-file or DNS edit is needed. **Open tenant** uses the local address during local development.

Future URL: `https://arobisca.scholarmanagement.app`. The API understands tenant subdomains beneath `TENANT_BASE_DOMAIN` (default `scholarmanagement.app`), but no public DNS, wildcard hosting or deployment is performed here. Deployed frontend hosting must proxy `/web` to the central server. A trusted proxy must overwrite `X-Scholar-Tenant-Host` from the original frontend request Host, discard any client-provided value, and use `TRUST_PROXY=true` on the API. The local Vite proxy already overwrites this header. Production accepts it only with trusted-proxy configuration; local loopback proxies are accepted for development. Admin retains its separate fixed origin and cookie audience.

Tenant origin/host resolution is validated against the configured domain (or local `*.localhost` on the configured development port). Multi-level labels, reserved slugs, unrelated domains and unknown tenants are rejected. The proxy-preserved host keeps GET requests scoped when Origin/Referer are absent. Login requires membership in that tenant; session workspace choices are filtered to it. A `schoolId` query selecting another tenant is rejected before institution routes execute, even when that same user belongs to both schools. Tenant login shows the institution name. Existing role, membership, subscription, CSRF and lifecycle protections still apply. Blocking a tenant prevents its login/data access; resuming it preserves the existing requirement for fresh institution sessions.

The unbound local institution address remains available for development and existing multi-workspace users. Domain selection is an additional scope boundary, never a substitute for authenticated tenant membership. Legacy pending owner handoff APIs remain compatible for existing records and regression coverage, but are no longer exposed in Admin navigation or institution sign-in.

## API and verification

- `GET /admin/tenants?search=...&after=...`
- `GET /admin/tenants/detail?id=...`
- `POST /admin/tenants/commands`: versioned `create`/`update` commands with operation UUID, tenant UUID, profile and creation access settings. `access.planId=null` selects the free-trial flow; updates use `access=null` and cannot change the slug.

Creation/profile update, owner access, trial subscription, platform audit and idempotency receipt are atomic. Same actor/payload retries return the stored result; changed operation reuse and stale profile revisions fail. Audit failure rolls back account, school, subscription and receipts. Creation does not populate sample students, courses or payments.

Migration: `SERVER/migrations/024-tenants.sql`. Checks: `npm run test:tenants`, `npm run test:ui:tenants`, `npm run test:ui:platform`, `npm test` in SERVER; `npm run build` in ADMIN and REACT. Disposable PostgreSQL/Edge acceptance covers creation, existing-owner reuse, free trials, duplicate/reserved slugs, profile revision conflicts, audit rollback, lifecycle, tenant-labelled login, cross-tenant denial, modal creation and mobile layout. Review images are under `SERVER/dist/ui-review/tenants-*.png`. Test institutions/accounts remain in disposable databases, not the user's local database.
