# Public student applications

The institution app has a public route at `/apply/{tenant-slug}`. It renders independently of sign-in and the workspace layout. Schools can use **Applications → Copy link** or **Copy embed code** to share it. `?embed=1` removes the landing introduction for an iframe. The iframe calls its own origin; third-party cookies and cross-origin API access are unnecessary.

Example for local development: `http://127.0.0.1:5173/apply/scholar-dev`. The production equivalent uses the school's subdomain, for example `https://arobisca.scholarmanagement.app/apply/arobisca`.

The form uses the institution's saved appearance and lists active courses. Version 2 combines the detailed reference forms in these sections:

- Personal: names, email, phone, date of birth, gender, nationality/citizenship, ID/passport, religion and address.
- Academic: highest qualification, grade/score, previous institution, completion year and other qualification details.
- Course and intake: course, intake month/year, preferred start date, preferred class time with further details, and physical/online/hybrid mode.
- Referral: multiple sources (Instagram, Facebook, TikTok, friend, website/search, other) and further details.
- Financial: who pays the fees, payer name, phone, email and sponsorship details.
- Next of kin: name, relationship, phone and email.
- Emergency contact: first and last name, relationship and phone, kept separate from next of kin.
- Additional information, applicant/rules declaration, admission-contact consent and separate optional marketing/media consent.

The server validates all fields, dates, choices and declarations. Every collected field is retained and shown in the staff detail view. Earlier submissions remain readable with missing fields shown as not provided/not collected. Form definitions live in `REACT/src/lib/application-fields.ts` and validation in `SERVER/src/domain/application.js`; tenant-configurable fields and institution-specific rules are a future phase. No reference school's bank accounts, fee policies, contacts or accreditations are hardcoded into other tenants.

Successful submissions return a reference. They do not create student accounts, admission numbers, enrollments or fees. Internal-only admission numbers and actual fee payment recording remain staff workflows.

Super Admin and Registrar workspaces can search and view applications. Legacy institution owners have the same access. Lists are tenant scoped and paginated, and the database has row-level isolation. Course name is captured at submission time. Retry IDs prevent duplicate submissions after a connection failure; changed submissions cannot reuse an existing ID. Public POSTs require same-origin JSON requests and are rate limited by the existing server limiter. A hidden honeypot rejects basic bot submissions. Suspended schools and schools without valid subscription access cannot receive applications.

Hosting must serve the React entry point for `/apply/*`. Allow framing on this public page when adding frontend security headers; keep authenticated workspace pages protected from framing. The API response's `frame-ancestors 'none'` applies to JSON, not to the public HTML page.

Run `npm run test:applications` in SERVER for isolated PostgreSQL/API checks, or `npm run test:ui:applications` for those plus Edge desktop, mobile, cross-origin iframe and staff inbox checks. These use disposable schools and do not insert demo applications into the local development tenant.

Next phase: review decisions and an explicit, authorized conversion from an application to an admitted/enrolled student, with duplicate checks and a retained application history.
