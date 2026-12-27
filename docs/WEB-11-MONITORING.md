# Web 11 — Platform monitoring and institution details

Implemented locally in SERVER and ADMIN. REACT, WEBSITE and PRINT-BRIDGE are unchanged. The applications keep their independent package management. No dependencies, database migration, accounts or production services were added; the local schema remains at migration 018.

## Use

Sign into ADMIN at http://127.0.0.1:5174. **Monitoring** is now the initial platform view.

- Summary cards show institution count, suspended institutions, started coverage ending within seven days, and pending unexpired licence keys. Coverage-ending alerts exclude suspended institutions and cancelled subscriptions. Pending-key counts describe issued unused keys; payment or coverage changes may still prevent redemption.
- Subscription counts distinguish Required, Unassigned, Scheduled, Trial, Active, Grace, Expired and Cancelled. These counts include suspended institutions; lifecycle and coverage are separate decisions. Owner onboarding counts distinguish pending, expired, activated and revoked handoffs.
- Billing totals show invoiced amounts, recorded payments, reversals, net recorded amounts and outstanding balances, grouped by currency. All displayed amounts are exact integer **minor units**, with digit grouping. Voided invoices are excluded from invoice/outstanding totals; original payments and reversals remain visible in their historical totals. These are subscription bookkeeping totals, not revenue recognition or institution student fees.
- Search the **Tenant directory** by case-insensitive institution name substring or full institution UUID. `%` and `_` are literal search characters. Combine lifecycle and subscription filters, then select **Apply filters**. Totals describe all matching institutions; each page contains at most 100 rows, ordered by UUID.
- Choose **View institution** for its owner contact, lifecycle state, current agreed subscription, currency-separated billing totals, onboarding, invoices, payments/reversal reasons, licences and activity. Detail sections are independently paginated. No management action is triggered by viewing a record. Existing action screens remain in their corresponding platform tabs.
- **Activity** includes platform decisions whose subject is the institution, its onboarding handoff, invoice, payment or licence. Events appear newest first by numeric audit sequence. It does not include unrelated plan/operator decisions or institution operational audit payloads. The main summary shows the latest 20 platform decisions.
- Institution links use `#tenant/UUID`. Opening/reloading a link requires platform authentication and fresh authorization. Search/filter values stay only in page memory; they are not stored offline.

Use **Refresh monitoring** for current records or **Refresh platform** to refresh the active platform view. Responses show their server timestamp. There is no background polling, browser cache, local database or offline queue. Connection loss clears the visible monitoring data; reconnect and refresh to fetch it again. Loading a new institution or detail section clears the previous records while its request is pending.

Pending onboarding reservations are not active institutions and do not appear as tenant detail pages before owner activation. Review them in Owner activations and the onboarding summary. After activation, the institution detail includes its original handoff and related decisions.

## API and isolation

Operator-only GET endpoints:

| Endpoint | Parameters |
| --- | --- |
| `/admin/monitoring/summary` | None |
| `/admin/monitoring/tenants` | `search`, `status`, `subscription`, optional UUID `after` |
| `/admin/monitoring/tenant` | Required `schoolId`; `section` = audit/onboardings/invoices/payments/licences; optional `after` |

Directory/detail pages contain at most 100 records and an optional `next` cursor. Audit detail uses a descending bigint sequence cursor; other detail sections use ascending UUID cursors. Unknown institutions return 404. Malformed filters, IDs, unsupported sections or cursor overflows are rejected. Each page is a fresh view, so concurrent changes can alter matches between pages; this is not a frozen export.

Every request requires the separate platform cookie/session audience, allowed Origin or matching same-origin Referer, and a current active platform operator grant. Tenant roles/cookies cannot access these endpoints, including a tenant cookie renamed to the platform cookie name. `/web/monitoring/*` returns 404. Revoked grants are rechecked on refresh; the UI clears data and leaves the control panel when authorization fails.

Reads use a repeatable-read transaction per API response, so its summary/detail records and totals share a database snapshot. The dashboard summary and tenant directory are separate requests and have independent timestamps. Monetary sums remain PostgreSQL numeric/integer strings, and ADMIN formats them using BigInt rather than converting them to floating-point numbers. Subscription classification is shared with the existing operator catalog.

The control panel exposes institution ownership/contact and commercial/platform metadata only. No student, guardian, employee, academic, school-fee or institution audit payloads are read by monitoring. Licence plaintext, token hashes, password hashes and authentication material are excluded. This phase does not add impersonation, tenant database access, host telemetry, automated notifications or usage metering.

## Verification

Run from SERVER:

```powershell
npm.cmd run test:monitoring
npm.cmd run test:ui:platform
npm.cmd test
npm.cmd run check
```

Build ADMIN from its own directory with `npm.cmd run build`.

The PostgreSQL fixture checks platform/tenant session separation, current operator grants, Origin checks, exact multi-currency totals, reversed payments, void invoices, literal search, composed filters, invalid inputs, tenant-specific linked history, onboarding activation, secret exclusion, 105-institution pagination, recent-first activity ordering and pagination, and a 10,000-invoice aggregate above JavaScript's safe integer limit. Fixtures use disposable databases and do not seed the configured local database.

The Edge workflow exercises monitoring after the existing onboarding/payment/licence/reversal flow, searches a tenant, opens invoice/payment/licence histories, checks the 390px viewport without page overflow, clears records offline, refreshes after reconnection, and verifies revoked operator access is removed. A local review screenshot is saved under `SERVER/dist/ui-review/web-11-tenant-mobile.png`.

Verified locally on 2026-11-15: monitoring PostgreSQL suite nine passed; unit suite 15 passed; platform Edge suite 10 passed with one optional recovery test skipped. SERVER syntax/import checks and the independent ADMIN production build passed. The mobile screenshot was inspected. API readiness and ADMIN returned HTTP 200. The full legacy integration suite and recovery drill were not repeated for this read-only phase.

## Next phase

Web 12: account security and recovery, starting with stronger platform operator authentication and a clear recovery process. Secure invitation/recovery delivery remains a production gate; provider configuration and actual external email delivery require their own setup. Deployment, VPS and DNS changes remain deferred.
