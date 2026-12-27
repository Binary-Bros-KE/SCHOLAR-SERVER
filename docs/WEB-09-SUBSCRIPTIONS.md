# Web 09 — Platform plans and tenant subscriptions

Implemented locally in the independent SERVER and ADMIN applications. Institution-facing errors belong to REACT. No shared packages, payment provider, licence keys, deployment or scheduled billing service were introduced.

## Use

Sign in as a platform operator at ADMIN (normally http://127.0.0.1:5174).

1. Open **Plans**, create a plan and copy its ID. Set a name, integer price in minor currency units, three-letter currency and billing interval (1, 3, 6 or 12 months). KES is a form default, not an institution setting. For example, 125000 minor units means KES 1,250.00.
2. Open **Subscriptions**. Each institution is listed even if it has no subscription. Assign an available plan, explicit start/end dates, Trial or Active status and an optional 0–30 day grace period. Dates entered use the operator device timezone and are sent as UTC timestamps.
3. Renew/change coverage using the current version. Renewal replaces coverage dates; include remaining paid coverage in the dates you authorize. The plan interval is a pricing description, not an automatic renewal scheduler. No payment is collected or verified by assigning Active status.
4. Cancel to block workspace API access immediately. Renew to restore coverage. Tenant suspension is independent and always takes precedence: renewal does not resume a suspended institution.

Every decision requires a reason and writes an append-only platform audit record in the same transaction as the change and its idempotency receipt. Failed/uncertain requests can be retried with the original operation ID. A changed payload or actor cannot reuse that receipt. Version checks reject stale edits.

## Access policy

- Newly activated operator-created institutions require an assigned subscription before workspace access.
- Institutions that existed before this change, and institutions created through the privileged legacy provisioning tooling, retain access while **Unassigned**. This compatibility status is shown explicitly in ADMIN. First assignment permanently enables subscription enforcement; there is no UI operation to bypass it again.
- Trial and Active allow access from the start timestamp up to, but excluding, the end timestamp. Afterward, the configured grace interval allows access until its exclusive deadline. Future coverage, expiry, cancellation or a required missing subscription return HTTP 423 / `SUBSCRIPTION_REQUIRED`.
- Checks run on the server for each authorized institution operation through `withSchool`, covering institution reads and writes for all workspaces. Browser sign-in, institution selection, logout and platform administration remain available. The API uses its clock, not the browser clock.
- Subscription changes take the same exclusive per-school transaction lock used by tenant lifecycle changes. They wait for existing institution operations, then affect subsequent requests. Automatic expiry is checked at authorization time; a request already authorized may finish.
- Existing subscriptions snapshot plan name, price, currency, interval and version. Editing or retiring a plan does not change existing agreements. Retired plans cannot be newly assigned or used for renewal.
- Cancellation/expiry retain records and do not revoke the account identity. Renewal can restore an existing valid browser session's access. Administrative suspension still follows its stronger session-revocation policy.

## Storage and boundaries

Migration 017 introduces `platform_plans`, `platform_subscriptions` and `schools.subscription_required`. No existing rows are assigned a paid plan automatically. The current subscription is versioned; historical operator decisions remain in platform audit and command receipts. This is not an accounting ledger or a complete invoice/payment history.

Operator-only `/admin/platform` sections `plans` and `subscriptions` provide paginated catalogs (100 records). `/admin/platform/commands` accepts `plan.create`, `plan.update`, `subscription.assign`, `subscription.renew` and `subscription.cancel`. Tenant cookies, tenant roles and `/web` routes cannot administer them. School student fees remain completely separate.

## Verification and next phase

The platform PostgreSQL integration fixture exercises missing subscriptions, assignment, trial access, immutable price snapshots, stale versions, actor/payload-bound retries, cancellation, expiry, grace, scheduled coverage, retired plans, renewal and cross-tenant isolation. The opt-in Edge fixture creates a plan and assigns trial coverage through ADMIN before opening the newly activated institution on a mobile viewport.

Next: licence key issuance/redemption and manual SaaS subscription payment records, with a defined invoice/payment ledger and reversals. Payment automation, module entitlements, usage caps, public checkout, email delivery, operator MFA and deployment remain future work. Current plans cover whole-system time access; they do not promise configurable module restrictions or seat limits.
