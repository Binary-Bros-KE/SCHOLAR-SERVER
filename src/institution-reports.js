import { authorizeWebRoles } from "./web-context.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

const definitions = [
  {
    id: "enrollment",
    title: "Program enrollment",
    roles: ["super_admin", "registrar", "academic_admin", "auditor"],
  },
  {
    id: "debt",
    title: "Unpaid invoices",
    roles: ["super_admin", "accountant", "auditor"],
  },
  {
    id: "credit",
    title: "Unallocated receipts",
    roles: ["super_admin", "accountant", "auditor"],
  },
];
function civilDate(value) {
  if (value == null || value === "") return null;
  if (
    typeof value !== "string" ||
    !/^[1-9][0-9]{3}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    fail(400, "INVALID_INPUT");
  return value;
}
export function createInstitutionReportService(pool, { withSchool }) {
  return {
    institutionReport(token, school, context, query = {}) {
      const after = query.after ? v.uuid(query.after) : null;
      const search = String(query.search ?? "").trim();
      const from = civilDate(query.from),
        to = civilDate(query.to);
      if (search.length > 200 || (from && to && from > to))
        fail(400, "INVALID_INPUT");
      return withSchool(
        token,
        school,
        false,
        async (c, user, membership) => {
          const role = await authorizeWebRoles(
            c,
            token,
            school,
            user.user_id,
            membership,
            context,
            [
              "super_admin",
              "registrar",
              "academic_admin",
              "accountant",
              "auditor",
            ],
          );
          const allowed = definitions.filter((x) => x.roles.includes(role));
          const kind = query.kind ?? allowed[0].id;
          if (!definitions.some((x) => x.id === kind))
            fail(400, "INVALID_INPUT");
          if (!allowed.some((x) => x.id === kind)) fail(403, "FORBIDDEN");
          const statuses =
            kind === "enrollment"
              ? ["pending_registration", "active", "withdrawn", "transferred"]
              : kind === "debt"
                ? ["overdue", "current"]
                : [];
          const status = query.status || null;
          if (status && !statuses.includes(status)) fail(400, "INVALID_INPUT");
          if (kind !== "enrollment") {
            await c.query(
              "INSERT INTO finance_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
              [school],
            );
            await c.query(
              "SELECT revision FROM finance_heads WHERE school_id=$1 FOR SHARE",
              [school],
            );
          }
          let source;
          const identity = `concat_ws(' ',st.payload->>'firstName',st.payload->>'lastName') AS name,st.payload->>'admissionNumber' AS reference`;
          const studentJoin = `JOIN sync_records st ON st.school_id=r.school_id AND st.entity_type='student' AND st.entity_id=r.student_id AND NOT st.deleted`;
          if (kind === "enrollment")
            source = `SELECT r.id,${identity},p.payload->>'name' AS description,r.status,(r.admitted_at AT TIME ZONE 'Africa/Nairobi')::date AS date,NULL::date AS due_on,NULL::numeric AS amount,NULL::numeric AS remaining,NULL::integer AS overdue_days
          FROM student_program_registrations r ${studentJoin} LEFT JOIN academic_entities p ON p.school_id=r.school_id AND p.id=r.program_id AND p.kind='program' WHERE r.school_id=$1`;
          else if (kind === "debt")
            source = `SELECT r.id,${identity},r.number AS description,CASE WHEN (r.payload->>'dueOn')::date < (now() AT TIME ZONE 'Africa/Nairobi')::date THEN 'overdue' ELSE 'current' END AS status,r.issued_on AS date,(r.payload->>'dueOn')::date AS due_on,r.amount_minor AS amount,r.amount_minor-a.amount AS remaining,greatest(0,(now() AT TIME ZONE 'Africa/Nairobi')::date-(r.payload->>'dueOn')::date) AS overdue_days
          FROM finance_invoices r ${studentJoin} CROSS JOIN LATERAL (SELECT COALESCE(sum(amount_minor),0) AS amount FROM finance_allocations WHERE school_id=r.school_id AND invoice_id=r.id AND status='active') a WHERE r.school_id=$1 AND r.status='issued' AND r.amount_minor>a.amount`;
          else
            source = `SELECT r.id,${identity},r.number AS description,'unallocated'::text AS status,r.paid_on AS date,NULL::date AS due_on,r.amount_minor AS amount,r.amount_minor-a.amount AS remaining,NULL::integer AS overdue_days
          FROM finance_payments r ${studentJoin} CROSS JOIN LATERAL (SELECT COALESCE(sum(amount_minor),0) AS amount FROM finance_allocations WHERE school_id=r.school_id AND payment_id=r.id AND status='active') a WHERE r.school_id=$1 AND r.status='posted' AND r.amount_minor>a.amount`;
          const {
            rows: [result],
          } = await c.query(
            `WITH source AS (${source}), filtered AS (
          SELECT * FROM source WHERE ($3='' OR position(lower($3) IN lower(concat_ws(' ',name,reference,description)))>0) AND ($4::text IS NULL OR status=$4) AND ($5::date IS NULL OR date >= $5) AND ($6::date IS NULL OR date <= $6)
        ), page AS (SELECT * FROM filtered WHERE ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 51)
        SELECT now() AS generated_at,to_char(now() AT TIME ZONE 'Africa/Nairobi','YYYY-MM-DD') AS school_day,(SELECT count(*)::text FROM filtered) AS total,(SELECT COALESCE(sum(remaining),0)::text FROM filtered) AS remaining_minor,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'reference',reference,'description',description,'status',status,'date',date::text,'dueOn',due_on::text,'amountMinor',amount::text,'remainingMinor',remaining::text,'overdueDays',overdue_days) ORDER BY id) FROM page),'[]') AS records`,
            [school, after, search, status, from, to],
          );
          // One statement for all reconciliation figures: same snapshot, all-time scope.
          let reconciliation = null;
          if (kind !== "enrollment") {
            const {
              rows: [r],
            } = await c.query(
              `SELECT
            (SELECT COALESCE(sum(amount_minor),0)::text FROM finance_invoices WHERE school_id=$1 AND status='issued') AS invoiced,
            (SELECT COALESCE(sum(amount_minor),0)::text FROM finance_payments WHERE school_id=$1 AND status='posted') AS collected,
            (SELECT COALESCE(sum(e.movement_minor),0)::text FROM finance_entries e JOIN finance_journals j ON j.school_id=e.school_id AND j.id=e.journal_id WHERE e.school_id=$1 AND e.account='student_control') AS control,
            (SELECT COALESCE(sum(movement_minor),0)::text FROM finance_entries WHERE school_id=$1) AS ledger_difference,
            (SELECT count(*)::text FROM (SELECT journal_id FROM finance_entries WHERE school_id=$1 GROUP BY journal_id HAVING sum(movement_minor)<>0) bad) AS unbalanced_journals,
            (SELECT count(*)::text FROM finance_allocations a JOIN finance_invoices i ON i.school_id=a.school_id AND i.id=a.invoice_id JOIN finance_payments p ON p.school_id=a.school_id AND p.id=a.payment_id WHERE a.school_id=$1 AND a.status='active' AND (i.status<>'issued' OR p.status<>'posted' OR a.student_id<>i.student_id OR a.student_id<>p.student_id)) AS invalid_allocations`,
              [school],
            );
            reconciliation = {
              ...r,
              expectedControl: String(BigInt(r.invoiced) - BigInt(r.collected)),
              controlDifference: String(
                BigInt(r.control) - BigInt(r.invoiced) + BigInt(r.collected),
              ),
            };
          }
          const response = {
            kind,
            reports: allowed.map(({ id, title }) => ({ id, title })),
            statuses,
            generatedAt: result.generated_at,
            schoolDay: result.school_day,
            total: result.total,
            remainingMinor: result.remaining_minor,
            records: result.records.slice(0, 50),
            next: result.records.length > 50 ? result.records[49].id : null,
            reconciliation,
          };
          if (Buffer.byteLength(JSON.stringify(response)) > 1048576)
            fail(413, "REPORT_CONTEXT_LIMIT");
          return response;
        },
        true,
      );
    },
  };
}
