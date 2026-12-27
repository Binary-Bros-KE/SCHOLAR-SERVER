> Current policy: at the user's request, authorized operators now open the control panel immediately after email/password sign-in. The mandatory MFA gate described below is historical and has been removed from ADMIN and platform authorization. Existing MFA records and the separate security endpoints remain preserved; password recovery, operator revocation, origin, CSRF and audience boundaries remain enforced.

# Web 12 — Operator MFA, recovery and local account delivery

Implemented locally in SERVER, ADMIN and REACT. Migration 019 adds operator MFA state, hashed recovery codes, persistent recovery-request limits, encrypted account-message capture and the browser session's MFA verification timestamp. No institutions/operators were seeded, and no external messages or deployment changes were made.

## Operator sign-in

1. Bootstrap an operator privately using `npm.cmd run setup:platform` from SERVER, then open ADMIN at http://127.0.0.1:5174.
2. Sign in with email/password. Password verification alone opens only the MFA gate; platform catalogs, commands and monitoring remain blocked by SERVER.
3. On first sign-in, choose **Set up authenticator**. Add a time-based account to your authenticator using the displayed setup key. Enter its six-digit code. Manual entry is supported; no QR service receives the secret.
4. Save the ten recovery codes privately, separately from the authenticator, then choose **I saved my recovery codes**. Each recovery code can be used once alongside the account password. The plaintext codes are returned only at enrollment and are not stored in browser storage or server command receipts. If the enrollment response is lost, the authenticator still works, but the recovery-code list cannot be retrieved; arrange an audited reset if new codes are needed.
5. Later sign-ins require an authenticator code or an unused recovery code. Existing platform sessions predating this migration also need MFA. Tenant sign-in policy is unchanged; this phase does not enforce MFA for institution Admin/Tutor/Student accounts.

Authenticator codes follow [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html): SHA-1 HMAC, six digits, 30-second steps and one step of clock tolerance in either direction. Accepted steps cannot be reused for another session. Keep the server clock synchronized. RFC test vectors cover the underlying calculation. Recovery codes follow the one-use recovery approach described by [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html).

Incomplete password-authenticated challenges expire after ten minutes. Five incorrect MFA attempts lock that operator's verification for fifteen minutes; the limit persists across sessions/restarts and is separate from the HTTP request limit. Correct verification clears the failure count. MFA failures, enrollment, verification, recovery-code use and operator recovery are audited. Authentication changes and their audit entries commit atomically; audit failure does not consume a code or mark a session verified.

## Lost authenticator

Use an unused recovery code with your password. If both authenticator and codes are unavailable, a trusted server operator must independently verify the person, then run from SERVER:

```powershell
npm.cmd run platform:reset-mfa
```

The interactive command asks for the verified operator email and verification reason, revokes all of that identity's platform browser sessions, removes its authenticator/recovery codes and appends `operator.mfa-reset` to platform audit. A fresh password sign-in and new authenticator enrollment are then required. Tenant sessions and the shared account password are not changed by this command. There is no HTTP route for an institution administrator to disable platform MFA.

This is a trusted database-administrator recovery tool, not independent identity verification software. Restrict terminal/database access. It cannot restore a lost encryption key or decrypt existing captured messages.

## Password recovery

ADMIN provides **Forgot password** and **Use recovery token**. REACT provides **Request password recovery** and its existing token-reset form. Valid requests return the same generic response for known, unknown and throttled email addresses; they do not expose a token. This is response-body privacy, not a claim of identical response timing.

For existing accounts, at most one self-service request per minute creates a new thirty-minute recovery token. It consumes older recovery records and queues an encrypted message in the same transaction. Resetting a password consumes its token, revokes the identity's sessions/devices across institutions, updates access revisions and records appropriate audit events. It **retains platform MFA**: resetting an operator password never grants access without the second factor. Shared identities have one password, so self-service recovery affects all their memberships. Existing institution-issued recovery restrictions remain in place.

## Local delivery inbox

There is no SMTP provider or external email sender in this phase. Owner creation/reissue, browser-issued staff/student invitations, browser-issued password recovery and self-service recovery capture their tokens in encrypted `account_outbox` messages. Existing private handoff responses remain available for authorized invitation/recovery actions; stored operation receipts still omit the plaintext handoff token. Legacy CLI/device invitations are not migrated to email delivery here.

From SERVER:

```powershell
npm.cmd run mail:inbox
npm.cmd run mail:read -- MESSAGE_UUID
npm.cmd run mail:purge
```

