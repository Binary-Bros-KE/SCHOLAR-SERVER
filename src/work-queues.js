import { authorizeWebRoles } from "./web-context.js";
import * as v from "./validation.js";
import { fail } from "./errors.js";

const definitions = [
  {
    id: "admissions",
    title: "Admission follow-up",
    description:
      "Submitted applications, review, information requests, offers, acceptances and expired decisions. Drafts and enquiries remain in Admissions.",
    roles: ["super_admin", "registrar"],
  },
  {
    id: "registration",
    title: "Pending program activation",
    description:
      "Pending program registrations, including inactive students who need Registrar review.",
    roles: ["super_admin", "registrar"],
  },
  {
    id: "billing",
    title: "Initial billing",
    description:
      "Active students with pending or active programs and no issued invoice for the intake entry period. Fee setup may still be required.",
    roles: ["super_admin", "accountant"],
  },
  {
    id: "overdue",
    title: "Overdue invoices",
    description:
      "Issued invoices due before today in Africa/Nairobi with an unpaid balance after active allocations, including inactive or withdrawn students.",
    roles: ["super_admin", "accountant"],
  },
];
const admissionStates = [
  "submitted",
  "under_review",
  "awaiting_information",
  "offered",
  "accepted",
  "expired",
];
export function createWorkQueueService(pool, { withSchool }) {
  return {
    workQueue(token, s, context, query = {}) {
      const requested = query.queue ?? null;
      if (requested !== null && !definitions.some((x) => x.id === requested))
        fail(400, "INVALID_INPUT");
      const after = query.after == null ? null : v.uuid(query.after),
        search = String(query.search ?? "").trim(),
        status = query.status ?? null;
      if (
        search.length > 200 ||
        (status !== null && !admissionStates.includes(status))
      )
        fail(400, "INVALID_INPUT");
      return withSchool(
        token,
        s,
        false,
        async (c, actor, m) => {
          const role = await authorizeWebRoles(
            c,
            token,
            s,
            actor.user_id,
            m,
            context,
            ["super_admin", "registrar", "accountant"],
          );
          const allowed = definitions.filter((x) => x.roles.includes(role)),
            queue = requested ?? allowed[0].id;
          if (!allowed.some((x) => x.id === queue)) fail(403, "FORBIDDEN");
          if (status !== null && queue !== "admissions")
            fail(400, "INVALID_INPUT");
          let source;
          if (queue === "admissions")
            source = `SELECT a.id,'application'::text AS kind,concat_ws(' ',a.payload->>'firstName',a.payload->>'lastName') AS name,
        a.payload->>'reference' AS reference,a.payload->>'state' AS status,p.payload->>'name' AS program_name,i.payload->>'name' AS intake_name,NULL::text AS invoice_number
        FROM admission_applications a LEFT JOIN academic_entities i ON i.school_id=a.school_id AND i.id=(a.payload->>'intakeId')::uuid AND i.kind='intake'
        LEFT JOIN academic_entities p ON p.school_id=i.school_id AND p.id=(i.payload->>'programId')::uuid AND p.kind='program'
        WHERE a.school_id=$1 AND a.payload->>'state' IN ('submitted','under_review','awaiting_information','offered','accepted','expired')`;
          else {
            const columns = `'student'::text AS kind,concat_ws(' ',st.payload->>'firstName',st.payload->>'lastName') AS name,st.payload->>'admissionNumber' AS reference,
          r.student_id,r.id AS registration_id,r.status AS program_status,(st.payload->>'active')::boolean AS student_active,p.payload->>'name' AS program_name,i.payload->>'name' AS intake_name`;
            const joins = `JOIN sync_records st ON st.school_id=r.school_id AND st.entity_type='student' AND st.entity_id=r.student_id AND NOT st.deleted
          LEFT JOIN academic_entities p ON p.school_id=r.school_id AND p.id=r.program_id AND p.kind='program'
          LEFT JOIN academic_entities i ON i.school_id=r.school_id AND i.id=r.intake_id AND i.kind='intake'`;
            if (queue === "overdue")
              source = `SELECT inv.id,${columns},'overdue'::text AS status,inv.number AS invoice_number,inv.payload->>'dueOn' AS due_on,
          inv.period_id,t.payload->>'name' AS period_name,(inv.amount_minor-alloc.amount)::text AS outstanding_minor
          FROM finance_invoices inv JOIN student_program_registrations r ON r.school_id=inv.school_id AND r.id=inv.registration_id ${joins}
          LEFT JOIN academic_entities t ON t.school_id=inv.school_id AND t.id=inv.period_id AND t.kind='period'
          CROSS JOIN LATERAL (SELECT COALESCE(sum(a.amount_minor),0) AS amount FROM finance_allocations a WHERE a.school_id=inv.school_id AND a.invoice_id=inv.id AND a.status='active') alloc
          WHERE inv.school_id=$1 AND inv.status='issued' AND inv.payload->>'dueOn'<to_char(now() AT TIME ZONE 'Africa/Nairobi','YYYY-MM-DD') AND inv.amount_minor>alloc.amount`;
            else
              source = `SELECT r.id,${columns},r.status AS status,NULL::text AS invoice_number FROM student_program_registrations r ${joins}
          WHERE r.school_id=$1 AND ${queue === "registration" ? "r.status='pending_registration'" : `r.status IN ('pending_registration','active') AND st.payload->>'active'='true' AND NOT EXISTS(SELECT 1 FROM finance_invoices inv WHERE inv.school_id=r.school_id AND inv.registration_id=r.id AND inv.period_id=(i.payload->>'entryPeriodId')::uuid AND inv.status='issued')`}`;
          }
          // Only fixed SQL fragments are interpolated. All client filters remain parameters.
          const {
            rows: [result],
          } = await c.query(
            `WITH source AS (${source}), filtered AS (
        SELECT * FROM source WHERE ($3='' OR position(lower($3) IN lower(concat_ws(' ',name,reference,program_name,intake_name,invoice_number)))>0) AND ($4::text IS NULL OR status=$4)
      ), page AS (SELECT * FROM filtered WHERE ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 51)
      SELECT now() AS checked_at,to_char(now() AT TIME ZONE 'Africa/Nairobi','YYYY-MM-DD') AS school_day,
        (SELECT count(*)::text FROM filtered) AS total,COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM page p),'[]') AS records`,
            [s, after, search, status],
          );
          return {
            queue,
            queues: allowed.map(({ id, title, description }) => ({
              id,
              title,
              description,
            })),
            statuses: queue === "admissions" ? admissionStates : [],
            records: result.records.slice(0, 50),
            next: result.records.length > 50 ? result.records[49].id : null,
            total: result.total,
            checkedAt: result.checked_at,
            schoolDay: result.school_day,
          };
        },
        true,
      );
    },
  };
}
