# Web 08 - SaaS onboarding and platform controls

This handoff records the pre-separation layout. Platform administration now lives in the standalone ADMIN app, using /admin APIs and a separate session. Run setup commands from SERVER. Use [the current separation guide](INDEPENDENT-APPS.md) and the root/app READMEs for current paths and commands.

This phase introduces an explicit platform-operator boundary, operator-approved owner onboarding and institution suspension/resumption. It runs locally alongside the existing Admin, Tutor and Student workspaces. No institution, owner or platform account is seeded automatically.

## Authority boundaries

| Authority | Capabilities |
| --- | --- |
| Trusted database operator | Bootstrap/reactivate a platform operator, or revoke one through the interactive local CLI |
| Active platform operator | Read bounded institution/onboarding metadata and platform audit; issue/reissue/revoke owner activations; suspend/resume institutions |
| Institution owner / Super Admin | Administer its own institution through existing tenant-scoped APIs; cannot grant platform authority or administer another institution |
| Tutor / Student / other institution roles | Existing workspace permissions only; no platform access |

A shared identity may have both platform authority and institution memberships, but neither implies the other. The platform screen is separate from institution navigation. Platform authority does not create institution memberships, permit impersonation, or expose student, staff-profile, financial or assessment records. An institution Super Admin cannot become a platform operator through a browser command or owner activation.

## Enable an operator locally

Start/configure local PostgreSQL, then run:

```powershell
npm.cmd run setup:platform
```

The trusted CLI prompts for operator email/name, authorization reason and a hidden password. It can create a new identity without creating an institution. For an existing shared identity, its current password must be proved; its name and password are retained. This is a privileged database-operator action, never an HTTP signup route. It does not run on application startup.

Sign in through the normal Scholar login, then select **Platform administration** from the workspace chooser. A platform-only identity can use that area with no institution membership. Returning users may reload `#platform`; the server still checks active platform authority on every request.

To revoke an operator:

```powershell
npm.cmd run platform:revoke
```

The trusted CLI prompts for the target email and reason. It refuses to remove the last active platform operator. Browser requests from a revoked operator are denied immediately; its unrelated institution memberships remain intact. Outstanding owner activations require their current issuing operator to remain active. Another active operator may reverify the owner and reissue a handoff. Operator grants/revocations are recorded in platform audit; revocations identify the privileged database-operator action rather than claiming a browser actor.

No platform account has been created in the configured local database as part of development. Run the setup command privately when ready; do not send passwords in chat.

## Onboard an institution

The first policy is **operator-created, verified owner activation**. There is no unauthenticated public school-creation/request endpoint, automated domain verification or pretend email delivery.

1. Open **Owner activations > Create owner activation**. Enter the institution name and owner email, verify the institution and the person's authority through your chosen external process, check the verification confirmation and record a reason. The checkbox records the operator's attestation; it does not itself verify a domain or legal authority.
2. Confirm the command. Scholar creates a pending onboarding with a reserved random institution ID and a 24-hour activation token. The institution and owner membership are not created yet. An equivalent pending institution/email pair is rejected; reissue or revoke it explicitly.
3. Deliver the token to the verified owner through a private channel. It appears once in page memory. Only its hash is stored; audit, catalogs and command receipts exclude the plaintext token. Dismissal, reload, navigation, sign-out or a connection lock can discard it. Reissue if it is lost; the previous token becomes unusable.
4. On the full-screen login page, the owner selects **Activate institution owner**, enters the token and name, and sets a new password or proves their existing Scholar password. An existing identity is reused without overwriting its password/name or other memberships. An invalid, expired, revoked, previously consumed or inactive-issuer token cannot create an institution.
5. Successful activation atomically creates the institution, base institution record, owner membership, scoped Admin/Super Admin assignment and audit events, then consumes the onboarding. Concurrent redemption creates one institution. The owner signs in normally; no platform authority or legacy device access is granted.

Pending activations show their expiry and support **Reissue activation** and **Revoke activation**, both with a current version and decision reason. An expired pending activation stays visible for deliberate reissue/revocation. Activated onboarding history cannot be reissued or repurposed as ownership transfer. Owner replacement is not implemented in this phase.

`setup:owner` remains a trusted legacy/operator provisioning helper for compatibility and fixtures. The platform onboarding flow is the preferred new browser path and creates scoped web authority. Neither command is public SaaS registration.