`mail:inbox` lists only the newest twenty message metadata records. `mail:read` explicitly decrypts one unexpired message to your private terminal; never paste its token into chat, tickets or public logs. Supply the displayed token through the appropriate activation/recovery form. Messages are local captures, not sent email, and superseded/used tokens remain invalid even if a captured message can still be inspected. `mail:purge` removes expired captured messages only. No automatic delivery, retry worker or purge schedule is claimed.

The inbox has no HTTP/browser endpoint. Invitation creation fails atomically if capture fails. Actual email delivery needs a separately configured provider, delivery worker, template/URL policy and delivery monitoring before production.

## Encryption key and backup

SERVER uses a 32-byte `ACCOUNT_SECURITY_KEY_FILE`, defaulting locally to ignored `SERVER/data/account-security.key`. Initial local startup creates it with an exclusive file write when there are no encrypted records. Production requires an existing file. A missing key is never silently regenerated when encrypted database records exist, and startup checks an existing encrypted record against the supplied key.

Authenticator secrets and captured token payloads use AES-256-GCM with independent nonces and authenticated account/message purpose. Recovery codes and activation/recovery tokens remain hashes in their authentication tables. An authenticated-encryption failure is an error, not a fallback to plaintext or disabled MFA. Server logs do not print key contents or message tokens.

**The database archive does not include this key file.** Preserve the original key separately in protected backup/secret storage and restore it with the matching database before starting the API. Protect Windows file/directory ACLs as well as the ignored path; a Unix mode alone does not configure Windows ACLs. Do not commit or publish the key. Losing it can strand authenticator secrets and pending captured messages. This phase has no automatic key rotation/re-encryption feature.

## API

- ADMIN password login still creates the separate HttpOnly platform cookie. `/admin/session` now includes `mfaRequired` and `mfaEnrolled`; authenticated password-only sessions cannot perform platform work.
- CSRF-protected, rate-limited `POST /admin/mfa/begin` and `/admin/mfa/verify` perform enrollment/verification. All authoritative platform services independently require a verified platform audience session, including direct service calls.
- Public, Origin-checked and rate-limited `POST /admin/auth/request-recovery` and `/web/auth/request-recovery` accept `{email}`. `/admin/auth/recover` joins the existing tenant token-reset endpoint; it preserves MFA.
- Tenant `/web/mfa/*` returns 404. Password recovery does not expose message listing, decrypting or MFA reset. Platform operator grants are rechecked throughout.

## Verification

Run from SERVER:

```powershell
npm.cmd test
npm.cmd run check
npm.cmd run test:security
npm.cmd run test:ui:security
npm.cmd run test:ui:platform
npm.cmd run test:integration
npm.cmd run test:recovery
```

Independent ADMIN and REACT builds passed. The full database regression run passed 142 checks, with 13 optional tests skipped, before the final additional security assertions. The unit suite passed 17 checks, including RFC vectors and encryption-purpose/tampering tests. The platform Edge workflow passed ten checks with its optional recovery check skipped, preserving onboarding, billing, monitoring, mobile layout and revoked-operator behavior after mandatory MFA.

The security fixture additionally verifies code replay/concurrent use, lock persistence, CSRF, generic/throttled recovery, retained MFA after password reset, audited device-loss recovery, MFA audit rollback, expired challenges and outbox failure rollback. The security restore drill passed eight checks with its browser check skipped: all 65 restored tables/sequences were compared, and the restored service successfully used the original key and a recovery code. Missing/wrong-key rejection was tested. The mobile browser fixture covers enrollment, saving codes, backup-code sign-in and a generic recovery request without browser persistence. No plaintext setup keys or backup codes are captured in its review screenshot.

Configured local database: migration 019. Private database checkpoint: `SERVER/data/backups/web12-checkpoint-20261115`; preserve the separate account-security key as described above. Fixtures did not add accounts or account messages to the configured local database.

Final security Edge run: eight checks passed with the separately executed recovery check skipped. SERVER syntax/import checks and both independent frontend builds passed. Local API readiness, ADMIN and REACT returned HTTP 200.

## Next phase

Web 13: institution setup and readiness. Build a guided tenant-side path through the existing academic structure, initial staff/access and first-intake configuration, with server-checked readiness and links to the real authoring screens. Keep tenant names/configuration data-driven. Actual external mail delivery, production hardening and deployment remain separate release work.
