import { authorizeWebAdmin } from "./web-context.js";
import * as v from "./validation.js";
import { fail } from "./errors.js";

export function createInstitutionSetupService(pool, { withSchool }) {
  return {
    institutionSetup(
      token,
      schoolId,
      context,
      { intakeId = null, after = null } = {},
    ) {
      if (intakeId !== null) intakeId = v.uuid(intakeId);
      if (after !== null) after = v.uuid(after);
      return withSchool(
        token,
        schoolId,
        false,
        async (c, user, membership) => {
          await authorizeWebAdmin(
            c,
            token,
            schoolId,
            user.user_id,
            membership,
            context,
          );
          // A single statement keeps the graph, account totals and policy checks on the same snapshot.
          const {
            rows: [r],
          } = await c.query(
            `SELECT now() AS as_of,to_char(now() AT TIME ZONE 'Africa/Nairobi','YYYY-MM-DD') AS school_day,
        (SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT id,kind,payload FROM academic_entities WHERE school_id=$1 ORDER BY id LIMIT 2001) x) AS academics,
        (SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT intake_id,version,payload FROM admission_policies WHERE school_id=$1 ORDER BY intake_id LIMIT 2001) x) AS policies,
        (SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT DISTINCT payload->>'programId' AS program_id,payload->>'periodId' AS period_id FROM finance_fees WHERE school_id=$1 AND payload->>'status'='active' LIMIT 2001) x) AS fee_pairs,
        (SELECT count(*)::text FROM employee_departments WHERE school_id=$1 AND active) AS employee_departments,
        (SELECT count(*)::text FROM employees WHERE school_id=$1 AND status='active') AS active_employees,
        (SELECT count(*)::text FROM employees e JOIN memberships m ON m.school_id=e.school_id AND m.user_id=e.user_id WHERE e.school_id=$1 AND e.status='active' AND m.active AND EXISTS(SELECT 1 FROM workspace_assignments w WHERE w.school_id=e.school_id AND w.user_id=e.user_id AND w.workspace IN ('admin','tutor'))) AS enabled_employees,
        (SELECT count(*)::text FROM memberships m WHERE m.school_id=$1 AND m.active AND ((m.role='owner' AND m.legacy_access) OR EXISTS(SELECT 1 FROM workspace_assignments w WHERE w.school_id=m.school_id AND w.user_id=m.user_id AND w.workspace='admin' AND w.role IN ('super_admin','registrar'))) AND NOT EXISTS(SELECT 1 FROM employees e WHERE e.school_id=m.school_id AND e.user_id=m.user_id AND e.status<>'active')) AS reviewers`,
            [schoolId],
          );
          if (
            [r.academics, r.policies, r.fee_pairs].some((a) => a.length > 2000)
          )
            fail(413, "SETUP_CONTEXT_LIMIT");
          const records = r.academics;
          const byId = new Map(records.map((x) => [x.id, x]));
          const find = (id, kind) =>
            byId.get(id)?.kind === kind ? byId.get(id).payload : undefined;
          const active = (id, kind) => find(id, kind)?.status === "active";
          const programReady = (id) =>
            active(id, "program") &&
            active(find(id, "program")?.departmentId, "department");
          const curriculumReady = (id, programId) => {
            const p = find(id, "curriculum");
            return (
              !!p &&
              p.status === "published" &&
              p.programId === programId &&
              programReady(programId) &&
              Array.isArray(p.units) &&
              p.units.length > 0 &&
              p.units.every((u) => active(u.unitId, "unit"))
            );
          };
          const calendarReady = (id) => {
            const p = find(id, "period");
            return (
              !!p &&
              ["planned", "open"].includes(p.status) &&
              find(p.yearId, "year")?.status === "open"
            );
          };
          const step = (
            id,
            title,
            complete,
            destination,
            kind,
            description,
          ) => ({
            id,
            title,
            complete: !!complete,
            destination,
            kind: kind ?? null,
            description,
          });
          const foundation = [
            step(
              "campus",
              "Create an active campus",
              records.some(
                (x) => x.kind === "campus" && x.payload.status === "active",
              ),
              "Academic configuration",
              "campus",
              "Where this institution runs its programs.",
            ),
            step(
              "department",
              "Create an academic department",
              records.some(
                (x) => x.kind === "department" && x.payload.status === "active",
              ),
              "Academic configuration",
              "department",
              "Academic departments are separate from employee departments.",
            ),
            step(
              "program",
              "Activate a program",
              records.some((x) => x.kind === "program" && programReady(x.id)),
              "Academic configuration",
              "program",
              "An active program must reference an active academic department.",
            ),
            step(
              "units",
              "Create active teaching units",
              records.some(
                (x) => x.kind === "unit" && x.payload.status === "active",
              ),
              "Academic configuration",
              "unit",
              "Units will be selected when you author the curriculum.",
            ),
            step(
              "curriculum",
              "Publish a usable curriculum",
              records.some(
                (x) =>
                  x.kind === "curriculum" &&
                  curriculumReady(x.id, x.payload.programId),
              ),
              "Academic configuration",
              "curriculum",
              "A published curriculum needs an active program and active referenced units.",
            ),
            step(
              "year",
              "Create an open academic year",
              records.some(
                (x) => x.kind === "year" && x.payload.status === "open",
              ),
              "Academic configuration",
              "year",
              "Create the year before adding its semesters, terms or other entry periods.",
            ),
            step(
              "calendar",
              "Create the entry period",
              records.some((x) => x.kind === "period" && calendarReady(x.id)),
              "Academic configuration",
              "period",
              "Use an open year and a planned or open period. Future entry periods are valid during admissions.",
            ),
            step(
              "intake",
              "Create the first intake",
              records.some((x) => x.kind === "intake"),
              "Academic configuration",
              "intake",
              "Choose its own program, curriculum, campus and entry period.",
            ),
          ];
          const allIntakes = records.filter((x) => x.kind === "intake");
          const page = allIntakes
            .filter((x) => after === null || x.id > after)
            .slice(0, 101);
          const selected = intakeId
            ? allIntakes.find((x) => x.id === intakeId)
            : (page.find((x) => x.payload.status === "open") ?? page[0]);
          if (intakeId && !selected) fail(404, "NOT_FOUND");
          let intake = null;
          if (selected) {
            const p = selected.payload,
              policy = r.policies.find((x) => x.intake_id === selected.id);
            const checks = [
              step(
                "campus",
                "Intake campus is active",
                active(p.campusId, "campus"),
                "Academic configuration",
                "campus",
                "Checks this intake’s campus, not another campus.",
              ),
              step(
                "program",
                "Intake program and department are active",
                programReady(p.programId),
                "Academic configuration",
                "program",
                "Checks the program linked to this intake.",
              ),
              step(
                "curriculum",
                "Matching curriculum is published and usable",
                curriculumReady(p.curriculumId, p.programId),
                "Academic configuration",
                "curriculum",
                "The curriculum must belong to this program and contain active units.",
              ),
              step(
                "calendar",
                "Entry period and year are available",
                calendarReady(p.entryPeriodId),
                "Academic configuration",
                "period",
                "A planned entry period is allowed; a closed year or period needs review.",
              ),
              step(
                "open",
                "Intake is open",
                p.status === "open",
                "Academic configuration",
                "intake",
                "Opening an intake is an explicit academic configuration decision.",
              ),
              step(
                "window",
                "Admissions window permits today",
                (!p.admissionsOpen || r.school_day >= p.admissionsOpen) &&
                  (!p.admissionsClose || r.school_day <= p.admissionsClose),
                "Academic configuration",
                "intake",
                "Dates are inclusive and use Africa/Nairobi. An unset window has no date restriction.",
              ),
              step(
                "policy",
                "Document policy is explicitly configured",
                !!policy && Array.isArray(policy.payload.documents),
                "Admissions",
                null,
                "An explicitly saved empty checklist is allowed; no policy is different from an empty checklist.",
              ),
              step(
                "reviewer",
                "An active admission reviewer has access",
                BigInt(r.reviewers) > 0n,
                "Employees",
                null,
                "An active Super Admin or Registrar can review admissions, including the institution owner’s authorized workspace.",
              ),
            ];
            intake = {
              id: selected.id,
              name: p.name,
              code: p.code,
              status: p.status,
              admissionsOpen: p.admissionsOpen,
              admissionsClose: p.admissionsClose,
              documentCount: Array.isArray(policy?.payload.documents)
                ? policy.payload.documents.length
                : null,
              checks,
              ready: checks.every((x) => x.complete),
              followUp: [
                step(
                  "cohort",
                  "Create an optional cohort",
                  records.some(
                    (x) =>
                      x.kind === "cohort" &&
                      x.payload.intakeId === selected.id &&
                      x.payload.status === "active",
                  ),
                  "Academic configuration",
                  "cohort",
                  "Cohorts and capacity groups are optional for applications.",
                ),
                step(
                  "fees",
                  "Prepare the matching student fee structure",
                  r.fee_pairs.some(
                    (x) =>
                      x.program_id === p.programId &&
                      x.period_id === p.entryPeriodId,
                  ),
                  "Finance",
                  null,
                  "Checks the intake’s program and entry period. This is student billing, not the SaaS subscription.",
                ),
              ],
            };
          }
          return {
            asOf: r.as_of,
            schoolDay: r.school_day,
            institution: { id: schoolId, name: membership.name },
            foundation,
            staff: {
              departments: r.employee_departments,
              activeEmployees: r.active_employees,
              enabledEmployees: r.enabled_employees,
              reviewers: r.reviewers,
            },
            staffSteps: [
              step(
                "departments",
                "Create employee departments",
                BigInt(r.employee_departments) > 0n,
                "Employees",
                null,
                "Use departments for employment records; these do not replace academic departments.",
              ),
              step(
                "colleague",
                "Activate and grant access to the first colleague",
                BigInt(r.enabled_employees) > 0n,
                "Employees",
                null,
                "Draft employees, pending invitations and inactive memberships do not count. The owner can begin admissions without creating a second account.",
              ),
            ],
            intakes: page.slice(0, 100).map((x) => ({
              id: x.id,
              name: x.payload.name,
              code: x.payload.code,
              status: x.payload.status,
            })),
            next: page.length > 100 ? page[99].id : null,
            intake,
          };
        },
        true,
      );
    },
  };
}
