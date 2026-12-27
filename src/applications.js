import { createHash, randomUUID } from "node:crypto";
import { transaction } from "./database.js";
import { tenantSlug } from "./tenants.js";
import { requireSubscription } from "./subscriptions.js";
import { appearanceRecord } from "./domain/appearance.js";
import { authorizeWebRoles } from "./web-context.js";
import { fail } from "./errors.js";
import { applicationInput } from "./domain/application.js";
import { canonicalAcademic } from "./domain/academics.js";
import { admissionDay } from "./domain/admissions.js";
import { admissionInput, RELIGIONS } from "./domain/student-admission.js";
import { requiredDeposit } from "./domain/admission-settings.js";
import { admitStudent } from "./student-admissions.js";
import { activeCohorts } from "./cohorts.js";
import { listPaymentMethods } from "./payment-methods.js";
import { applicationEmail, loadAdmissionSettings } from "./application-mail.js";
import * as v from "./validation.js";
import { notifyUsers, staffUsers } from "./notifications.js";

// An admitted application moves to Students, so "all" means every application still here:
// open and rejected ones. Admitted ones stay reachable by their own filter and in the stats.
const STATUS_FILTERS = {
  open: ["new", "acknowledged"],
  new: ["new"],
  acknowledged: ["acknowledged"],
  admitted: ["admitted"],
  rejected: ["rejected"],
  all: ["new", "acknowledged", "rejected"],
};
// Acknowledging emails the deposit request; admitting needs an acknowledgement first.
const TRANSITIONS = {
  acknowledge: { from: ["new"], to: "acknowledged" },
  reject: { from: ["new", "acknowledged"], to: "rejected" },
  admit: { from: ["acknowledged"], to: "admitted" },
  "retry-email": { from: ["acknowledged", "rejected"], to: undefined },
};
// Applicants type their religion; admissions keep one of a few values.
const religionOf = (value) => {
  const r = String(value ?? "").trim().toLowerCase();
  return !r ? "" : RELIGIONS.includes(r) ? r : "other";
};
// Admitting from an application reuses what the applicant already gave; only the
// admission itself (dates, payment, cohort) is entered at this point.
const cleanPhone = (value) => String(value ?? "").replace(/[s().-]/g, "");
function fromApplication(p) {
  return {
    gender: String(p.gender ?? "").trim().toLowerCase(),
    phone: cleanPhone(p.phone),
    nationalId: String(p.nationalId ?? "").replace(/s+/g, ""),
    emergencyContact: {
      firstName: String(p.emergencyFirstName ?? ""),
      lastName: String(p.emergencyLastName || p.lastName || ""),
      relation: String(p.emergencyRelationship ?? ""),
      phone: cleanPhone(p.emergencyPhone),
    },
  };
}

