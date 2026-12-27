# Screen and navigation specifications

Review specification, not implemented UI. Keep the green/teal identity and bundled local assets. Target desktop layouts at 1360×900 and 1024×768, with a usable 720px minimum and 200% zoom review. Use readable labels, structured tables, visible focus, keyboard-accessible menus and text alongside status color. Never invent dashboard totals or use sample financial figures in the live application.

## Entry without the application shell

```text
┌──────────────────────────────────────────────────────────────┐
│ Scholar                                          Help        │
│                                                              │
│     Institution identity          Sign in                     │
│     restrained green/teal         Email / institution ID       │
│     branding                      Password  [show/hide]        │
│                                   [ Sign in ]                 │
│                                   Recover access              │
│                                                              │
│     Connection status             Device setup (authorized)   │
└──────────────────────────────────────────────────────────────┘
```

No sidebar, internal breadcrumb, student counts, pending record details or workspace navigation before authorization. Desktop full-window layout means occupying the application window, not forcing OS fullscreen. Technical server URL, institution selection and device enrollment belong to a separate first-device setup flow. Subsequent sign-in uses configured institution context. Username format is a policy decision; initial implementation may retain verified email until institutional IDs are designed.

After successful authentication, enter the sole entitled workspace automatically, or show **Admin / Tutor / Student** choices limited to the account's actual entitlements. Do not display fake account-type buttons that change a client-side role. An employee with Admin and Tutor access can switch through the account menu; each transition locks/clears the old view and opens only its authorized profile/context. Student account access is linked to a specific student identity.

Offline unlock is a separate full-window screen: selected authorized profile, PIN, exact offline expiry and online sign-in alternative. Expired, revoked, lockout and unavailable credential storage have distinct messages and recovery actions. Saved data remains protected; the user cannot bypass expiry by changing workspace. Sign-in errors preserve nonsecret fields, clear passwords, focus an error summary and avoid revealing whether an account exists. Loading/failure screens must not briefly expose the sidebar or prior person's records.

## Authenticated shell

```text
┌──────────────────┬───────────────────────────────────────────┐
│ Scholar          │ Breadcrumb             Search   Account   │
│ Institution      ├───────────────────────────────────────────┤
│ Workspace switch │ Page title             Primary action     │
│                  │ Scope / date filters   Saved view         │
│ ADMISSIONS   ▾   │                                           │
│   Applications   │ Work list / details / task-oriented form   │
│   Offers         │                                           │
│ STUDENTS     ▾   │                                           │
│   Directory      │                                           │
│   Registration   │                                           │
│ FINANCE      ▸   │                                           │
│ PEOPLE       ▸   │                                           │
│ REPORTS      ▸   │                                           │
│ SYSTEM       ▸   │                                           │
│ Sync status      │ Contextual save / validation feedback      │
└──────────────────┴───────────────────────────────────────────┘
```

Sidebar categories are collapsible, remember expansion per authorized profile, indicate current page, and support compact mode with accessible labels/tooltips. Hide empty categories. Future modules remain in specifications, not dead navigation links. The sidebar may scroll independently; account and sync controls remain reachable. Search respects the selected workspace and field permissions; no global unrestricted student search for Tutor/Student.

| Workspace | Categories and destinations |
| --- | --- |
| Admin | Workspace: dashboard, tasks/approvals. Admissions: enquiries, applications, documents, offers, intake tracking. Students: directory, registration, lifecycle requests. Academics: departments, programs, curricula, units, periods, intakes, offerings. Teaching: assignments, timetable, attendance, assessment oversight. Finance: fees, billing, collections, reconciliation, statements, credits/refunds. People & access: employees, accounts, roles, devices. Reports: authorized operational/academic/finance reports and audit. System: institution settings, numbering, sync/conflicts, recovery. |
| Tutor | My workspace: dashboard/tasks. Teaching: assigned offerings, timetable, class lists, session attendance. Assessment: schemes, mark entry, submission/moderation feedback. Account: own profile, device/security and permitted sync issues. |
| Student | My studies: dashboard, program/registration, units, timetable, attendance, published results. My fees: own statement and permitted receipt downloads. My account: own profile, requests, security/device. No peer directory or administrative sync payload viewer. |

## Representative page contracts

| Screen | Content and primary journey | Required states and protections |
| --- | --- | --- |
| Admin dashboard | Scoped tasks: pending admissions, registration reviews, financial approvals according to permissions; clear period/campus filters | Empty state gives authorized setup actions; no fees card for Reception; pending sync is distinct from institution-confirmed counts |
| Employee directory/profile | Search/filter; Create employee. Dedicated profile with Overview, Employment, Teaching assignments, Access, Activity tabs | Access tab requires access permission; draft employee has explicit activation/invite steps; suspension shows affected workspaces and unresolved assignments |
| Account access editor | Person linkage, workspaces, role templates, scope selector, permission summary, active devices | Change preview, reason, server confirmation, expected version, no self-escalation; last-admin block; canceled edits have no access effect |
| Applications worklist | Intake, program, state, assigned reviewer, missing documents; detail opens review timeline | Duplicate candidates require review; missing attachment bytes visible; no final admission action while offline |
| Admission journey | Applicant identity → program/intake → documents/review → offer → confirmed conversion | Save/resume drafts; show which steps are durable; provisional reference never styled as final student number; retries do not duplicate conversion |
| Student directory/profile | Filtered list; dedicated profile tabs: Overview, Program history, Registration, Attendance, Results, Contacts/documents, Finance, Activity | Tabs and fields permission-projected; historical status effective dates; Student sees own projection; Tutor sees minimal roster-specific view |
| Academic program | Program identity, curriculum versions, required/elective units and intakes; offering configuration separate | Published versions cannot be destructively edited; warn about affected registrations; preserve legacy mappings |
| Finance statement | Student, KES currency, confirmed charges/payments/credits/balance, dated entries, allocation detail, permitted receipt links | Provisional activity visually separate; no editable balance; permissioned correction/reversal action with approval; printable statement has scope/issued time |
| Tutor dashboard | Today's assigned sessions, open attendance, pending assessment submissions | Assignment loss locks affected work; no fees or administrative student documents; unavailable timetable is not fictional content |
| Student dashboard | Own active program/semester, registrations, timetable, published results and own fee statement | Unpublished results absent from response; pending registrations clearly distinguished from accepted ones |

## Interaction rules

Use dedicated pages for employee/student details and admissions. Reserve dialogs for short confirmation or focused edits. Show field-level validation plus a focusable summary; preserve nonsensitive entered values after failure. Long journeys save explicit drafts with saved timestamp and resume action; closing never implies rollback of earlier saves. Dirty navigation prompts offer continue/discard only when unsaved changes exist.

Differentiate **Saved on this device**, **Pending confirmation**, **Confirmed by institution**, **Needs correction**, and **Access expired**. Retry never creates a fresh transaction ID for an already-sent operation. A permission change closes sensitive tabs and cancels reads/forms; stale async responses cannot repopulate them. Audit and conflict views must apply the same field/scope restrictions as primary records.

Visual acceptance in Phase 11 must include full-window login/unlock at both desktop widths, multi-workspace selection, grouped sidebar, long labels, keyboard-only navigation, empty/error/denied states and 200% zoom. Future page contracts here are inputs for their delivery phases, not a demand to render every module in Phase 11.
