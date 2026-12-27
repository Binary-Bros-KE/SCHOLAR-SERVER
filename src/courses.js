import { createHash } from "node:crypto";
import { assertNotGraduated } from "./graduations.js";
import { authorizeWebRoles } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { coursePayload, courseScores, courseGrade } from "./domain/courses.js";
import { IMAGE_SIGNATURES } from "./appearance.js";
import { transaction } from "./database.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

const managers = ["super_admin", "registrar", "academic_admin"],
  readers = [...managers, "accountant", "auditor"];
const actions = [
  "course.create",
  "course.update",
  "course.archive",
  "course.restore",
  "enrollment.create",
  "enrollment.withdraw",
  "results.save",
];
// Course cover photos: JPEG, PNG or WebP up to 2.5 MB (the app resizes them before upload).
const MAX_COURSE_IMAGE = 2621440;
function courseImage(input) {
  if (input === null) return null;
  if (!input || typeof input !== "object") fail(400, "INVALID_COURSE_IMAGE");
  v.fields(input, ["contentType", "data"]);
  if (!IMAGE_SIGNATURES[input.contentType] || typeof input.data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data))
    fail(400, "INVALID_COURSE_IMAGE");
  const data = Buffer.from(input.data, "base64");
  if (data.length > MAX_COURSE_IMAGE) fail(413, "COURSE_IMAGE_TOO_LARGE");
  if (!IMAGE_SIGNATURES[input.contentType](data)) fail(400, "INVALID_COURSE_IMAGE");
  return { contentType: input.contentType, data };
}
// The current cover's version for the course row in scope, or null when it has none.
const imageVersion = (t) =>
  `(SELECT i.version FROM course_images i WHERE i.school_id=${t}.school_id AND i.course_id=${t}.id AND i.content_type IS NOT NULL) AS image`;