export function createApplicationService(pool, { withSchool, mailer }) {
  const reviewing = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebRoles(c, token, s, user.user_id, m, context, ["super_admin", "registrar"]);
        return work(c, user.user_id);
      },
      true,
    );
  async function publicSchool(slug, work) {
    tenantSlug(slug);
    return transaction(pool, async (c) => {
      const school = (
        await c.query("SELECT id,name,slug,status FROM schools WHERE slug=$1", [
          slug,
        ])
      ).rows[0];
      if (!school) fail(404, "TENANT_NOT_FOUND");
      await c.query(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended($1,808))",
        [school.id],
      );
      // Re-read after the lifecycle lock, so suspension cannot race a submission.
      const active = (
        await c.query("SELECT 1 FROM schools WHERE id=$1 AND status='active'", [
          school.id,
        ])
      ).rowCount;
      if (!active) fail(423, "TENANT_SUSPENDED");
      if (
        !(
          await c.query("SELECT 1 FROM tenant_licences WHERE school_id=$1", [
            school.id,
          ])
        ).rowCount
      )
        fail(423, "TENANT_LICENCE_INVALID");
      await c.query("SELECT set_config('app.school_id',$1,true)", [school.id]);
      await c.query("SET LOCAL ROLE scholar_tenant");
      await requireSubscription(c, school.id);
      return work(c, school);
    });
  }
  return {
    publicApplicationForm(slug) {
      return publicSchool(slug, async (c, s) => ({
        school: {
          name: s.name,
          slug: s.slug,
          appearance: await appearanceRecord(c, s.id),
        },
        courses: (
          await c.query(
            "SELECT id,payload->>'name' AS name,payload->>'duration' AS duration FROM courses WHERE school_id=$1 AND status='active' ORDER BY lower(payload->>'name'),id",
            [s.id],
          )
        ).rows,
      }));
    },
    submitPublicApplication(slug, input) {
      const { operationId, courseId, payload } = applicationInput(input);
      const hash = createHash("sha256")
        .update(JSON.stringify({ courseId, ...payload }))
        .digest("hex");
      return publicSchool(slug, async (c, s) => {
        await c.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,914))",
          [s.id + operationId],
        );
        const old = (
          await c.query(
            "SELECT id,request_hash FROM student_applications WHERE school_id=$1 AND operation_id=$2",
            [s.id, operationId],
          )
        ).rows[0];
        if (old) {
          if (old.request_hash !== hash) fail(409, "OPERATION_REUSED");
          return { reference: old.id };
        }
        const course = (
          await c.query(
            "SELECT payload->>'name' AS name FROM courses WHERE school_id=$1 AND id=$2 AND status='active' FOR SHARE",
            [s.id, courseId],
          )
        ).rows[0];
        if (!course) fail(409, "APPLICATION_COURSE_UNAVAILABLE");
        const id = randomUUID();
        await c.query(
          "INSERT INTO student_applications(school_id,id,operation_id,request_hash,course_id,course_name,payload) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [s.id, id, operationId, hash, courseId, course.name, payload],
        );
        await notifyUsers(c, s.id, await staffUsers(c, s.id, ["super_admin", "registrar"], "Applications"), {
          kind: "application.received",
          title: `New application: ${[payload.firstName, payload.lastName].filter(Boolean).join(" ") || "Applicant"}`,
          body: course.name,
          page: "Applications",
        });
        return { reference: id };
      });
    },
    applications(token, s, context, query = {}) {
      const offset = Number(query.offset ?? 0),
        search = String(query.search ?? "").trim(),
        status = String(query.status || "open");
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > 100000 ||
        search.length > 200 ||
        !Object.hasOwn(STATUS_FILTERS, status)
      )
        fail(400, "INVALID_INPUT");
      return reviewing(token, s, context, async (c) => {
        const rows = (
          await c.query(
            "SELECT id,version,course_name,status,decision,payload,created_at,updated_at FROM student_applications WHERE school_id=$1 AND status=ANY($4::text[]) AND ($2='' OR position(lower($2) IN lower(concat_ws(' ',payload->>'firstName',payload->>'lastName',payload->>'email',course_name)))>0) ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET $3",
            [s, search, offset, STATUS_FILTERS[status]],
          )
        ).rows;
        // Stats cover every application, whatever the filter or search.
        const stats = (
          await c.query(
            "SELECT count(*) FILTER (WHERE status='new')::int AS new,count(*) FILTER (WHERE status='acknowledged')::int AS acknowledged,count(*) FILTER (WHERE status='admitted')::int AS admitted,count(*) FILTER (WHERE status='rejected')::int AS rejected,count(*) FILTER (WHERE created_at>=now()-interval '7 days')::int AS week FROM student_applications WHERE school_id=$1",
            [s],
          )
        ).rows[0];
        const school = (await c.query("SELECT slug FROM schools WHERE id=$1", [s])).rows[0];
        return { slug: school.slug, rows: rows.slice(0, 50), hasMore: rows.length > 50, stats };
      });
    },
    applicationDetail(token, s, context, id) {
      id = v.uuid(id);
      return reviewing(token, s, context, async (c) => {
        const application = (
          await c.query(
            "SELECT id,version,course_id,course_name,status,decision,student_id,payload,created_at,updated_at FROM student_applications WHERE school_id=$1 AND id=$2",
            [s, id],
          )
        ).rows[0];
        if (!application) fail(404, "APPLICATION_NOT_FOUND");
        const course = (
          await c.query("SELECT status,payload FROM courses WHERE school_id=$1 AND id=$2", [
            s,
            application.course_id,
          ])
        ).rows[0];
        const { settings } = await loadAdmissionSettings(c, s);
        const feeMinor = Number(course?.payload.feeMinor ?? 0);
        const emails = (
          await c.query(
            "SELECT id,kind,recipient,status,attempts,last_error,created_at,sent_at FROM application_emails WHERE school_id=$1 AND application_id=$2 ORDER BY created_at DESC",
            [s, id],
          )
        ).rows;
        return {
          application,
          course: { active: course?.status === "active", feeMinor },
          deposit: { ...settings.deposit, requiredMinor: requiredDeposit(feeMinor, settings.deposit) },
          mailConfigured: Boolean(settings.mail.host && settings.mail.fromEmail),
          today: admissionDay(),
          emails,
          // Cohorts of this course the applicant can be placed in when admitted.
          cohorts: (await activeCohorts(c, s, application.course_id)).map((x) => ({ id: x.id, name: x.name, schedule: x.schedule, students: x.students, capacity: x.capacity })),
          paymentMethods: await listPaymentMethods(c, s, { activeOnly: true }),
        };
      });
    },
    applicationCommand(token, s, context, input) {
      v.fields(
        input,
        ["operationId", "applicationId", "version", "action", "reason", "admission"],
        ["operationId", "applicationId", "version", "action"],
      );
      v.uuid(input.operationId);
      v.uuid(input.applicationId);
      if (!Number.isSafeInteger(input.version) || input.version < 1 || input.version >= 2147483646)
        fail(400, "INVALID_INPUT");
      const { action } = input;
      if (!Object.hasOwn(TRANSITIONS, action)) fail(400, "INVALID_INPUT");
      let reason;
      if (action === "reject") {
        reason = typeof input.reason === "string" ? input.reason.trim() : "";
        if (reason.length < 3 || reason.length > 1000) fail(400, "APPLICATION_REASON_REQUIRED");
      } else if (input.reason !== undefined) fail(400, "INVALID_INPUT");
      if ((action === "admit") !== (input.admission !== undefined)) fail(400, "INVALID_INPUT");
      if (action === "admit")
        v.fields(
          input.admission,
          [
            "admissionDate",
            "cohortStartDate",
            "upfrontFeeMinor",
            "paymentMethod",
            "transactionCode",
            "cohortId",
          ],
          [
            "admissionDate",
            "cohortStartDate",
            "upfrontFeeMinor",
            "paymentMethod",
            "transactionCode",
          ],
        );
      const requestHash = createHash("sha256")
        .update(JSON.stringify(canonicalAcademic(input)))
        .digest("hex");
      return reviewing(token, s, context, async (c, actor) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,915))", [s]);
        const old = (
          await c.query(
            "SELECT * FROM student_application_commands WHERE school_id=$1 AND operation_id=$2",
            [s, input.operationId],
          )
        ).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash)
            fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const app = (
          await c.query(
            "SELECT id,version,course_id,course_name,status,decision,payload FROM student_applications WHERE school_id=$1 AND id=$2 FOR UPDATE",
            [s, input.applicationId],
          )
        ).rows[0];
        if (!app) fail(404, "APPLICATION_NOT_FOUND");
        if (app.version !== input.version) fail(409, "STALE_APPLICATION");
        if (!TRANSITIONS[action].from.includes(app.status))
          fail(409, "APPLICATION_INVALID_TRANSITION");
        const p = app.payload,
          now = new Date().toISOString(),
          decision = { ...app.decision },
          next = TRANSITIONS[action].to;
        let email = null,
          admitted = null;
        if (action === "retry-email") {
          // Sends the latest failed email again; the application itself is unchanged.
          const r = await c.query(
            "UPDATE application_emails SET status='queued',attempts=0,last_error=NULL,next_attempt_at=now() WHERE school_id=$1 AND id=(SELECT id FROM application_emails WHERE school_id=$1 AND application_id=$2 ORDER BY created_at DESC LIMIT 1) AND status='failed'",
            [s, app.id],
          );
          if (!r.rowCount) fail(409, "APPLICATION_NO_FAILED_EMAIL");
        } else {
          const { settings } = await loadAdmissionSettings(c, s);
          const course = (
            await c.query("SELECT payload FROM courses WHERE school_id=$1 AND id=$2", [
              s,
              app.course_id,
            ])
          ).rows[0];
          const feeMinor = Number(course?.payload.feeMinor ?? 0),
            depositMinor = requiredDeposit(feeMinor, settings.deposit);
          const school =
            (await c.query("SELECT payload->>'name' AS name FROM institution_profiles WHERE school_id=$1", [s]))
              .rows[0]?.name ||
            (await c.query("SELECT name FROM schools WHERE id=$1", [s])).rows[0].name;
          const mail = {
            school,
            firstName: p.firstName,
            course: app.course_name,
            reference: app.id,
          };
          if (action === "acknowledge") {
            Object.assign(decision, { acknowledgedAt: now, acknowledgedBy: actor, depositMinor });
            email = applicationEmail("acknowledged", {
              ...mail,
              feeMinor,
              depositMinor,
              deposit: settings.deposit,
              paymentInstructions: settings.paymentInstructions,
            });
          } else if (action === "reject") {
            Object.assign(decision, { rejectedAt: now, rejectedBy: actor, reason, rejectedFrom: app.status });
            email = applicationEmail("rejected", { ...mail, reason });
          } else {
            const a = input.admission;
            const today = admissionDay();
            const parsed = admissionInput(
              {
                courseId: app.course_id,
                admissionDate: a.admissionDate,
                cohortStartDate: a.cohortStartDate,
                upfrontFeeMinor: a.upfrontFeeMinor,
                paymentMethod: a.paymentMethod,
                transactionCode: a.transactionCode,
                firstName: p.firstName,
                lastName: p.lastName,
                birthDate: p.birthDate,
                religion: religionOf(p.religion),
                nationality: String(p.nationality ?? "").slice(0, 60),
                email: p.email,
                ...fromApplication(p),
                ...(a.cohortId ? { cohortId: a.cohortId } : {}),
              },
              today,
            );
            if (parsed.details.upfrontFeeMinor < depositMinor) fail(409, "APPLICATION_DEPOSIT_TOO_LOW");
            admitted = await admitStudent(c, s, actor, parsed, today);
            Object.assign(decision, {
              admittedAt: now,
              admittedBy: actor,
              admissionNumber: admitted.admissionNumber,
              depositPaidMinor: parsed.details.upfrontFeeMinor,
            });
          }
          await c.query(
            "UPDATE student_applications SET status=$3,version=version+1,decision=$4,student_id=COALESCE($5,student_id),updated_at=now() WHERE school_id=$1 AND id=$2",
            [s, app.id, next, decision, admitted?.studentId ?? null],
          );
          if (email)
            await c.query(
              "INSERT INTO application_emails(school_id,id,application_id,kind,recipient,subject,body) VALUES($1,$2,$3,$4,$5,$6,$7)",
              [s, randomUUID(), app.id, next, p.email, email.subject, email.body],
            );
          await c.query(
            "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
            [s, actor, "application." + next, app.id, { from: app.status, reason, admissionNumber: admitted?.admissionNumber }],
          );
        }
        const response = {
          status: next ?? app.status,
          version: action === "retry-email" ? app.version : app.version + 1,
          admissionNumber: admitted?.admissionNumber ?? null,
          studentId: admitted?.studentId ?? null,
          login: admitted?.login ?? null,
          emailQueued: Boolean(email) || action === "retry-email",
        };
        await c.query(
          "INSERT INTO student_application_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, response],
        );
        return response;
      }).then((response) => {
        if (response.emailQueued && !response.replayed) mailer?.kick();
        return response;
      });
    },
  };
}
