import { createHash, randomUUID } from "node:crypto";
import { authorizeWebRoles } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { admissionDay } from "./domain/admissions.js";
import { admissionInput } from "./domain/student-admission.js";
import { admissionNumber } from "./domain/institution-profile.js";
import { fail } from "./errors.js";
import { activeCohorts, addCohortMember } from "./cohorts.js";
import { checkedPaymentMethod, listPaymentMethods } from "./payment-methods.js";
import { recordFeePayment } from "./finance-payments.js";
import * as v from "./validation.js";
import { hashPassword } from "./security.js";
import { notifyUsers, staffUsers } from "./notifications.js";

// Creates the student, course enrolment and admission record, numbering the admission.
// Callers hold the transaction; the lock serialises admission numbers per institution.
export async function admitStudent(c, s, actor, { courseId, cohortId = null, student, details }, today) {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,912))", [s]);
  const course = (
    await c.query(
      "SELECT id,status,payload FROM courses WHERE school_id=$1 AND id=$2 FOR SHARE",
      [s, courseId],
    )
  ).rows[0];
  if (!course || course.status !== "active")
    fail(409, "STUDENT_ADMISSION_COURSE_UNAVAILABLE");
  // The fee is paid with one of the institution's payment methods; its name is kept with the
  // admission so the record still reads correctly if the method is renamed or deleted later.
  const method = await checkedPaymentMethod(c, s, details.paymentMethod, details.upfrontFeeMinor, details.transactionCode);
  details = { ...details, paymentMethodId: method.id, paymentMethod: method.name };
  if (details.upfrontFeeMinor > course.payload.feeMinor)
    fail(400, "STUDENT_ADMISSION_FEE_EXCEEDS_COURSE");
  const abbreviation = (
    await c.query("SELECT payload->>'abbreviation' AS a FROM institution_profiles WHERE school_id=$1", [s])
  ).rows[0]?.a;
  if (!abbreviation) fail(409, "STUDENT_ADMISSION_ABBREVIATION_REQUIRED");
  // [ABBR]-[MON]-[COUNT] from a running count; numbers already in use are skipped.
  await c.query(
    "INSERT INTO admission_number_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
    [s],
  );
  let count = (
    await c.query("SELECT next_number FROM admission_number_heads WHERE school_id=$1 FOR UPDATE", [s])
  ).rows[0].next_number;
  while (
    (
      await c.query(
        "SELECT 1 FROM sync_records WHERE school_id=$1 AND entity_type='student' AND upper(payload->>'admissionNumber')=$2",
        [s, admissionNumber(abbreviation, details.admissionDate, count)],
      )
    ).rowCount
  )
    count++;
  student.admissionNumber = admissionNumber(abbreviation, details.admissionDate, count);
  await c.query("UPDATE admission_number_heads SET next_number=$2 WHERE school_id=$1", [s, count + 1]);
  // Students replicate to offline devices through the sync change log.
  const studentId = randomUUID();
  const row = (
    await c.query(
      "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,'student',$2,1,$3) RETURNING updated_at",
      [s, studentId, student],
    )
  ).rows[0];
  const sequence = (
    await c.query(
      "UPDATE sync_heads SET sequence=sequence+1 WHERE school_id=$1 RETURNING sequence::text",
      [s],
    )
  ).rows[0].sequence;
  await c.query(
    "INSERT INTO sync_changes(school_id,sequence,record) VALUES($1,$2,$3)",
    [
      s,
      sequence,
      {
        schoolId: s,
        entityType: "student",
        entityId: studentId,
        version: 1,
        deleted: false,
        payload: student,
        updatedAt: row.updated_at.toISOString(),
      },
    ],
  );
  // Every admitted student can sign in at once: email is the login, phone number the first password.
  // An email that already has a login in this institution keeps it, so no new login is made for it.
  let login = "created";
  if (
    (await c.query("SELECT 1 FROM users WHERE email=$1 AND school_id=$2", [details.email, s]))
      .rowCount
  )
    login = "email-in-use";
  else {
    const userId = randomUUID();
    await c.query(
      "INSERT INTO users(id,email,name,password_hash,school_id) VALUES($1,$2,$3,$4,$5)",
      [
        userId,
        details.email,
        `${student.firstName} ${student.lastName}`.trim(),
        await hashPassword(details.phone),
        s,
      ],
    );
    await c.query(
      "INSERT INTO memberships(school_id,user_id,role,legacy_access) VALUES($1,$2,'staff',false)",
      [s, userId],
    );
    await c.query(
      "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,'student','student',ARRAY[$3::uuid])",
      [s, userId, studentId],
    );
  }
  const enrollmentId = randomUUID(),
    admissionId = randomUUID(),
    academicYear = Number(today.slice(0, 4));
  await c.query(
    "INSERT INTO course_enrollments(school_id,id,course_id,student_id,enrolled_by) VALUES($1,$2,$3,$4,$5)",
    [s, enrollmentId, course.id, studentId, actor],
  );
  // The fee paid at admission is a Finance payment like any other: it gets a receipt number, is
  // credited to the student's Finance account and is listed in Finance → Transactions. Cash has
  // no reference of its own, so the admission number stands in for it.
  let receipt = null;
  if (details.upfrontFeeMinor > 0)
    receipt = await recordFeePayment(c, s, actor, {
      studentId,
      studentName: `${student.firstName} ${student.lastName}`.trim(),
      amountMinor: details.upfrontFeeMinor,
      account: method.financeAccount,
      reference: (method.referenceRequired && details.transactionCode) || student.admissionNumber,
      paidOn: details.admissionDate,
      year: today.slice(0, 4),
      reason: "Fee paid at admission",
      description: `Admission fee · ${course.payload.name}`,
      paymentMethod: method.name,
      paymentMethodId: method.id,
    });
  // Course name, duration and fee are kept as agreed at admission.
  const payload = {
    ...details,
    ...(receipt ? { receiptNumber: receipt.number, financePaymentId: receipt.id } : {}),
    course: {
      id: course.id,
      name: course.payload.name,
      duration: course.payload.duration,
      feeMinor: course.payload.feeMinor,
    },
  };
  await c.query(
    "INSERT INTO student_admissions(school_id,id,student_id,enrollment_id,academic_year,payload,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)",
    [s, admissionId, studentId, enrollmentId, academicYear, payload, actor],
  );
  await c.query(
    "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'student.admitted',$3,$4)",
    [
      s,
      actor,
      studentId,
      {
        admissionId,
        admissionNumber: student.admissionNumber,
        courseId: course.id,
        upfrontFeeMinor: details.upfrontFeeMinor,
        paymentMethod: details.paymentMethod,
      },
    ],
  );
  // An optional cohort of the same course; otherwise the student is placed later on the Cohorts page.
  let cohort = null;
  if (cohortId) {
    const row = (await c.query("SELECT course_id FROM cohorts WHERE school_id=$1 AND id=$2", [s, cohortId])).rows[0];
    if (!row) fail(400, "COHORT_NOT_FOUND");
    if (row.course_id !== course.id) fail(409, "COHORT_DIFFERENT_COURSE");
    cohort = await addCohortMember(c, s, actor, cohortId, studentId);
  }
  const result = {
    cohort: cohort?.cohortName ?? null,
    admissionId,
    studentId,
    admissionNumber: student.admissionNumber,
    name: `${student.firstName} ${student.lastName}`,
    course: course.payload.name,
    academicYear,
    login,
    receiptNumber: receipt?.number ?? null,
  };
  // Tell the other admissions staff (not whoever admitted the student).
  await notifyUsers(c, s, (await staffUsers(c, s, ["super_admin", "registrar"], "Students")).filter((id) => id !== actor), {
    kind: "student.admitted",
    title: `New student admitted: ${result.name}`,
    body: `${result.admissionNumber} · ${result.course}`,
    page: "Students",
  });
  return result;
}
const admitters = ["super_admin", "registrar"];
export function createStudentAdmissionService(pool, { withSchool }) {
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebRoles(c, token, s, user.user_id, m, context, admitters);
        return work(c, user.user_id);
      },
      true,
    );
  return {
    studentAdmissionForm(token, s, context) {
      return within(token, s, context, async (c) => {
        const today = admissionDay();
        const courses = (
          await c.query(
            "SELECT id,payload FROM courses WHERE school_id=$1 AND status='active' ORDER BY lower(payload->>'name'),id",
            [s],
          )
        ).rows;
        const profile = (
          await c.query("SELECT payload->>'abbreviation' AS abbreviation FROM institution_profiles WHERE school_id=$1", [s])
        ).rows[0];
        const head = (
          await c.query("SELECT next_number FROM admission_number_heads WHERE school_id=$1", [s])
        ).rows[0];
        return {
          academicYear: Number(today.slice(0, 4)),
          today,
          // Preview only; the number is assigned when the admission is saved.
          abbreviation: profile?.abbreviation || null,
          nextNumber: head?.next_number ?? 1,
          // Optional placement at admission; the form lists those of the chosen course.
          cohorts: (await activeCohorts(c, s)).map((x) => ({ id: x.id, name: x.name, courseId: x.courseId, schedule: x.schedule, tutorName: x.tutorName, students: x.students, capacity: x.capacity })),
          paymentMethods: await listPaymentMethods(c, s, { activeOnly: true }),
          courses: courses.map((r) => ({
            id: r.id,
            name: r.payload.name,
            duration: r.payload.duration,
            feeMinor: r.payload.feeMinor,
          })),
        };
      });
    },
    studentAdmissionCommand(token, s, context, input) {
      v.fields(input, ["operationId", "admission"]);
      v.uuid(input.operationId);
      const today = admissionDay(),
        { courseId, cohortId, student, details } = admissionInput(input.admission, today);
      const requestHash = createHash("sha256")
        .update(JSON.stringify(canonicalAcademic(input)))
        .digest("hex");
      return within(token, s, context, async (c, actor) => {
        await c.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,912))",
          [s],
        );
        const old = (
          await c.query(
            "SELECT * FROM student_admission_commands WHERE school_id=$1 AND operation_id=$2",
            [s, input.operationId],
          )
        ).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash)
            fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const result = await admitStudent(c, s, actor, { courseId, cohortId, student, details }, today);
        await c.query(
          "INSERT INTO student_admission_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, result],
        );
        return result;
      });
    },
  };
}
