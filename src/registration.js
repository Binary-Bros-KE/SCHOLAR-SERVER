import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { authorizeWebRoles } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { admissionDay } from "./domain/admissions.js";
import { studentProfile } from "./domain/registration.js";
import { assertTeachingEnrollment } from "./teaching-schedule.js";

export function createRegistrationService(pool, { withSchool }) {
  const within = (token, s, context, work) =>
    withSchool(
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
          ["super_admin", "registrar"],
        );
        return work(c, actor.user_id, role);
      },
      true,
    );
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  async function student(c, s, id) {
    v.uuid(id);
    const row = await one(
      c,
      "SELECT entity_id AS id,version,payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted",
      [s, id],
    );
    if (!row) fail(404, "NOT_FOUND");
    return row;
  }
  async function registration(c, s, id) {
    v.uuid(id);
    const row = await one(
      c,
      "SELECT * FROM student_program_registrations WHERE school_id=$1 AND id=$2",
      [s, id],
    );
    if (!row) fail(404, "NOT_FOUND");
    return row;
  }
  const academics = async (c, s) => {
    const rows = (
      await c.query(
        "SELECT id,kind,payload FROM academic_entities WHERE school_id=$1 ORDER BY id LIMIT 2001",
        [s],
      )
    ).rows;
    if (rows.length > 2000) fail(413, "REGISTRATION_CONTEXT_LIMIT");
    return rows;
  };
  function ref(records, id, kind) {
    const row = records.find((x) => x.id === id && x.kind === kind);
    if (!row) fail(409, "REGISTRATION_REFERENCE_UNAVAILABLE");
    return row.payload;
  }
  function event(history, actor, action, reason, extra = {}) {
    if (history.length >= 200) fail(409, "REGISTRATION_HISTORY_LIMIT");
    return [
      ...history,
      { actor, action, reason, at: new Date().toISOString(), ...extra },
    ];
  }
  const version = (row, input) => {
    if (row.version !== input.version) fail(409, "STALE_REGISTRATION_RECORD");
  };
  async function cohort(c, s, id, intake, records, exclude = null) {
    if (!id) return;
    v.uuid(id);
    const p = ref(records, id, "cohort");
    if (p.intakeId !== intake || p.status !== "active")
      fail(409, "REGISTRATION_COHORT_UNAVAILABLE");
    const count = Number(
      (
        await one(
          c,
          "SELECT count(*) FROM student_program_registrations WHERE school_id=$1 AND cohort_id=$2 AND status IN ('pending_registration','active') AND ($3::uuid IS NULL OR id<>$3)",
          [s, id, exclude],
        )
      ).count,
    );
    if (p.capacity !== null && count >= p.capacity)
      fail(409, "REGISTRATION_COHORT_FULL");
  }
  async function saveProgram(c, s, r, status, history) {
    return one(
      c,
      "UPDATE student_program_registrations SET status=$3,version=version+1,history=$4 WHERE school_id=$1 AND id=$2 RETURNING *",
      [s, r.id, status, JSON.stringify(history)],
    );
  }
  async function cancelCourses(c, s, r, actor, reason) {
    const rows = (
      await c.query(
        "SELECT * FROM course_registrations WHERE school_id=$1 AND registration_id=$2 AND status='registered'",
        [s, r.id],
      )
    ).rows;
    for (const course of rows)
      await c.query(
        "UPDATE course_registrations SET status='withdrawn',version=version+1,history=$3 WHERE school_id=$1 AND id=$2",
        [
          s,
          course.id,
          JSON.stringify(
            event(course.history, actor, "program.withdrawal", reason),
          ),
        ],
      );
  }
  return {
    async studentDirectory(token, s, context, query = {}) {
      return within(token, s, context, async (c) => {
        const revision = (
          await one(
            c,
            "SELECT COALESCE((SELECT revision::text FROM registration_heads WHERE school_id=$1),'0')||':'||COALESCE((SELECT revision::text FROM admission_heads WHERE school_id=$1),'0') AS value",
            [s],
          )
        ).value;
        if (query.revision && query.revision !== revision)
          fail(409, "REGISTRATION_DIRECTORY_CHANGED");
        if (query.after) v.uuid(query.after);
        const search = String(query.search ?? "").trim();
        if (search.length > 100) fail(400, "INVALID_INPUT");
        const rows = (
          await c.query(
            "SELECT entity_id AS id, 'student' AS kind,version,payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND NOT deleted AND ($2::uuid IS NULL OR entity_id>$2) AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',payload->>'firstName',payload->>'lastName',payload->>'admissionNumber')))>0) ORDER BY entity_id LIMIT 51",
            [s, query.after || null, search],
          )
        ).rows;
        return {
          records: rows.slice(0, 50),
          revision,
          next: rows.length > 50 ? rows[49].id : null,
        };
      });
    },
    async studentDetail(token, s, context, id) {
      return within(token, s, context, async (c, actor, role) => {
        const row = await student(c, s, id),
          profile = await one(
            c,
            "SELECT version,payload FROM student_profiles WHERE school_id=$1 AND student_id=$2",
            [s, id],
          );
        const registrations = (
          await c.query(
            "SELECT * FROM student_program_registrations WHERE school_id=$1 AND student_id=$2 ORDER BY admitted_at,id LIMIT 101",
            [s, id],
          )
        ).rows;
        const courses = (
          await c.query(
            "SELECT * FROM course_registrations WHERE school_id=$1 AND student_id=$2 ORDER BY id LIMIT 2001",
            [s, id],
          )
        ).rows;
        const priorLearning = (
          await c.query(
            "SELECT l.* FROM student_prior_learning l JOIN student_program_registrations r ON r.school_id=l.school_id AND r.id=l.registration_id WHERE l.school_id=$1 AND r.student_id=$2 ORDER BY l.id LIMIT 1001",
            [s, id],
          )
        ).rows;
        if (
          registrations.length > 100 ||
          courses.length > 2000 ||
          priorLearning.length > 1000
        )
          fail(413, "REGISTRATION_CONTEXT_LIMIT");
        const result = {
          student: row,
          capabilities: { manageAccess: role === "super_admin" },
          account:
            (
              await c.query(
                "SELECT u.id,u.name,u.email,m.active FROM workspace_assignments a JOIN users u ON u.id=a.user_id JOIN memberships m ON m.school_id=a.school_id AND m.user_id=a.user_id WHERE a.school_id=$1 AND a.workspace='student' AND a.scope_ids=ARRAY[$2::uuid]",
                [s, id],
              )
            ).rows[0] ?? null,
          profile: profile ?? {
            version: 0,
            payload: {
              preferredName: null,
              email: null,
              phone: null,
              address: null,
              contacts: [],
              sponsors: [],
            },
          },
          registrations,
          courses,
          priorLearning,
          academics: await academics(c, s),
        };
        if (Buffer.byteLength(JSON.stringify(result)) > 1048576)
          fail(413, "REGISTRATION_CONTEXT_LIMIT");
        return result;
      });
    },
    async registrationCommand(token, s, context, request) {
      v.fields(request, ["operationId", "subjectId", "action", "input"]);
      v.uuid(request.operationId);
      v.uuid(request.subjectId);
      return within(token, s, context, async (c, actor) => {
        // Serialize admission and registration capacity decisions in the same lock order.
        await c.query(
          "INSERT INTO admission_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          "SELECT revision FROM admission_heads WHERE school_id=$1 FOR UPDATE",
          [s],
        );
        await c.query(
          "INSERT INTO academic_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          "SELECT revision FROM academic_heads WHERE school_id=$1 FOR SHARE",
          [s],
        );
        await c.query(
          "INSERT INTO registration_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          "SELECT revision FROM registration_heads WHERE school_id=$1 FOR UPDATE",
          [s],
        );
        const hash = createHash("sha256")
          .update(JSON.stringify(canonicalAcademic(request)))
          .digest("hex");
        const receipt = await one(
          c,
          "SELECT * FROM registration_commands WHERE school_id=$1 AND operation_id=$2",
          [s, request.operationId],
        );
        if (receipt) {
          if (receipt.actor_id !== actor || receipt.request_hash !== hash)
            fail(409, "OPERATION_REUSED");
          return receipt.response;
        }
        const { subjectId: id, action, input } = request;
        let result, studentId;
        if (action === "profile.save") {
          v.fields(input, ["version", "profile", "reason"]);
          await student(c, s, id);
          studentId = id;
          const old = await one(
            c,
            "SELECT version,payload FROM student_profiles WHERE school_id=$1 AND student_id=$2",
            [s, id],
          );
          if ((old?.version ?? 0) !== input.version)
            fail(409, "STALE_REGISTRATION_RECORD");
          let profile;
          try {
            profile = studentProfile(input.profile);
          } catch (e) {
            if (e.code) fail(400, e.code);
            throw e;
          }
          v.text(input.reason, 2000);
          result = await one(
            c,
            "INSERT INTO student_profiles(school_id,student_id,payload) VALUES($1,$2,$3) ON CONFLICT(school_id,student_id) DO UPDATE SET payload=$3,version=student_profiles.version+1 RETURNING version,payload",
            [s, id, profile],
          );
          // Keep a versioned, institution-local audit of changes without logging contacts in API logs.
          await c.query(
            "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'student.profile.changed',$3,$4)",
            [
              s,
              actor,
              id,
              {
                reason: input.reason,
                before: old?.payload ?? null,
                after: profile,
              },
            ],
          );
        } else {
          const records = await academics(c, s);
          if (
            [
              "program.activate",
              "program.withdraw",
              "program.readmit",
              "program.transfer",
            ].includes(action)
          ) {
            v.fields(
              input,
              action === "program.transfer"
                ? [
                    "version",
                    "reason",
                    "intakeId",
                    "cohortId",
                    "newRegistrationId",
                  ]
                : ["version", "reason"],
            );
            const r = await registration(c, s, id),
              person = await student(c, s, r.student_id);
            studentId = r.student_id;
            version(r, input);
            const reason = v.text(input.reason, 2000);
            if (action !== "program.withdraw" && !person.payload.active)
              fail(409, "REGISTRATION_STUDENT_INACTIVE");
            const active = await one(
              c,
              "SELECT 1 FROM student_program_registrations WHERE school_id=$1 AND student_id=$2 AND id<>$3 AND status IN ('pending_registration','active')",
              [s, studentId, id],
            );
            if (action === "program.activate") {
              if (r.status !== "pending_registration")
                fail(409, "REGISTRATION_INVALID_STATE");
              if (active) fail(409, "REGISTRATION_OTHER_ACTIVE_PROGRAM");
              if (
                ref(records, r.program_id, "program").status !== "active" ||
                ref(records, r.curriculum_id, "curriculum").status !==
                  "published"
              )
                fail(409, "REGISTRATION_REFERENCE_UNAVAILABLE");
              await cohort(c, s, r.cohort_id, r.intake_id, records, id);
              result = await saveProgram(
                c,
                s,
                r,
                "active",
                event(r.history, actor, action, reason),
              );
            } else if (action === "program.withdraw") {
              if (!["pending_registration", "active"].includes(r.status))
                fail(409, "REGISTRATION_INVALID_STATE");
              await cancelCourses(c, s, r, actor, reason);
              result = await saveProgram(
                c,
                s,
                r,
                "withdrawn",
                event(r.history, actor, action, reason),
              );
            } else if (action === "program.readmit") {
              if (r.status !== "withdrawn" || active)
                fail(409, "REGISTRATION_INVALID_STATE");
              await cohort(c, s, r.cohort_id, r.intake_id, records, id);
              result = await saveProgram(
                c,
                s,
                r,
                "pending_registration",
                event(r.history, actor, action, reason),
              );
            } else {
              if (
                !["pending_registration", "active", "withdrawn"].includes(
                  r.status,
                ) ||
                active
              )
                fail(409, "REGISTRATION_INVALID_STATE");
              v.uuid(input.intakeId);
              v.uuid(input.newRegistrationId);
              if (input.intakeId === r.intake_id)
                fail(409, "REGISTRATION_DIFFERENT_INTAKE_REQUIRED");
              if (
                await one(
                  c,
                  "SELECT 1 FROM student_program_registrations WHERE school_id=$1 AND id=$2",
                  [s, input.newRegistrationId],
                )
              )
                fail(409, "REGISTRATION_RECORD_EXISTS");
              const intake = ref(records, input.intakeId, "intake"),
                cur = ref(records, intake.curriculumId, "curriculum");
              if (
                intake.status !== "open" ||
                cur.status !== "published" ||
                ref(records, intake.programId, "program").status !== "active" ||
                ref(records, intake.campusId, "campus").status !== "active"
              )
                fail(409, "REGISTRATION_REFERENCE_UNAVAILABLE");
              if (
                await one(
                  c,
                  "SELECT 1 FROM student_program_registrations WHERE school_id=$1 AND student_id=$2 AND intake_id=$3",
                  [s, studentId, input.intakeId],
                )
              )
                fail(409, "REGISTRATION_INTAKE_HISTORY_EXISTS");
              if (input.cohortId !== null) v.uuid(input.cohortId);
              await cohort(c, s, input.cohortId, input.intakeId, records);
              await cancelCourses(c, s, r, actor, reason);
              await saveProgram(
                c,
                s,
                r,
                "transferred",
                event(r.history, actor, action, reason, {
                  nextRegistrationId: input.newRegistrationId,
                }),
              );
              result = await one(
                c,
                "INSERT INTO student_program_registrations(school_id,id,student_id,intake_id,program_id,curriculum_id,cohort_id,admission_number,previous_registration_id,history) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *",
                [
                  s,
                  input.newRegistrationId,
                  studentId,
                  input.intakeId,
                  intake.programId,
                  intake.curriculumId,
                  input.cohortId,
                  r.admission_number,
                  r.id,
                  JSON.stringify(
                    event([], actor, "program.transfer.in", reason, {
                      previousRegistrationId: r.id,
                    }),
                  ),
                ],
              );
            }
          } else if (action === "course.enroll") {
            v.fields(input, [
              "registrationId",
              "offeringId",
              "version",
              "reason",
            ]);
            const r = await registration(c, s, input.registrationId),
              person = await student(c, s, r.student_id);
            studentId = r.student_id;
            if (r.status !== "active" || !person.payload.active)
              fail(409, "REGISTRATION_ACTIVE_PROGRAM_REQUIRED");
            v.uuid(input.offeringId);
            const offering = ref(records, input.offeringId, "offering"),
              period = ref(records, offering.periodId, "period"),
              intake = ref(records, r.intake_id, "intake"),
              cur = ref(records, r.curriculum_id, "curriculum");
            const unit = cur.units.find((x) => x.unitId === offering.unitId),
              today = admissionDay();
            if (
              offering.status !== "open" ||
              period.status !== "open" ||
              ref(records, period.yearId, "year").status !== "open" ||
              ref(records, r.program_id, "program").status !== "active" ||
              cur.status !== "published" ||
              ref(records, offering.unitId, "unit").status !== "active" ||
              ref(records, offering.campusId, "campus").status !== "active" ||
              !unit ||
              !offering.curriculumIds.includes(r.curriculum_id) ||
              offering.campusId !== intake.campusId
            )
              fail(409, "REGISTRATION_OFFERING_UNAVAILABLE");
            if (
              today < (period.registrationStart ?? period.startDate) ||
              today > (period.registrationEnd ?? period.endDate)
            )
              fail(409, "REGISTRATION_WINDOW_CLOSED");
            const credits = (
              await c.query(
                "SELECT unit_id FROM student_prior_learning WHERE school_id=$1 AND registration_id=$2 AND valid",
                [s, r.id],
              )
            ).rows;
            if (credits.some((x) => x.unit_id === offering.unitId))
              fail(409, "REGISTRATION_UNIT_ALREADY_VERIFIED");
            if (
              unit.prerequisiteIds.some(
                (id) => !credits.some((x) => x.unit_id === id),
              )
            )
              fail(409, "REGISTRATION_PREREQUISITES_REQUIRED");
            const old = await one(
              c,
              "SELECT * FROM course_registrations WHERE school_id=$1 AND id=$2",
              [s, id],
            );
            if (old) {
              version(old, input);
              if (
                old.status !== "withdrawn" ||
                old.registration_id !== r.id ||
                old.offering_id !== input.offeringId
              )
                fail(409, "REGISTRATION_INVALID_STATE");
            } else if (input.version !== 0)
              fail(409, "STALE_REGISTRATION_RECORD");
            if (
              await one(
                c,
                "SELECT 1 FROM course_registrations WHERE school_id=$1 AND student_id=$2 AND unit_id=$3 AND period_id=$4 AND status='registered'",
                [s, studentId, offering.unitId, offering.periodId],
              )
            )
              fail(409, "REGISTRATION_DUPLICATE_UNIT");
            const count = Number(
              (
                await one(
                  c,
                  "SELECT count(*) FROM course_registrations WHERE school_id=$1 AND offering_id=$2 AND status='registered'",
                  [s, input.offeringId],
                )
              ).count,
            );
            if (offering.capacity !== null && count >= offering.capacity)
              fail(409, "REGISTRATION_OFFERING_FULL");
            if (
              !old &&
              (await one(
                c,
                "SELECT 1 FROM course_registrations WHERE school_id=$1 AND registration_id=$2 AND offering_id=$3",
                [s, r.id, input.offeringId],
              ))
            )
              fail(409, "REGISTRATION_USE_EXISTING_COURSE");
            const history = event(
              old?.history ?? [],
              actor,
              action,
              v.text(input.reason, 2000),
            );
            result = old
              ? await one(
                  c,
                  "UPDATE course_registrations SET status='registered',version=version+1,history=$3 WHERE school_id=$1 AND id=$2 RETURNING *",
                  [s, id, JSON.stringify(history)],
                )
              : await one(
                  c,
                  "INSERT INTO course_registrations(school_id,id,registration_id,student_id,offering_id,unit_id,period_id,status,history) VALUES($1,$2,$3,$4,$5,$6,$7,'registered',$8) RETURNING *",
                  [
                    s,
                    id,
                    r.id,
                    studentId,
                    input.offeringId,
                    offering.unitId,
                    offering.periodId,
                    JSON.stringify(history),
                  ],
                );
          } else if (action === "course.withdraw") {
            v.fields(input, ["version", "reason"]);
            const old = await one(
              c,
              "SELECT * FROM course_registrations WHERE school_id=$1 AND id=$2",
              [s, id],
            );
            if (!old) fail(404, "NOT_FOUND");
            version(old, input);
            studentId = old.student_id;
            if (old.status !== "registered")
              fail(409, "REGISTRATION_INVALID_STATE");
            result = await one(
              c,
              "UPDATE course_registrations SET status='withdrawn',version=version+1,history=$3 WHERE school_id=$1 AND id=$2 RETURNING *",
              [
                s,
                id,
                JSON.stringify(
                  event(old.history, actor, action, v.text(input.reason, 2000)),
                ),
              ],
            );
          } else if (action === "credit.record") {
            v.fields(input, [
              "registrationId",
              "unitId",
              "completedOn",
              "evidence",
              "reason",
            ]);
            const r = await registration(c, s, input.registrationId);
            studentId = r.student_id;
            await student(c, s, studentId);
            if (!["pending_registration", "active"].includes(r.status))
              fail(409, "REGISTRATION_INVALID_STATE");
            if (
              await one(
                c,
                "SELECT 1 FROM student_prior_learning WHERE school_id=$1 AND id=$2",
                [s, id],
              )
            )
              fail(409, "REGISTRATION_RECORD_EXISTS");
            v.uuid(input.unitId);
            if (
              !ref(records, r.curriculum_id, "curriculum").units.some(
                (x) => x.unitId === input.unitId,
              )
            )
              fail(409, "REGISTRATION_UNIT_NOT_IN_CURRICULUM");
            if (
              await one(
                c,
                "SELECT 1 FROM course_registrations WHERE school_id=$1 AND registration_id=$2 AND unit_id=$3 AND status='registered'",
                [s, r.id, input.unitId],
              )
            )
              fail(409, "REGISTRATION_UNIT_ENROLLED");
            if (
              !/^\d{4}-\d{2}-\d{2}$/.test(input.completedOn ?? "") ||
              !Number.isFinite(Date.parse(input.completedOn)) ||
              new Date(input.completedOn).toISOString().slice(0, 10) !==
                input.completedOn ||
              input.completedOn > admissionDay()
            )
              fail(400, "REGISTRATION_INVALID_DATE");
            if (
              await one(
                c,
                "SELECT 1 FROM student_prior_learning WHERE school_id=$1 AND registration_id=$2 AND unit_id=$3 AND valid",
                [s, r.id, input.unitId],
              )
            )
              fail(409, "REGISTRATION_CREDIT_EXISTS");
            const payload = {
              completedOn: input.completedOn,
              evidence: v.text(input.evidence, 1000),
              verifiedBy: actor,
            };
            result = await one(
              c,
              "INSERT INTO student_prior_learning(school_id,id,registration_id,unit_id,payload,history) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
              [
                s,
                id,
                r.id,
                input.unitId,
                payload,
                JSON.stringify(
                  event([], actor, action, v.text(input.reason, 2000)),
                ),
              ],
            );
          } else if (action === "credit.void") {
            v.fields(input, ["version", "reason"]);
            const old = await one(
              c,
              "SELECT * FROM student_prior_learning WHERE school_id=$1 AND id=$2",
              [s, id],
            );
            if (!old) fail(404, "NOT_FOUND");
            version(old, input);
            if (!old.valid) fail(409, "REGISTRATION_INVALID_STATE");
            const r = await registration(c, s, old.registration_id);
            studentId = r.student_id;
            const units = (
              await c.query(
                "SELECT unit_id FROM course_registrations WHERE school_id=$1 AND registration_id=$2 AND status='registered'",
                [s, r.id],
              )
            ).rows;
            if (
              ref(records, r.curriculum_id, "curriculum").units.some(
                (u) =>
                  units.some((x) => x.unit_id === u.unitId) &&
                  u.prerequisiteIds.includes(old.unit_id),
              )
            )
              fail(409, "REGISTRATION_CREDIT_IN_USE");
            result = await one(
              c,
              "UPDATE student_prior_learning SET valid=false,version=version+1,history=$3 WHERE school_id=$1 AND id=$2 RETURNING *",
              [
                s,
                id,
                JSON.stringify(
                  event(old.history, actor, action, v.text(input.reason, 2000)),
                ),
              ],
            );
          } else fail(400, "REGISTRATION_INVALID_COMMAND");
        }
        if (action === "course.enroll")
          await assertTeachingEnrollment(c, s, input.offeringId);
        await c.query(
          "UPDATE registration_heads SET revision=revision+1 WHERE school_id=$1",
          [s],
        );
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
          [
            s,
            actor,
            "registration." + action,
            id,
            { studentId, reason: input.reason },
          ],
        );
        const response = { record: result };
        await c.query(
          "INSERT INTO registration_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, request.operationId, actor, hash, response],
        );
        return response;
      });
    },
  };
}
