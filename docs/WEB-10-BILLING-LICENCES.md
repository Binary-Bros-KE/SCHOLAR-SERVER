> Historical phase: client key redemption has been superseded by [internal tenant licensing](INTERNAL-TENANT-LICENSING.md). Do not implement the former redemption workflow.

# Web 10 — Licence keys and manual platform billing

Implemented locally in SERVER, ADMIN and REACT. Each remains independently installed and deployed. School student-fee accounting is unchanged. No money is collected, transferred or refunded by these commands.

## Operator workflow

1. In ADMIN, create an available plan or copy an existing plan ID.
2. Open **Subscriptions**, find an institution and choose **Issue invoice**. Enter the plan ID, explicit coverage dates, grace days and decision reason. Dates use the device timezone and are stored as UTC. The invoice copies the plan's current price, currency, name, version and billing interval. Its UUID is its internal reference, not a statutory tax invoice number.
3. In **Invoices**, choose **Record payment** after independently verifying receipt. Enter the amount in integer minor units, method, source reference and received timestamp. Multiple partial payments are supported; overpayment is refused. Currency comes from the invoice. The invoice amount is one plan charge for the agreed dates; dates are not automatically prorated or multiplied by billing intervals.
4. Once settled, choose **Issue / reissue licence**. A zero-price invoice is settled without a payment. Copy the key and deliver privately to the institution owner. The plaintext is shown only on the first successful response, never in catalogs or stored command responses. If that response is lost, retry to confirm success, then reissue to obtain a replacement key.
5. The owner signs into REACT, chooses the institution if needed and opens **Redeem institution licence**. This remains available while subscription access is blocked. The key applies the exact invoiced coverage as an Active subscription and increments its version. It does not add days to the existing expiry automatically. Include any remaining coverage when agreeing the invoice dates.
6. Use **Licences**, **Payments**, **Invoices** and **Platform audit** to review the outcome. Subscription administration remains available for explicit access decisions independent of payment records.

## Corrections

- **Reverse payment** appends a full reversal; the original cannot be edited or deleted. Partial refunds and transfers between invoices are not implemented. A reversal records a bookkeeping correction only; any real refund happens outside Scholar.
- Reversal revokes all unused keys for that invoice. Fully settle the corrected balance and issue a replacement key when appropriate.
- If a key has already been redeemed, reversal leaves coverage intact and the invoice shows both its unpaid balance and **Coverage redeemed**. Review access separately in Subscriptions. A financial correction must not silently revoke institution access.
- **Void invoice** is available only after its net payments are zero and before any licence was redeemed. A void retains the invoice and revokes unused keys. Correct an invoice by voiding and issuing another, rather than changing its historical amount or dates.
- Payment references are trimmed, uppercased and unique per method across the platform, including reversed records. For a corrected entry, use a distinct correction reference and explain its relationship to the original in the reason. Cash entries also need unique operator receipt references. Automatic reconciliation and payment allocation across invoices are future work.

## Licence rules

- Keys contain a cryptographically random 43-character secret; the database retains only its hash. The key identifies a licence tied to one invoice and institution. Catalogs expose licence IDs, not keys or hashes.
- Only the current active institution owner can redeem. Tutor, Student and institution staff roles cannot redeem keys. Owner status is checked on the server; the UI's owner flag is only for showing the form.
- Keys expire at the earlier of seven days from issuance or their coverage end timestamp. Reissuing revokes the previous unused key. Revoking an unused key does not affect already redeemed coverage.
- A key can be used only once. Concurrent redemptions cannot create duplicate coverage. Exact retries by the same actor and operation ID return the committed receipt; changed requests cannot reuse it.
- Coverage is bound to the subscription version captured when the invoice was issued. If an operator changes subscription coverage afterward, issuance/redemption fails with `LICENCE_STALE_COVERAGE`. Review the agreement and issue a new invoice for the current version; an old paid invoice cannot silently overwrite newer decisions.
- Invoices preserve plan snapshots. Retiring or repricing the plan later does not invalidate its existing invoiced agreement. Payment reversal, invoice void, key revocation, key expiry, tenant suspension and subscription-version changes are checked before redemption.
- Suspended institutions cannot redeem keys. School sessions revoked by suspension still require a fresh sign-in after resumption. Keys issued by an authorized operator remain valid after that operator leaves; revoke pending keys explicitly when needed.
- Browser authentication, Origin/CSRF protection and rate limiting apply. Redemption does not require active subscription coverage, but it never bypasses owner authorization or suspension.

## Implementation

Additive migration 018 creates platform invoices, void records, payments, payment reversals and licences. Invoice/payment/void/reversal rows have database append-only protections. All amounts use integer minor units with PostgreSQL BIGINT storage; balance checks use exact BigInt arithmetic. Invoice snapshots and historical payment entries are retained.

Operator commands use `/admin/platform/commands` actions `invoice.issue`, `invoice.void`, `payment.record`, `payment.reverse`, `licence.issue`, `licence.revoke`. Paginated operator catalogs add `invoices`, `payments`, `licences` (100 records per page). Tenant owner redemption uses the authenticated, CSRF-protected `POST /web/subscription/redeem` endpoint with `operationId`, `schoolId`, `licenceKey`.

Platform decisions, billing changes and redemption share the existing platform command transaction lock and actor/payload-bound receipts. Redemption also takes the exclusive per-school lifecycle lock before applying coverage. Each command writes its platform audit decision in the same transaction. Audit failures roll back financial records, key changes, coverage and operation receipts together. No scheduler, client queue or offline storage is introduced.

These are internal subscription billing records, not a general ledger, tax invoicing system, payment processor or automated debt-collection service. No automatic renewal, tax calculation, discount, partial refund, provider webhook or receipt PDF is claimed.

## Verification

Run from SERVER:

```powershell
npm.cmd run test:billing
npm.cmd run test:ui:platform
npm.cmd run test:integration
npm.cmd run test:recovery
```

The billing fixture tests exact partial payments, overpayments, normalized duplicate references, immutable history, price snapshots, revocation/reissue, key secrecy, owner/tenant scope, concurrency, stale coverage, expiry, suspension, financial and licence audit rollback, voids and CSRF. The Edge workflow covers invoice/payment/key UI, owner redemption from a blocked mobile workspace, retry after a lost committed redemption response, reversal after redemption and existing suspend/resume behavior.

The recovery fixture now includes populated billing records and compares all restored public tables and sequences, verifies migration history and append-only protections, and rejects a corrupt backup manifest.

Verified locally on 2026-11-15: full integration suite 127 passed / 12 optional skips; unit suite 15 passed; Edge platform suite 10 passed / one recovery skip; dedicated billing recovery suite six passed with all 61 public tables restored and compared. Independent ADMIN and REACT builds passed. Configured local database is at migration 018, with a private checkpoint under `SERVER/data/backups/web10-checkpoint-20261115`. Fixtures created no accounts or commercial records in that configured database.

## Next phase

Platform monitoring and tenant detail pages: show onboarding, current subscription, invoices, payment corrections, licence history and recent operator activity together. Add tenant search/filtering and clear totals, then address secure account delivery/recovery and operator MFA before production. Deployment and DNS remain deferred.
