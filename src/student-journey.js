import { authorizeWebRoles } from "./web-context.js";
import * as v from "./validation.js";
import { fail } from "./errors.js";

export function createStudentJourneyService(pool, { withSchool }) {
  return {
    studentJourney(token, s, context, query = {}) {
      const kind = query.kind ?? "student";
      if (!["application", "student"].includes(kind))
        fail(400, "INVALID_INPUT");
      const id = query.id == null ? null : v.uuid(query.id),
        after = query.after == null ? null : v.uuid(query.after);
      const registrationId =
        query.registrationId == null ? null : v.uuid(query.registrationId);
      const search = query.search == null ? "" : String(query.search).trim();
      if (search.length > 200 || (!id && registrationId))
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
          const capabilities = {
            admissions: role !== "accountant",
            registration: role !== "accountant",
            finance: role !== "registrar",
            configure: role === "super_admin",
          };
          if (kind === "application" && !capabilities.admissions)
            fail(403, "FORBIDDEN");
          if (!id) {
            const { rows } = await c.query(
              kind === "application"
                ? `SELECT id,concat_ws(' ',payload->>'firstName',payload->>'lastName') AS name,payload->>'reference' AS reference,payload->>'state' AS status FROM admission_applications WHERE school_id=$1 AND ($2::uuid IS NULL OR id>$2) AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',payload->>'firstName',payload->>'lastName',payload->>'reference')))>0) ORDER BY id LIMIT 51`
                : `SELECT entity_id AS id,concat_ws(' ',payload->>'firstName',payload->>'lastName') AS name,payload->>'admissionNumber' AS admission_number,CASE WHEN (payload->>'active')::boolean THEN 'active' ELSE 'inactive' END AS status FROM sync_records WHERE school_id=$1 AND entity_type='student' AND NOT deleted AND ($2::uuid IS NULL OR entity_id>$2) AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',payload->>'firstName',payload->>'lastName',payload->>'admissionNumber')))>0) ORDER BY entity_id LIMIT 51`,
              [s, after, search],
            );
            return {
              capabilities,
              records: rows.slice(0, 50),
              next: rows.length > 50 ? rows[49].id : null,
            };
          }
          const {
            rows: [clock],
          } = await c.query(
            "SELECT now() AS checked_at,to_char(now() AT TIME ZONE 'Africa/Nairobi','YYYY-MM-DD') AS day",
          );
          let application = null,
            studentId = kind === "student" ? id : null,
            linkedRegistration = null;
          if (kind === "application") {
            const {
              rows: [a],
            } = await c.query(
              "SELECT payload FROM admission_applications WHERE school_id=$1 AND id=$2",
              [s, id],
            );
            if (!a) fail(404, "NOT_FOUND");
            const p = a.payload;
            application = {
              id,
              name: [p.firstName, p.lastName].filter(Boolean).join(" "),
              state: p.state,
              missingDocuments: p.documents.filter(
                (d) => d.required && !d.verified,
              ).length,
              unmetConditions: p.conditions.filter((q) => !q.satisfied).length,
              offerExpired:
                p.state === "expired" ||
                (["offered", "accepted"].includes(p.state) &&
                  !!p.offerExpiresOn &&
                  p.offerExpiresOn < clock.day),
            };
            studentId = p.conversion?.studentId ?? null;
            linkedRegistration = p.conversion?.registrationId ?? null;
          }
          let student = null,
            registrations = [],
            selected = null,
            billing = null;
          if (studentId) {
            const {
              rows: [person],
            } = await c.query(
              "SELECT entity_id AS id,payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted",
              [s, studentId],
            );
            if (!person) fail(404, "NOT_FOUND");
            student = {
              id: person.id,
              name: [person.payload.firstName, person.payload.lastName]
                .filter(Boolean)
                .join(" "),
              admissionNumber: person.payload.admissionNumber,
              active: person.payload.active,
            };
            const { rows } = await c.query(
              `SELECT r.id,r.status,r.intake_id,r.program_id, p.payload->>'name' AS program_name,i.payload->>'entryPeriodId' AS period_id,
          (SELECT count(*)::text FROM course_registrations x WHERE x.school_id=r.school_id AND x.registration_id=r.id AND x.status='registered') AS courses
          FROM student_program_registrations r LEFT JOIN academic_entities p ON p.school_id=r.school_id AND p.id=r.program_id AND p.kind='program'
          LEFT JOIN academic_entities i ON i.school_id=r.school_id AND i.id=r.intake_id AND i.kind='intake'
          WHERE r.school_id=$1 AND r.student_id=$2 ORDER BY r.admitted_at DESC,r.id DESC LIMIT 101`,
              [s, studentId],
            );
            if (rows.length > 100) fail(413, "JOURNEY_CONTEXT_LIMIT");
            registrations = rows;
            selected = registrationId
              ? rows.find((x) => x.id === registrationId)
              : linkedRegistration
                ? rows.find((x) => x.id === linkedRegistration)
                : (rows.find((x) =>
                    ["pending_registration", "active"].includes(x.status),
                  ) ?? rows[0]);
            if ((registrationId || linkedRegistration) && !selected)
              fail(404, "NOT_FOUND");
            selected ??= null;
            if (capabilities.finance && selected) {
              const {
                rows: [r],
              } = await c.query(
                `SELECT
            (SELECT count(*)::text FROM finance_fees f JOIN academic_entities p ON p.school_id=f.school_id AND p.id=$3::uuid AND p.kind='program' JOIN academic_entities t ON t.school_id=f.school_id AND t.id=$4::uuid AND t.kind='period' JOIN academic_entities y ON y.school_id=t.school_id AND y.id=(t.payload->>'yearId')::uuid AND y.kind='year'
              WHERE f.school_id=$1 AND f.payload->>'programId'=$3::uuid::text AND f.payload->>'periodId'=$4::uuid::text AND f.payload->>'status'='active' AND p.payload->>'status'='active' AND t.payload->>'status'<>'closed' AND y.payload->>'status'='open') AS matching_fees,
            count(*)::text AS issued_invoices,COALESCE(sum(i.amount_minor),0)::text AS invoiced_minor,
            COALESCE(sum((SELECT COALESCE(sum(a.amount_minor),0) FROM finance_allocations a WHERE a.school_id=i.school_id AND a.invoice_id=i.id AND a.status='active')),0)::text AS allocated_minor
            FROM finance_invoices i WHERE i.school_id=$1 AND i.registration_id=$2 AND i.period_id=$4 AND i.status='issued'`,
                [s, selected.id, selected.program_id, selected.period_id],
              );
              billing = {
                matchingFees: r.matching_fees,
                issuedInvoices: r.issued_invoices,
                invoicedMinor: r.invoiced_minor,
                allocatedMinor: r.allocated_minor,
                outstandingMinor: String(
                  BigInt(r.invoiced_minor) - BigInt(r.allocated_minor),
                ),
                currency: "KES",
              };
            }
          } else if (registrationId) fail(404, "NOT_FOUND");
          return {
            capabilities,
            checkedAt: clock.checked_at,
            schoolDay: clock.day,
            application,
            student,
            registrations,
            selectedRegistration: selected,
            billing,
          };
        },
        true,
      );
    },
  };
}