const courseView = (r, counts = {}) => ({
  id: r.id,
  version: r.version,
  status: r.status,
  image: r.image ?? null,
  ...r.payload,
  enrolled: Number(counts.enrolled ?? 0),
  completed: Number(counts.completed ?? 0),
});
// `files` is the bucket from file-store.js, or null to keep cover photos in the database.
export function createCourseService(pool, { withSchool, files = null }) {
  const within = (token, s, context, roles, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) =>
        work(
          c,
          user.user_id,
          await authorizeWebRoles(c, token, s, user.user_id, m, context, roles),
        ),
      true,
    );
  async function course(c, s, id, lock = false) {
    const r = (
      await c.query(
        `SELECT *,${imageVersion("courses")} FROM courses WHERE school_id=$1 AND id=$2${lock ? " FOR UPDATE OF courses" : ""}`,
        [s, id],
      )
    ).rows[0];
    if (!r) fail(404, "NOT_FOUND");
    return r;
  }
  async function enrollments(c, s, courseId, enrollmentId = null) {
    return (
      await c.query(
        `SELECT e.id,e.version,e.status,e.student_id,e.enrolled_at,
          st.payload->>'firstName' AS first_name,st.payload->>'lastName' AS last_name,st.payload->>'admissionNumber' AS admission_number,
          COALESCE((SELECT jsonb_object_agg(r.exam_id,r.score) FROM course_results r WHERE r.school_id=e.school_id AND r.enrollment_id=e.id),'{}') AS results
        FROM course_enrollments e JOIN sync_records st ON st.school_id=e.school_id AND st.entity_type='student' AND st.entity_id=e.student_id
        WHERE e.school_id=$1 AND e.course_id=$2 AND ($3::uuid IS NULL OR e.id=$3)
        ORDER BY e.status, lower(concat_ws(' ',st.payload->>'firstName',st.payload->>'lastName')), e.id`,
        [s, courseId, enrollmentId],
      )
    ).rows;
  }
  const enrollmentView = (exams, e) => {
    const results = Object.fromEntries(
      Object.entries(e.results).map(([k, x]) => [k, Number(x)]),
    );
    return {
      id: e.id,
      version: e.version,
      status: e.status,
      enrolledAt: e.enrolled_at,
      student: {
        id: e.student_id,
        name: [e.first_name, e.last_name].filter(Boolean).join(" "),
        admissionNumber: e.admission_number,
      },
      results,
      grade: courseGrade(exams, results),
    };
  };
  const audit = (c, s, actor, event, id, details) =>
    c.query(
      "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
      [s, actor, event, id, details],
    );
  return {
    // Sets (image) or removes (null) a course's cover photo.
    async courseImageSave(token, s, context, input) {
      v.fields(input, ["operationId", "courseId", "image"]);
      v.uuid(input.operationId);
      const courseId = v.uuid(input.courseId);
      const image = courseImage(input.image);
      const requestHash = createHash("sha256")
        .update(JSON.stringify({ operationId: input.operationId, courseId, type: image?.contentType ?? null }))
        .update(image?.data ?? Buffer.alloc(0))
        .digest("hex");
      let replaced = null;
      const result = await within(token, s, context, managers, async (c, actor) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,911))", [s]);
        const old = (await c.query("SELECT * FROM course_commands WHERE school_id=$1 AND operation_id=$2", [s, input.operationId])).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash) fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const target = await course(c, s, courseId, true);
        if (target.status !== "active") fail(409, "COURSE_ARCHIVED");
        const before = (
          await c.query("SELECT version,storage_key FROM course_images WHERE school_id=$1 AND course_id=$2 FOR UPDATE", [s, courseId])
        ).rows[0];
        const version = (before?.version ?? 0) + 1;
        // In a bucket the object is named by institution, course and version.
        const key = image && files ? `schools/${s}/course-images/${courseId}/${version}` : null;
        if (key) await files.put(key, image.data, image.contentType).catch(() => fail(503, "FILE_STORAGE_UNAVAILABLE"));
        await c.query(
          `INSERT INTO course_images(school_id,course_id,version,content_type,size_bytes,data,storage_key,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT(school_id,course_id) DO UPDATE SET version=$3,content_type=$4,size_bytes=$5,data=$6,storage_key=$7,updated_by=$8,updated_at=now()`,
          [s, courseId, version, image?.contentType ?? null, image?.data.length ?? null, image && !files ? image.data : null, key, actor],
        );
        replaced = before?.storage_key ?? null;
        const response = { courseId, image: image ? version : null };
        await audit(c, s, actor, "course.image-updated", courseId, {
          before: target.image ?? null,
          after: response.image,
          bytes: image?.data.length ?? 0,
        });
        await c.query("INSERT INTO course_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)", [
          s,
          input.operationId,
          actor,
          requestHash,
          response,
        ]);
        return response;
      });
      // The previous cover is no longer referenced once the new one is saved.
      if (replaced && files) await files.remove(replaced).catch(() => {});
      return result;
    },
    // Public: covers may be shown on the school's own pages before anyone signs in.
    async publicCourseImage(schoolId, courseId) {
      v.uuid(schoolId);
      v.uuid(courseId);
      const image = await transaction(pool, async (c) => {
        if (!(await c.query("SELECT 1 FROM schools WHERE id=$1 AND status='active'", [schoolId])).rowCount) fail(404, "TENANT_NOT_FOUND");
        return (
          await c.query(
            "SELECT content_type,data,storage_key,version FROM course_images WHERE school_id=$1 AND course_id=$2 AND content_type IS NOT NULL",
            [schoolId, courseId],
          )
        ).rows[0];
      });
      if (!image) fail(404, "NOT_FOUND");
      let data = image.data;
      if (!data) {
        if (!files) fail(503, "FILE_STORAGE_UNAVAILABLE");
        data = await files.get(image.storage_key).catch(() => fail(503, "FILE_STORAGE_UNAVAILABLE"));
      }
      return { contentType: image.content_type, data, version: image.version };
    },
    courses(token, s, context) {
      return within(token, s, context, readers, async (c, _actor, role) => {
        const rows = (
          await c.query(
            `SELECT c.id,c.version,c.status,c.payload,${imageVersion("c")},
              (SELECT count(*) FROM course_enrollments e WHERE e.school_id=c.school_id AND e.course_id=c.id AND e.status='active') AS enrolled
            FROM courses c WHERE c.school_id=$1 ORDER BY c.status, lower(c.payload->>'name'), c.id`,
            [s],
          )
        ).rows;
        return {
          courses: rows.map((r) => courseView(r, { enrolled: r.enrolled })),
          canManage: managers.includes(role),
        };
      });
    },
    courseDetail(token, s, context, id) {
      v.uuid(id);
      return within(token, s, context, readers, async (c, _actor, role) => {
        const r = await course(c, s, id),
          list = (await enrollments(c, s, id)).map((e) =>
            enrollmentView(r.payload.exams, e),
          );
        return {
          course: courseView(r, {
            enrolled: list.filter((e) => e.status === "active").length,
            completed: list.filter(
              (e) => e.status === "active" && e.grade.complete,
            ).length,
          }),
          enrollments: list,
          canManage: managers.includes(role),
        };
      });
    },
    courseStudents(token, s, context, { courseId, search = "" }) {
      v.uuid(courseId);
      search = String(search ?? "").trim();
      if (search.length > 100) fail(400, "INVALID_INPUT");
      return within(token, s, context, managers, async (c) => {
        await course(c, s, courseId);
        const rows = (
          await c.query(
            `SELECT r.entity_id AS id,r.payload->>'firstName' AS first_name,r.payload->>'lastName' AS last_name,r.payload->>'admissionNumber' AS admission_number
            FROM sync_records r WHERE r.school_id=$1 AND r.entity_type='student' AND NOT r.deleted AND r.payload->>'active'='true'
              AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName',r.payload->>'admissionNumber')))>0)
              AND NOT EXISTS(SELECT 1 FROM course_enrollments e WHERE e.school_id=r.school_id AND e.course_id=$2 AND e.student_id=r.entity_id AND e.status='active')
            ORDER BY lower(concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName')), r.entity_id LIMIT 20`,
            [s, courseId, search],
          )
        ).rows;
        return {
          students: rows.map((r) => ({
            id: r.id,
            name: [r.first_name, r.last_name].filter(Boolean).join(" "),
            admissionNumber: r.admission_number,
          })),
        };
      });
    },
    courseCommand(token, s, context, input) {
      v.fields(input, ["operationId", "action", "subjectId", "version", "input"]);
      v.uuid(input.operationId);
      const subjectId = v.uuid(input.subjectId);
      if (
        !actions.includes(input.action) ||
        !Number.isSafeInteger(input.version) ||
        input.version < 0 ||
        input.version >= 2147483646
      )
        fail(400, "INVALID_INPUT");
      // Validate before opening the transaction; references are checked inside it.
      const payload = ["course.create", "course.update"].includes(input.action)
        ? coursePayload(input.input)
        : null;
      if (input.action === "enrollment.create") {
        v.fields(input.input, ["courseId", "studentId"]);
        v.uuid(input.input.courseId);
        v.uuid(input.input.studentId);
      } else if (input.action === "results.save")
        v.fields(input.input, ["scores"]);
      else if (!payload && input.input !== null) fail(400, "INVALID_INPUT");
      const requestHash = createHash("sha256")
        .update(JSON.stringify(canonicalAcademic(input)))
        .digest("hex");
      return within(token, s, context, managers, async (c, actor) => {
        await c.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,911))",
          [s],
        );
        const old = (
          await c.query(
            "SELECT * FROM course_commands WHERE school_id=$1 AND operation_id=$2",
            [s, input.operationId],
          )
        ).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash)
            fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        let result;
        if (input.action === "course.create") {
          if (input.version !== 0) fail(409, "STALE_COURSE");
          if (
            (
              await c.query(
                "SELECT 1 FROM courses WHERE school_id=$1 AND id=$2",
                [s, subjectId],
              )
            ).rowCount
          )
            fail(409, "COURSE_EXISTS");
          await nameAvailable(c, s, payload.name, subjectId);
          const row = (
            await c.query(
              "INSERT INTO courses(school_id,id,payload,created_by) VALUES($1,$2,$3,$4) RETURNING id,version,status,payload",
              [s, subjectId, payload, actor],
            )
          ).rows[0];
          result = { course: courseView(row) };
          await audit(c, s, actor, "course.created", subjectId, { after: payload });
        } else if (input.action.startsWith("course.")) {
          const before = await course(c, s, subjectId, true);
          if (before.version !== input.version) fail(409, "STALE_COURSE");
          let status = before.status,
            next = before.payload;
          if (input.action === "course.update") {
            if (before.status !== "active") fail(409, "COURSE_ARCHIVED");
            const kept = new Set(payload.exams.map((e) => e.id)),
              removed = before.payload.exams
                .map((e) => e.id)
                .filter((id) => !kept.has(id));
            if (
              removed.length &&
              (
                await c.query(
                  "SELECT 1 FROM course_results WHERE school_id=$1 AND exam_id=ANY($2::uuid[]) AND enrollment_id IN (SELECT id FROM course_enrollments WHERE school_id=$1 AND course_id=$3) LIMIT 1",
                  [s, removed, subjectId],
                )
              ).rowCount
            )
              fail(409, "COURSE_EXAM_HAS_RESULTS");
            await nameAvailable(c, s, payload.name, subjectId);
            next = payload;
          } else {
            status = input.action === "course.archive" ? "archived" : "active";
            if (status === before.status) fail(409, "STALE_COURSE");
            if (status === "active")
              await nameAvailable(c, s, before.payload.name, subjectId);
          }
          const row = (
            await c.query(
              `UPDATE courses SET payload=$3,status=$4,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2 RETURNING id,version,status,payload,${imageVersion("courses")}`,
              [s, subjectId, next, status],
            )
          ).rows[0];
          result = { course: courseView(row) };
          const event = {
            "course.update": "course.updated",
            "course.archive": "course.archived",
            "course.restore": "course.restored",
          }[input.action];
          await audit(c, s, actor, event, subjectId, {
            before: { status: before.status, ...before.payload },
            after: { status, ...next },
          });
        } else if (input.action === "enrollment.create") {
          if (input.version !== 0) fail(409, "STALE_COURSE");
          const target = await course(c, s, input.input.courseId, true);
          if (target.status !== "active") fail(409, "COURSE_ARCHIVED");
          if (
            !(
              await c.query(
                "SELECT 1 FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted AND payload->>'active'='true'",
                [s, input.input.studentId],
              )
            ).rowCount
          )
            fail(409, "COURSE_STUDENT_UNAVAILABLE");
          if (
            (
              await c.query(
                "SELECT 1 FROM course_enrollments WHERE school_id=$1 AND course_id=$2 AND student_id=$3 AND status='active'",
                [s, target.id, input.input.studentId],
              )
            ).rowCount
          )
            fail(409, "COURSE_ALREADY_ENROLLED");
          await c.query(
            "INSERT INTO course_enrollments(school_id,id,course_id,student_id,enrolled_by) VALUES($1,$2,$3,$4,$5)",
            [s, subjectId, target.id, input.input.studentId, actor],
          );
          result = {
            enrollment: enrollmentView(
              target.payload.exams,
              (await enrollments(c, s, target.id, subjectId))[0],
            ),
          };
          await audit(c, s, actor, "course.student-enrolled", subjectId, {
            courseId: target.id,
            studentId: input.input.studentId,
          });
        } else {
          const e = (
            await c.query(
              "SELECT * FROM course_enrollments WHERE school_id=$1 AND id=$2 FOR UPDATE",
              [s, subjectId],
            )
          ).rows[0];
          if (!e) fail(404, "NOT_FOUND");
          if (e.version !== input.version) fail(409, "STALE_COURSE");
          if (e.status !== "active") fail(409, "COURSE_ENROLLMENT_INACTIVE");
          await assertNotGraduated(c, s, subjectId);
          const target = await course(c, s, e.course_id);
          if (input.action === "enrollment.withdraw") {
            await c.query(
              "UPDATE course_enrollments SET status='withdrawn',version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
              [s, subjectId],
            );
            await audit(c, s, actor, "course.student-withdrawn", subjectId, {
              courseId: e.course_id,
              studentId: e.student_id,
            });
          } else {
            if (target.status !== "active") fail(409, "COURSE_ARCHIVED");
            const scores = courseScores(target.payload.exams, input.input.scores);
            for (const [examId, score] of Object.entries(scores))
              await c.query(
                score === null
                  ? "DELETE FROM course_results WHERE school_id=$1 AND enrollment_id=$2 AND exam_id=$3"
                  : "INSERT INTO course_results(school_id,enrollment_id,exam_id,score,recorded_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,enrollment_id,exam_id) DO UPDATE SET score=$4,recorded_by=$5,recorded_at=now()",
                score === null
                  ? [s, subjectId, examId]
                  : [s, subjectId, examId, score, actor],
              );
            await c.query(
              "UPDATE course_enrollments SET version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
              [s, subjectId],
            );
            await audit(c, s, actor, "course.results-recorded", subjectId, {
              courseId: e.course_id,
              studentId: e.student_id,
              scores,
            });
          }
          result = {
            enrollment: enrollmentView(
              target.payload.exams,
              (await enrollments(c, s, e.course_id, subjectId))[0],
            ),
          };
        }
        await c.query(
          "INSERT INTO course_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, result],
        );
        return result;
      });
    },
  };
}
async function nameAvailable(c, s, name, id) {
  if (
    (
      await c.query(
        "SELECT 1 FROM courses WHERE school_id=$1 AND status='active' AND lower(payload->>'name')=lower($2) AND id<>$3",
        [s, name, id],
      )
    ).rowCount
  )
    fail(409, "COURSE_NAME_TAKEN");
}