## Suspend and resume an institution

Open **Institutions**, choose **Suspend institution**, review the warning and supply a reason. Suspension retains every institution record and membership. It blocks tenant API reads/writes and pending staff/student invitation redemption, hides the institution from workspace choices and revokes its current school sessions. Global identity sessions and other institutions remain accessible.

Tenant operations take a shared transaction advisory lock; lifecycle decisions take the matching exclusive lock. Suspension waits for already-running tenant work to finish before committing. Once committed, subsequent tenant operations fail closed. Status/version checks reject competing stale decisions. Audit failure rolls back lifecycle state, school-session revocation and the command receipt together.

**Resume institution** requires the current version and a reason. Previously revoked school sessions remain revoked; users who had entered that institution must sign in again. Unconsumed invitations are blocked during suspension, not permanently destroyed, and may be accepted after resumption if otherwise valid. Suspension is not data deletion, subscription billing or an ownership change.

These controls govern the fully online web/server system. Preserved historical Electron offline grants are not the active client and are not claimed to offer immediate offline revocation.

## Reliability, audit and bounds

Platform commands use actor-bound operation IDs and canonical payload hashes. Exact retries return stored receipts without activation secrets. A changed actor/payload cannot reuse an operation ID. Uncertain responses retain the exact command in page memory for **Retry platform request**, including server failures; do not navigate away before resolving it. Owner activation itself is single-use: if its response is lost after success, sign in with the invited email and account password rather than creating another institution.

Migration `015-platform.sql` adds operator grants, pending onboardings, command receipts, append-only platform audit, and institution status/version. Platform audit records decisions, subject/actor IDs, reasons and timestamps. It never includes activation secrets or tenant record payloads. Database owners remain privileged enough to remove audit protection, as described in the operational runbook.

Institutions, onboardings and audit are paginated at 100 records. UUID metadata traversal is a live directory, not a frozen export; restart after concurrent additions when completeness matters. Audit uses ascending numeric sequence cursors. Platform commands serialize at a platform transaction lock because these are low-volume administrative decisions, not student/course workloads. No caching, service worker, local database, client outbox or background sync is introduced.

## Verification and remaining work

Run `npm.cmd run test:web-platform` for isolated PostgreSQL and installed Edge checks. Coverage includes privileged bootstrap, final-operator protection, tenant-admin denial, CSRF, no bearer-token substitution, hash-only secret storage, receipt replay, existing-identity password proof, concurrent redemption, expiry/reissue/revocation, active issuer verification, suspension serialization, invitation blocking, shared-identity isolation, fresh sessions after resume, competing versions, audit rollback/immutability, bounded metadata, mobile layout and operator revocation.

The browser workflow deliberately loses a committed onboarding response, retries the receipt, reissues the unavailable token, activates an owner through the login page and verifies institution suspension. Screenshots use fixture data only, at `dist/ui-review/web-08-*`.

`test:recovery` now includes populated platform data in addition to finance and the larger audit fixture. It compares all 54 public tables and sequence values, verifies restored sign-in and append-only audit protection, rejects a corrupt manifest and verifies temporary drill database cleanup. Platform grants, pending activations and suspended/session state are sensitive backup contents; an older restore can revive revoked authority or tokens and needs explicit review before real cutover.

Completed validation: 52 unit checks passed. The full PostgreSQL regression passed 122 checks with 16 optional checks skipped. The dedicated platform browser run passed 10 checks with its separate recovery check skipped; it also verified that a new scoped owner can author academic configuration. Finance/audit recovery passed 13 checks with 2 browser checks skipped; populated platform recovery passed 10 checks with its browser check skipped. Each recovery fixture compared all 54 public tables and sequence values. Type checking and the web build passed. No test fixture was seeded into the configured institution database.

Public signup/request approval, email/domain verification, subscription/payment processing, institution deletion/export, owner transfer, operator MFA/step-up authentication and browser management of operator grants are not implemented. The production release gates in [OPERATIONS.md](OPERATIONS.md) remain open. No installer, publication, real account seed or VPS change is included.

## Next: Web 09 - Secure account delivery and recovery

Replace manual token handoffs with a configured, auditable delivery workflow, define identity verification and recovery policies for shared accounts, and add stronger authentication for platform operators and sensitive lifecycle decisions. Build and test locally before enabling any real outgoing delivery or hosting.
