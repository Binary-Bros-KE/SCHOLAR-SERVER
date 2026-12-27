# Phase 10 — Institution blueprint

Status: specification delivered for local review. These documents define target behavior; they do not claim that the new accounts, modules or security controls are implemented. Institutional policies marked proposed require confirmation before their dependent modules ship.

| Artifact | Purpose |
| --- | --- |
| [Domain and migration model](DOMAIN.md) | Entities, relationships, invariants, ownership and compatibility |
| [Permissions and offline access](ACCESS.md) | Action matrix, scope enforcement, account isolation and restricted sync |
| [Lifecycle specifications](WORKFLOWS.md) | Employee/account, applicant/student and finance transitions |
| [Screens and navigation](SCREENS.md) | Full-window entry, three workspaces, categorized navigation and representative wireframes |
| [Decisions and Phase 11 acceptance](DELIVERY.md) | Proposed policies, worked examples, implementation sequence and review gates |

The operating model is one institution with optional campuses and departments. Admin, Tutor and Student are workspaces granted to a verified identity. Admin contains permission-based roles; an employee can also teach. A student record can exist without a login. Institution Super Admin has institution-wide visibility, with audited sensitive actions and approval controls still applied.

The first implementation slice is full-window authentication plus authoritative permissions and isolated, scoped data delivery. Employee management, admissions and fees follow their respective phases. We retain the existing working storage and sync foundations while replacing their coarse authorization boundaries.

Review evidence: the specifications walk one administrator/tutor through assignment and suspension, and one learner from application through completion, including registration, fees, published results and offline failure paths. See DELIVERY.md for policy gaps and acceptance scenarios. No installers or remote changes belong to Phase 10.
