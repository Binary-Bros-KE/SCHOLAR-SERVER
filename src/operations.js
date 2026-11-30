import { authorizeWebRoles } from "./web-context.js";
import { fail } from "./errors.js";

export function createOperationsService(pool, { withSchool }) {
  const within = (token, school, context, work) =>
    withSchool(
      token,
      school,
      false,
      async (c, user, membership) => {
        await authorizeWebRoles(
          c,
          token,
          school,
          user.user_id,
          membership,
          context,
          ["super_admin", "auditor"],
        );
        return work(c);
      },
      true,
    );
  return {
    operationalReport(token, school, context) {
      return within(token, school, context, async (c) => {
        // One statement gives all totals the same PostgreSQL snapshot.
        const { rows } = await c.query(
          `SELECT now() AS generated_at,
          (SELECT count(*)::text FROM sync_records WHERE school_id=$1 AND entity_type='student' AND NOT deleted) AS students,
          (SELECT count(*)::text FROM memberships WHERE school_id=$1 AND active) AS active_memberships,
          (SELECT count(*)::text FROM student_program_registrations WHERE school_id=$1 AND status='active') AS active_programs,
          (SELECT count(*)::text FROM course_registrations WHERE school_id=$1 AND status='registered') AS registered_courses,
          (SELECT count(*)::text FROM teaching_publications WHERE school_id=$1 AND status='published') AS published_offerings,
          (SELECT COALESCE(sum(amount_minor),0)::text FROM finance_invoices WHERE school_id=$1 AND status='issued') AS invoiced_minor,
          (SELECT COALESCE(sum(amount_minor),0)::text FROM finance_payments WHERE school_id=$1 AND status='posted') AS collected_minor,
          (SELECT COALESCE(sum(amount_minor),0)::text FROM finance_allocations WHERE school_id=$1 AND status='active') AS allocated_minor,
          (SELECT COALESCE(sum(movement_minor),0)::text FROM finance_entries WHERE school_id=$1) AS ledger_difference_minor`,
          [school],
        );
        const r = rows[0];
        return {
          ...r,
          outstanding_minor: String(
            BigInt(r.invoiced_minor) - BigInt(r.allocated_minor),
          ),
          unallocated_minor: String(
            BigInt(r.collected_minor) - BigInt(r.allocated_minor),
          ),
          net_minor: String(
            BigInt(r.invoiced_minor) - BigInt(r.collected_minor),
          ),
          currency: "KES",
        };
      });
    },
    operationalAudit(
      token,
      school,
      context,
      { after = null, through = null } = {},
    ) {
      return within(token, school, context, async (c) => {
        const valid = (x) =>
          typeof x === "string" &&
          /^(0|[1-9][0-9]{0,18})$/.test(x) &&
          BigInt(x) <= 9223372036854775807n;
        if (
          (after !== null && !valid(after)) ||
          (through !== null && !valid(through))
        )
          fail(400, "INVALID_INPUT");
        const ceiling =
          through ??
          (
            await c.query(
              "SELECT COALESCE(max(sequence),0)::text AS value FROM audit_events WHERE school_id=$1",
              [school],
            )
          ).rows[0].value;
        if (BigInt(after ?? "0") > BigInt(ceiling)) fail(400, "INVALID_INPUT");
        // Deliberately omit arbitrary details: old events may contain sensitive payloads.
        const { rows } = await c.query(
          "SELECT sequence::text,event,entity_id,actor_id,created_at FROM audit_events WHERE school_id=$1 AND sequence>$2::bigint AND sequence<=$3::bigint ORDER BY audit_events.sequence LIMIT 101",
          [school, after ?? "0", ceiling],
        );
        return {
          through: ceiling,
          rows: rows.slice(0, 100),
          next: rows.length > 100 ? rows[99].sequence : null,
        };
      });
    },
  };
}
