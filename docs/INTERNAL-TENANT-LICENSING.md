# Internal tenant licensing

Each tenant receives one randomly generated 64-character alphanumeric identifier when its school row is created. Migration 027 backfills existing schools. A database trigger creates the key in the same transaction as the tenant; uniqueness and immutable UPDATE/DELETE/TRUNCATE triggers protect it. School profile changes, payment renewals and suspension do not rotate it.

The key is stored in `tenant_licences`, visible only through authorized ADMIN tenant details. The restricted institution database role cannot read or alter this table. Public tenant lookup, login/session, workspace and access-check responses never return the key. It is an internal identifier, not a user password or a bearer credential.

The subdomain resolves the school. Users must still sign in and have an active membership and workspace assignment for that school. Each institution data transaction checks that its internal licence exists, the tenant is active and subscription coverage permits access. ADMIN controls tenant blocking and subscription assignment/renewal/cancellation. Invoice/payment history remains separate: recording a payment does not silently change agreed coverage.

The institution app checks GET `/web/access` every 30 seconds and when its window becomes active. A denied check removes current records and unmounts open modules; reactivation reloads the workspace on the next successful check. Successful checks preserve forms. Background browser timer throttling can delay polling, but every data request still enforces access immediately on the server.

The licence redemption panel and key field have been removed from REACT. POST `/web/subscription/redeem` returns 410 for authenticated calls. The old invoice-key issuance controls are hidden from ADMIN. Historical invoice redemption records and internal service helpers remain for legacy history and restore compatibility; they do not change the permanent tenant identifier.

Verification: SERVER `npm run test:ui:tenants` covers automatic unique keys, immutability, institution DB role restrictions, tenant isolation, removed redemption, API denial and browser periodic lockout/recovery. `npm run test:dev-tenant` covers direct local development coverage without invoice/key redemption. Each app retains its own package management and deployment boundary.
